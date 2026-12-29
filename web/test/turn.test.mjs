import { test } from 'node:test'
import assert from 'node:assert/strict'
import { turnHandler, limiter } from '../server/turn.js'

const env = { JEND_TURN_KEY_ID: 'a'.repeat(32), JEND_TURN_SECRET: 'fixture-only' }
const tls = 'turns:turn.cloudflare.com:443?transport=tcp'
const invoke = async (fn, headers = {}, method = 'GET') => {
  const resp = {
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v
    },
    end(b) {
      this.body = JSON.parse(b)
    },
  }
  await fn(
    {
      method,
      headers: { host: 'www.jend.app', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    },
    resp,
  )
  return resp
}

test('return only short-lived TURN credentials and approved transports to the CLI and site', async () => {
  let calls = 0
  const issue = turnHandler(env, async (url, init) => {
    calls++
    assert.equal(
      url,
      'https://rtc.live.cloudflare.com/v1/turn/keys/' +
        env.JEND_TURN_KEY_ID +
        '/credentials/generate-ice-servers',
    )
    assert.equal(init.headers.Authorization, 'Bearer fixture-only')
    assert.deepEqual(JSON.parse(init.body), { ttl: 900 })
    assert.equal(init.redirect, 'error')
    return Response.json({
      iceServers: [
        { urls: ['stun:example.test:1234'] },
        { urls: ['turn:attacker.invalid', tls], username: 'user', credential: 'temporary' },
      ],
      secret: 'fixture-only',
    })
  })
  for (const headers of [{}, { origin: 'https://www.jend.app', 'sec-fetch-site': 'same-origin' }]) {
    const r = await invoke(issue, headers)
    assert.equal(r.statusCode, 200)
    assert.match(r.headers['Cache-Control'], /no-store/)
    assert.deepEqual(r.body, { username: 'user', password: 'temporary', ttl: 900, uris: [tls] })
  }
  assert.equal((await invoke(issue, { origin: 'https://example.org' })).statusCode, 403)
  assert.equal((await invoke(issue, { 'sec-fetch-site': 'cross-site' })).statusCode, 403)
  assert.equal((await invoke(issue, {}, 'POST')).statusCode, 405)
  assert.equal(calls, 2)
})

test('relay failure and absent configuration fail closed without leaking secrets', async () => {
  for (const issue of [
    turnHandler({}),
    turnHandler(env, () => {
      throw new Error(env.JEND_TURN_SECRET)
    }),
    turnHandler(env, () => Response.json({ iceServers: [] })),
  ]) {
    const r = await invoke(issue)
    assert.equal(r.statusCode, 503)
    assert.deepEqual(r.body, {})
  }
})

test('a client cannot mint an unlimited number of credentials', async () => {
  let count = 0
  const issue = turnHandler(env, () => {
    count++
    return Response.json({}, { status: 503 })
  })
  for (let i = 0; i < 60; i++) await invoke(issue, { 'x-forwarded-for': '10.0.0.' + i })
  const r = await invoke(issue)
  assert.equal(r.statusCode, 429)
  assert.equal(count, 60)
})
test(
  'credential limits apply across processes',
  { skip: !process.env.JEND_TEST_REDIS_URL },
  async (t) => {
    const servers = [
      limiter(process.env.JEND_TEST_REDIS_URL),
      limiter(process.env.JEND_TEST_REDIS_URL),
    ]
    t.after(() => servers.forEach((s) => s.close()))
    const id = crypto.randomUUID()
    const results = await Promise.all(
      Array.from({ length: 65 }, (_, i) => servers[i % 2].allow(id)),
    )
    assert.equal(results.filter(Boolean).length, 60)
  },
)
