import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Redis } from 'ioredis'
import { dropHandler } from '../server/drop.js'

const token = (n = 32) => randomBytes(n).toString('base64url')
const url = process.env.JEND_TEST_REDIS_URL
const redis = { skip: !url, timeout: 18000 }

async function setup(t, env = { JEND_REDIS_URL: url }, prefix = 'jend:{test-drop-' + token(8) + '}:') {
  const id = token(16)
  const key = prefix + createHash('sha256').update(id).digest('hex')
  const handler = dropHandler(env, prefix)
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    handler.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const request = async (data, status = 200, props = {}) => {
    const res = await fetch(origin + '/api/drop', {
      method: 'POST',
      body: JSON.stringify({ id, ...data }),
      headers: { 'Content-Type': 'application/json', origin },
      ...props,
    })
    assert.match(res.headers.get('cache-control'), /no-store/)
    const json = await res.json()
    assert.equal(res.status, status, data.op + ' ' + (json.error ?? ''))
    if (status !== 200) assert.deepEqual(Object.keys(json), ['error'])
    return json
  }
  return { id, key, request, prefix }
}

test('drop requires same-origin JSON POST and shared storage', async (t) => {
  const { request } = await setup(t, {})
  await request({}, 405, { method: 'GET', body: undefined })
  await request({}, 415, { headers: { 'Content-Type': 'text/plain' } })
  await request({}, 403, { headers: { origin: 'https://example.com' } })
  await request({}, 413, { body: 'x'.repeat(360000) })
  await request({ op: 'create', owner: token(), size: 12 }, 503)
})

test('HTTPS connection probe requires no invite and only checks reachability', redis, async (t) => {
  const { request } = await setup(t)
  assert.deepEqual(await request({}, 200, { body: '{"op":"check"}' }), { available: true })
  await request({ op: 'check' }, 400)
})

test('drop validates exact fields, tokens, indices and byte bounds', async (t) => {
  const { request } = await setup(t, { JEND_REDIS_URL: 'redis://127.0.0.1:1' })
  const owner = token()
  const create = { op: 'create', owner, size: 1 }
  for (const data of [
    { ...create, id: token(15) },
    { ...create, size: 8388609 },
    { ...create, size: -1 },
    { ...create, size: '1' },
    { ...create, owner: 'bad' },
    { ...create, key: token() },
    { op: 'get', claim: token(), index: 0 },
    { op: 'put', owner, index: 0, body: token(4125) },
    { op: 'put', owner, index: 1, body: token(262173) },
    { op: 'put', owner, index: 33, body: token(29) },
    { op: 'ack', claim: token(), receipt: token(31) },
    { op: 'toString' },
  ]) await request(data, 400)
  await request({}, 400, { body: '{' })
})

test('drop enforces immutable chunks, a single claimant and receipt cleanup', redis, async (t) => {
  const db = new Redis(url)
  t.after(() => db.disconnect())
  const { key, request, prefix } = await setup(t)
  const size = 262145
  const owner = token()
  const create = { op: 'create', owner, size }
  const seal = { op: 'seal', owner }
  const meta = { op: 'put', owner, index: 0, body: token(120) }
  const part = { op: 'put', owner, index: 1, body: token(262172) }
  const last = { op: 'put', owner, index: 2, body: token(29) }
  const status = { op: 'status', owner }
  const claim = token()
  await request(create)
  const ttl = await db.pttl(key)
  assert.ok(ttl > 295000 && ttl <= 300000)
  await request(create)
  assert.equal(await db.get(prefix + 'bytes'), String(size))
  assert.equal(await db.get(prefix + 'count'), '1')
  await request({ ...create, owner: token() }, 409)
  await request({ ...status, owner: token() }, 403)
  await request({ ...meta, owner: token() }, 403)
  await request({ op: 'claim', claim }, 409)
  await request({ ...last, body: token(30) }, 400)
  await request({ ...last, index: 3 }, 400)
  await request(meta)
  await request(last)
  await request(seal, 409)
  await request(part)
  await request(part)
  await request({ ...part, body: token(262172) }, 409)
  await request(seal)
  await request(seal)
  assert.deepEqual(await request(status), { state: 'ready' })
  const claims = [claim, token()]
  const results = await Promise.allSettled(claims.map((claim) => request({ op: 'claim', claim })))
  const winner = results.findIndex((r) => r.status === 'fulfilled')
  assert.ok(winner >= 0)
  const credential = claims[winner]
  const loser = claims[1 - winner]
  assert.match(results[1 - winner].reason.message, /Link in use/)
  await request({ op: 'claim', claim: loser }, 409)
  assert.deepEqual(await request({ op: 'claim', claim: credential }), { size, body: meta.body })
  assert.deepEqual(await request(status), { state: 'claimed' })
  const get = { op: 'get', claim: credential, index: 1 }
  await request({ ...get, claim: loser }, 403)
  assert.deepEqual(await request(get), { body: part.body })
  assert.deepEqual(await request({ ...get, index: 2 }), { body: last.body })
  const ack = { op: 'ack', claim: credential, receipt: token() }
  await request({ ...ack, claim: loser }, 403)
  await request(ack)
  await request(ack)
  await request({ ...ack, receipt: token() }, 409)
  assert.deepEqual(await request(status), { state: 'received', receipt: ack.receipt })
  await request(get, 409)
  assert.deepEqual((await db.hkeys(key)).sort(), ['claim', 'owner', 'receipt', 'size', 'state'])
  assert.ok((await db.pttl(key)) < ttl)
})

test('cancel and expiry destroy payloads, do not refund quotas or allow late puts', redis, async (t) => {
  const db = new Redis(url)
  t.after(() => db.disconnect())
  const { key, request, prefix } = await setup(t)
  const owner = token()
  const create = { op: 'create', owner, size: 0 }
  const put = { op: 'put', owner, index: 0, body: token(100) }
  await request(create)
  await request(put)
  await request({ op: 'seal', owner })
  await request({ op: 'cancel', owner: token() }, 403)
  await request({ op: 'cancel', owner })
  await request({ op: 'cancel', owner })
  assert.deepEqual(await db.hgetall(key), { state: 'cancelled' })
  await request(create, 409)
  await request(put, 404)
  await request({ op: 'claim', claim: token() }, 404)
  assert.equal(await db.get(prefix + 'bytes'), '65536')
  const fresh = await setup(t)
  await fresh.request(create)
  await fresh.request(put)
  await db.pexpire(fresh.key, 1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  await fresh.request({ op: 'status', owner }, 404)
  await fresh.request(put, 404)
  assert.equal(await db.exists(fresh.key), 0)
})

test('daily and minute limits apply across IDs before allocating storage', redis, async (t) => {
  const db = new Redis(url)
  t.after(() => db.disconnect())
  const { request, prefix, key } = await setup(t)
  const create = { op: 'create', size: 8388608, owner: token() }
  for (let i = 0; i < 3; i++) await request({ ...create, id: token(16) })
  await request(create, 429)
  assert.equal(await db.exists(key), 0)
  assert.equal(await db.get(prefix + 'bytes'), '25165824')
  const fresh = await setup(t)
  for (const [name, limit] of [['bytes', 67108864], ['count', 512], ['minute', 1800]]) {
    await db.set(fresh.prefix + name, limit, 'EX', 5)
    await fresh.request(create, 429)
    await db.del(fresh.prefix + name)
  }
  assert.equal(await db.exists(fresh.key), 0)
})

test('independent workers share an 8 MiB transfer and meter download retries', redis, async (t) => {
  const { request, prefix, id } = await setup(t)
  const peer = await setup(t, undefined, prefix)
  const db = new Redis(url)
  t.after(() => db.disconnect())
  const owner = token()
  const claim = token()
  const size = 8 * 1024 * 1024
  await request({ op: 'create', size, owner })
  const body = token(4124)
  await request({ op: 'put', owner, index: 0, body })
  const parts = Array.from({ length: 32 }, () => token(262172))
  for (const [i, body] of parts.entries()) {
    await request({ op: 'put', owner, index: i + 1, body })
  }
  await request({ op: 'seal', owner })
  assert.deepEqual(await peer.request({ id, op: 'claim', claim }), { size, body })
  for (const [i, body] of parts.entries()) {
    assert.deepEqual(await peer.request({ id, op: 'get', claim, index: i + 1 }), { body })
  }
  await db.set(prefix + 'read', 100663296, 'EX', 10)
  await peer.request({ id, op: 'get', claim, index: 1 }, 429)
  await peer.request({ id, op: 'claim', claim }, 429)
  const receipt = token()
  await peer.request({ id, op: 'ack', claim, receipt })
  assert.deepEqual(await request({ op: 'status', owner }), { state: 'received', receipt })
})
