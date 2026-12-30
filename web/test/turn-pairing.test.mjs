import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { JendWebRTC } from '../src/lib/webrtc.ts'

async function pair(t, { sender = false, mode = 'transfer', direct = false } = {}) {
  const actions = []
  let socket
  const globals = {
    window: { location: { hostname: 'fixture.invalid', host: 'fixture.invalid', protocol: 'https:' } },
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() { socket = this }
      send(data) { actions.push(JSON.parse(data).type) }
      close() {}
    },
    RTCPeerConnection: class {
      setConfiguration(config) { actions.push(config.iceServers.at(-1).urls) }
      async setRemoteDescription() { actions.push('remote') }
      async createOffer() { return { type: 'offer' } }
      async createAnswer() { return { type: 'answer' } }
      async setLocalDescription() {}
      close() {}
    },
    RTCSessionDescription: class {},
  }
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else delete globalThis[name]
    })
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
  let release
  const fetch = t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    actions.push(url)
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Error('aborted')))
      release = () => resolve(Response.json({
        username: 'fixture', password: 'fake', uris: ['turn:relay.invalid:3478'],
      }))
    })
  })
  const peer = new JendWebRTC()
  peer.directOnly = direct
  peer.onError = error => actions.push(error)
  peer.onPeerFound = () => actions.push('paired')
  const send = (type, extra) => socket.onmessage({ data: JSON.stringify({ type, ...extra }) })
  const connected = peer.connectSignalingServer('ABC123', sender, mode)
  socket.onopen()
  if (sender) send('room-ready')
  await connected
  assert.deepEqual(actions, ['join'])
  return { peer, socket, actions, send, fetch, release: () => release() }
}

test('unclaimed and expired invitations spend no TURN grant', async t => {
  const sender = await pair(t, { sender: true })
  sender.peer.disconnect()
  assert.equal(sender.fetch.mock.callCount(), 0)
  const receiver = await pair(t)
  receiver.socket.onclose({ code: 4004, reason: 'inactive' })
  assert.match(receiver.actions.at(-1), /No active transfer/)
  assert.equal(receiver.fetch.mock.callCount(), 0)
})

test('large-file sender and receiver never request relay credentials', async t => {
  const sender = await pair(t, { sender: true, direct: true })
  sender.send('peer-joined')
  await tick()
  assert.deepEqual(sender.actions, ['join', 'paired', 'offer'])
  const receiver = await pair(t)
  receiver.send('peer-joined', { directOnly: true })
  receiver.send('offer')
  await tick()
  assert.equal(receiver.peer.directOnly, true)
  assert.deepEqual(receiver.actions, ['join', 'paired', 'remote', 'answer'])
})

for (const role of ['sender', 'receiver', 'legacy']) {
  test(role + ' applies one fresh grant before SDP and preserves order', async t => {
    const { actions, send, release } = await pair(t, {
      sender: role === 'sender', mode: role === 'legacy' ? null : 'transfer',
    })
    if (role !== 'legacy') send('peer-joined')
    if (role !== 'sender') send('offer')
    await tick()
    assert.deepEqual(actions, ['join', 'paired', '/api/turn'])
    release()
    await tick()
    assert.deepEqual(actions.slice(3), [
      'turn:relay.invalid:3478', ...(role === 'sender' ? ['offer'] : ['remote', 'answer']),
    ])
  })
}

test('canceling a pending grant suppresses queued SDP', async t => {
  const { send, peer, actions, fetch } = await pair(t)
  send('peer-joined')
  send('offer')
  await tick()
  peer.disconnect()
  await tick()
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  assert.deepEqual(actions, ['join', 'paired', '/api/turn'])
})

test('optional TURN timeout continues with direct ICE after the original 4.5 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { send, actions } = await pair(t, { sender: true })
  send('peer-joined')
  await tick()
  t.mock.timers.tick(4499)
  await tick()
  assert.deepEqual(actions, ['join', 'paired', '/api/turn'])
  t.mock.timers.tick(1)
  await tick()
  assert.deepEqual(actions.slice(3), ['stun:stun.l.google.com:19302', 'offer'])
})

test('signaler close aborts credential acquisition and rejects queued offers', async t => {
  const { send, socket, fetch, actions } = await pair(t)
  send('peer-joined')
  send('offer')
  await tick()
  socket.onclose({ code: 1000 })
  await tick()
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  assert.equal(actions.length, 4)
  assert.match(actions.at(-1), /Connection ended/)
})
