import { createHash, createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { Redis } from 'ioredis'

const chunk = 256 * 1024
const maxBytes = 32 * chunk
const maxRequest = 352000
const operations = {
  create: ['owner', 'size'],
  put: ['owner', 'index', 'body'],
  seal: ['owner'],
  claim: ['claim'],
  get: ['claim', 'index'],
  ack: ['claim', 'receipt'],
  status: ['owner'],
  cancel: ['owner'],
}

const digest = (value) => createHash('sha256').update(value).digest('hex')

function decode(value, bytes) {
  if (typeof value !== 'string' || value.length > Math.ceil((bytes * 4) / 3)) return
  const data = Buffer.from(value, 'base64url')
  if (data.toString('base64url') === value) return data
}

async function read(req) {
  // Vercel may already have parsed the body. Bound streaming requests too.
  if (req.body !== undefined) {
    return Buffer.byteLength(JSON.stringify(req.body)) <= maxRequest ? req.body : null
  }
  let total = 0
  const parts = []
  for await (const part of req) {
    total += part.length
    if (total > maxRequest) return null
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const { op, id, owner, claim, index, size, receipt, body } = input
  if (op === 'check' && Object.keys(input).length === 1)
    return { op, id: 'probe', token: '' }
  if (typeof op !== 'string' || !Object.hasOwn(operations, op) || decode(id, 16)?.length !== 16)
    return
  const fields = operations[op]
  if (Object.keys(input).length !== fields.length + 2) return
  for (const key of fields) {
    if (!Object.hasOwn(input, key)) return
    if (key === 'size' && !(Number.isInteger(size) && size >= 0 && size <= maxBytes)) return
    if (key === 'index' && !(Number.isInteger(index) && index >= (op === 'put' ? 0 : 1) && index <= 32))
      return
    if (['owner', 'claim', 'receipt'].includes(key) && decode(input[key], 32)?.length !== 32)
      return
  }
  const data = op === 'put' ? decode(body, (index === 0 ? 4096 : chunk) + 28) : null
  if (op === 'put' && (!data || data.length <= 28)) return
  return { op, id: digest(id), token: digest(owner ?? claim), index, size, receipt, data }
}

// Keep the transfer in one expiring hash. Mutating hash fields never extends
// its TTL. Capabilities and IDs are stored only as digests. Count reservations
// even after cancellation, and meter repeated reads separately.
const transact = `
local key, op, token = KEYS[1], ARGV[1], ARGV[2]
local function spend(k, amount, cap, seconds)
  local n = tonumber(redis.call('GET', k) or '0')
  if n + amount > cap then return false end
  if redis.call('INCRBY', k, amount) == amount then redis.call('EXPIRE', k, seconds) end
  return true
end
if not spend(KEYS[2], 1, 360, 60) or not spend(KEYS[3], 1, 1800, 60) then return {429} end
if op == 'check' then return {200} end
local state = redis.call('HGET', key, 'state')
local size = tonumber(redis.call('HGET', key, 'size'))
local owner = redis.call('HGET', key, 'owner')
if op == 'create' then
  local requested = tonumber(ARGV[3])
  if state then
    if owner == token and requested == size then return {200} end
    return {409}
  end
  local reserve = math.max(requested, 65536)
  if tonumber(redis.call('GET', KEYS[4]) or '0') + reserve > 25165824
     or tonumber(redis.call('GET', KEYS[5]) or '0') + reserve > 67108864
     or tonumber(redis.call('GET', KEYS[6]) or '0') >= 96
     or tonumber(redis.call('GET', KEYS[7]) or '0') >= 512 then return {429} end
  spend(KEYS[4], reserve, 25165824, 86400)
  spend(KEYS[5], reserve, 67108864, 86400)
  spend(KEYS[6], 1, 96, 86400)
  spend(KEYS[7], 1, 512, 86400)
  redis.call('HSET', key, 'owner', token, 'size', requested, 'state', 'uploading')
  redis.call('EXPIRE', key, 300)
  return {200}
end
if not state or state == 'cancelled' then
  if op == 'cancel' then return {200} end
  return {404}
end
local count = math.ceil(size / 262144)
local index = tonumber(ARGV[4])
local claimant = redis.call('HGET', key, 'claim')
if op == 'claim' then
  if state == 'uploading' or state == 'received' or (claimant and claimant ~= token) then return {409} end
  local meta = redis.call('HGET', key, 'b0')
  if not meta then return {404} end
  if not spend(KEYS[8], #meta, 100663296, 86400) then return {429} end
  redis.call('HSET', key, 'state', 'claimed', 'claim', token)
  return {200, meta, size}
end
if op == 'ack' or op == 'get' then
  if claimant ~= token then return {403} end
  if op == 'ack' and state == 'received' and redis.call('HGET', key, 'receipt') == ARGV[5] then
    return {200}
  end
  if state ~= 'claimed' then return {409} end
elseif owner ~= token then return {403} end
if op == 'status' then return {200, state, redis.call('HGET', key, 'receipt')} end
if op == 'put' then
  if index > count then return {400} end
  if index > 0 and tonumber(ARGV[6]) ~= math.min(262144, size - (index-1)*262144) + 28 then
    return {400}
  end
  local existing = redis.call('HGET', key, 'h'..index)
  if existing and existing == ARGV[7] then return {200} end
  if existing or state ~= 'uploading' then return {409} end
  return {100, size}
end
if op == 'seal' then
  if state == 'uploading' then
    for i=0,count do
      if redis.call('HEXISTS', key, 'b'..i) == 0 then return {409} end
    end
    redis.call('HSET', key, 'state', 'ready')
  end
  return {200}
end
if op == 'get' then
  if index > count then return {400} end
  local data = redis.call('HGET', key, 'b'..index)
  if not data then return {404} end
  if not spend(KEYS[8], #data, 100663296, 86400) then return {429} end
  return {200, data}
end
if op == 'cancel' or op == 'ack' then
  for i=0,count do redis.call('HDEL', key, 'b'..i, 'h'..i) end
  if op == 'cancel' then
    -- Leave only a tombstone until the original expiry. A delayed create
    -- must not resurrect a cancelled link.
    redis.call('HSET', key, 'state', 'cancelled')
    redis.call('HDEL', key, 'owner', 'claim', 'size', 'receipt')
  else
    redis.call('HSET', key, 'state', 'received', 'receipt', ARGV[5])
  end
  return {200}
end
return {400}`

// Only send binary payloads to Redis after checking ownership, exact chunk
// length and quotas. Recheck authorization and immutability after the round trip.
const commit = `
local key, token, index, hash = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
if redis.call('HGET', key, 'owner') ~= token then return {403} end
local old = redis.call('HGET', key, 'h'..index)
if old and old == hash then return {200} end
if old or redis.call('HGET', key, 'state') ~= 'uploading'
   or redis.call('HGET', key, 'size') ~= ARGV[5] then return {409} end
redis.call('HSET', key, 'b'..index, ARGV[4], 'h'..index, hash)
return {200}`

function sameOrigin(req, deployed) {
  const { origin, host, 'sec-fetch-site': site } = req.headers
  if (site && site !== 'same-origin') return false
  if (!origin || origin === 'https://' + host) return true
  return !deployed && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && origin === 'http://' + host
}

const errors = {
  400: 'Invalid request',
  403: 'Access denied',
  404: 'Link expired or cancelled',
  405: 'POST required',
  409: 'Link in use or unavailable',
  413: 'Request too large',
  415: 'JSON required',
  429: 'Transfer limit reached',
  503: 'HTTPS transfer unavailable',
}

export function dropHandler(env, prefix = 'jend:{drop}:') {
  let db
  const handler = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Type', 'application/json')
    const finish = (code, value = {}) => {
      res.statusCode = code
      res.end(JSON.stringify(code === 200 ? value : { error: errors[code] }))
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return finish(405)
    }
    if (!sameOrigin(req, env.VERCEL)) return finish(403)
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return finish(415)
    if (Number(req.headers['content-length']) > maxRequest) return finish(413)
    const client = env.VERCEL
      ? req.headers['x-forwarded-for']?.split(',')[0].trim()
      : req.socket.remoteAddress
    if (!client || !isIP(client)) return finish(403)
    const url = env.JEND_REDIS_URL
    if (!url || (env.VERCEL && !url.startsWith('rediss://'))) return finish(503)
    let message
    try {
      message = validate(await read(req))
    } catch {
      return finish(400)
    }
    if (!message) return finish(400)
    const { op, id, token, index, size, data, receipt } = message
    try {
      if (!db || db.status === 'end') {
        db = new Redis(url, {
          maxRetriesPerRequest: 1,
          connectTimeout: 1800,
          commandTimeout: 4000,
          autoResendUnfulfilledCommands: false,
          enableReadyCheck: false,
          retryStrategy: (attempt) => (attempt <= 1 ? 100 : null),
        })
        db.on('error', () => {})
        db.defineCommand('drop', { numberOfKeys: 8, lua: transact })
        db.defineCommand('putDrop', { numberOfKeys: 1, lua: commit })
      }
      const ip = createHmac('sha256', env.JEND_TURN_SECRET || url)
        .update('drop-rate:' + client)
        .digest('hex')
      const key = prefix + id
      const hash = data ? digest(data) : ''
      const [code, result, extra] = await db.dropBuffer(
        key, prefix + 'minute:' + ip, prefix + 'minute',
        prefix + 'bytes:' + ip, prefix + 'bytes',
        prefix + 'count:' + ip, prefix + 'count', prefix + 'read',
        op, token, size ?? '', index ?? '', receipt ?? '', data?.length ?? 0, hash,
      )
      if (code === 100) {
        const [saved] = await db.putDrop(key, token, index, hash, data, result)
        return finish(saved)
      }
      if (code !== 200) return finish(code)
      if (op === 'check') return finish(200, { available: true })
      if (op === 'claim') return finish(200, { size: extra, body: result.toString('base64url') })
      if (op === 'get') return finish(200, { body: result.toString('base64url') })
      if (op === 'status') return finish(200, { state: result.toString(), receipt: extra?.toString() })
      return finish(200)
    } catch {
      return finish(503)
    }
  }
  handler.close = () => db?.disconnect()
  return handler
}
