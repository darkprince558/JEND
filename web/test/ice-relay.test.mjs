import { test } from 'node:test'
import assert from 'node:assert/strict'
import { iceConfiguration, applyIceConfiguration } from '../src/lib/webrtc.ts'

const endpoint = 'https://fixture.invalid/relay'
const tls = 'turns:relay.invalid:443?transport=tcp'
const tcp = 'turn:relay.invalid:3478?transport=tcp'
const direct = { urls: 'stun:stun.l.google.com:19302' }
const relay = urls => ({ urls, username: 'fake', credential: 'example' })

test('TURN over TLS on 443 is used only when advertised by the credential service', async t => {
  const payloads = [
    { username: 'fake', password: 'example', uris: [tcp] },
    { username: 'fake', password: 'example', uris: [tcp, tls] },
    { iceServers: [{ urls: 'stun:fixture.invalid' }, relay([tcp, tls])] },
    { iceServers: [null, relay(['not-TURN', 'turn:user@host', 'turns:host:99999']), relay(tls)] },
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json(payloads.shift()))
  assert.deepEqual((await iceConfiguration(endpoint)).iceServers, [direct, relay(tcp)])
  assert.deepEqual((await iceConfiguration(endpoint)).iceServers, [direct, relay(tcp), relay(tls)])
  assert.deepEqual(await iceConfiguration(endpoint, true), {
    iceServers: [relay(tcp), relay(tls)], iceTransportPolicy: 'relay',
  })
  assert.deepEqual((await iceConfiguration(endpoint, true)).iceServers, [relay(tls)])
})

test('required relay refuses absent, denied, malformed and unreachable credential services', async t => {
  const replies = [
    Response.json({}),
    Response.json({ iceServers: [relay(tls)] }, { status: 403 }),
    Response.json({ iceServers: [{ urls: tls }] }),
    Response.json({ iceServers: [relay('turns:relay.invalid:443?transport=udp')] }),
    new Response('malformed'),
  ]
  t.mock.method(globalThis, 'fetch', async () => {
    if (replies.length) return replies.shift()
    throw Error('timeout')
  })
  for (let i = 0; i < 6; ++i) await assert.rejects(iceConfiguration(endpoint, true), /Relay unavailable/)
})

test('one unsupported server leaves other transports usable, enforcing the requested policy', () => {
  let applied
  const peer = { setConfiguration(config) {
    if (config.iceServers.some(server => server.urls === tcp)) throw Error('unsupported')
    applied = config
  }}
  applyIceConfiguration(peer, { iceTransportPolicy: 'relay', iceServers: [relay(tcp), relay(tls)] })
  assert.deepEqual(applied, { iceTransportPolicy: 'relay', iceServers: [relay(tls)] })
  assert.throws(() => applyIceConfiguration(peer, {
    iceTransportPolicy: 'relay', iceServers: [relay(tcp)],
  }), /Relay unavailable/)
  applyIceConfiguration(peer, { iceTransportPolicy: 'all', iceServers: [direct, relay(tcp)] })
  assert.deepEqual(applied, { iceTransportPolicy: 'all', iceServers: [direct] })
})
