import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { Redis } from 'ioredis'

const ttl = 900
const routes = [
  'turn:turn.cloudflare.com:3478?transport=udp',
  'turns:turn.cloudflare.com:443?transport=tcp',
  'turn:turn.cloudflare.com:3478?transport=tcp',
  'turns:turn.cloudflare.com:5349?transport=tcp',
]
const reserve = `
for i=1,3 do
  if tonumber(redis.call('GET', KEYS[i]) or '0') >= tonumber(ARGV[i]) then return 0 end
end
for i=1,3 do
  if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[i+3]) end
end
return 1`

// These cap credential issuance. The TURN provider meters actual traffic.
export function limiter(url) {
  const limits = [60, 300, 2000]
  const periods = [60, 60, 86400]
  const local = new Map()
  let db
  if (url) {
    db = new Redis(url, {
      maxRetriesPerRequest: 1,
      connectTimeout: 1500,
      commandTimeout: 1800,
      autoResendUnfulfilledCommands: false,
      enableReadyCheck: false,
    })
    db.on('error', () => {})
  }
  return {
    close() {
      db?.disconnect()
    },
    async allow(id) {
      const keys = ['jend:{turn}:client:' + id, 'jend:{turn}:minute', 'jend:{turn}:day']
      if (db) return (await db.eval(reserve, 3, ...keys, ...limits, ...periods)) === 1
      const now = Date.now()
      for (const [key, entry] of local) if (entry.until <= now) local.delete(key)
      if (keys.some((key, i) => (local.get(key)?.n ?? 0) >= limits[i])) return false
      keys.forEach((key, i) => {
        const row = local.get(key) ?? { n: 0, until: now + periods[i] * 1000 }
        row.n++
        local.set(key, row)
      })
      return true
    },
  }
}

export function turnHandler(env, request = fetch) {
  let limit
  return async function issue(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Type', 'application/json')
    const finish = (code, body = {}) => {
      res.statusCode = code
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET')
      return finish(405)
    }
    const { origin, host, 'sec-fetch-site': site } = req.headers
    if ((site && site !== 'same-origin') || (origin && origin !== 'https://' + host))
      return finish(403)
    const key = env.JEND_TURN_KEY_ID,
      secret = env.JEND_TURN_SECRET
    if (!secret || !key || !/^[a-f0-9]{32}$/i.test(key)) return finish(503)
    const client = env.VERCEL
      ? req.headers['x-forwarded-for']?.split(',')[0].trim()
      : req.socket.remoteAddress
    if (!client || !isIP(client)) return finish(403)
    try {
      const store = env.JEND_REDIS_URL
      if (env.VERCEL && store && !store.startsWith('rediss://')) return finish(503)
      limit ??= limiter(store)
      const id = createHmac('sha256', secret)
        .update('rate:' + client)
        .digest('hex')
        .slice(0, 32)
      if (!(await limit.allow(id))) {
        res.setHeader('Retry-After', '60')
        return finish(429)
      }
      const result = await request(
        'https://rtc.live.cloudflare.com/v1/turn/keys/' + key + '/credentials/generate-ice-servers',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(2400),
          headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl }),
        },
      )
      if (!result.ok) return finish(503)
      const { iceServers } = await result.json()
      const relay = iceServers.find(
        (s) =>
          typeof s.username === 'string' &&
          s.username &&
          typeof s.credential === 'string' &&
          s.credential &&
          Array.isArray(s.urls) &&
          s.urls.some((u) => routes.includes(u)),
      )
      if (!relay) return finish(503)
      return finish(200, {
        username: relay.username,
        password: relay.credential,
        ttl,
        uris: routes.filter((u) => relay.urls.includes(u)),
      })
    } catch {
      // Preserve direct ICE and never include upstream details or tokens in errors.
      return finish(503)
    }
  }
}
