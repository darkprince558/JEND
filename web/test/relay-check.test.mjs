import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gatherRelay, probeRelay } from '../src/lib/relayCheck.ts'

const relay = 'a=candidate:1 1 UDP 100 192.0.2.2 12345 typ relay\r\n'
class TestPeer extends EventTarget {
  localDescription = { sdp: '' }
  iceGatheringState = 'gathering'
  createOffer() {
    return {}
  }
  createAnswer() {
    return {}
  }
  setLocalDescription() {}
  add(sdp) {
    this.localDescription.sdp += sdp
    this.dispatchEvent(new Event('icecandidate'))
  }
  complete() {
    this.iceGatheringState = 'complete'
    this.dispatchEvent(new Event('icegatheringstatechange'))
  }
}

test('Tunnel does not wait seven seconds for blocked ports once a relay is ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pc = new TestPeer()
  let sent = false
  const answer = gatherRelay(pc, false, new AbortController().signal).then((sdp) => {
    sent = true
    return sdp
  })
  await new Promise((resolve) => setImmediate(resolve))
  pc.add('a=ice-options:trickle\r\n')
  t.mock.timers.tick(1000)
  await Promise.resolve()
  assert.equal(sent, false)
  pc.add(relay)
  t.mock.timers.tick(290)
  pc.add(relay.replace('12345', '45678'))
  t.mock.timers.tick(110)
  assert.equal(await answer, 'a=ice-options:trickle\r\n' + relay + relay.replace('12345', '45678'))
})

test('Cancellation discards pending SDP and a completed gather returns immediately', async () => {
  const pc = new TestPeer()
  const controller = new AbortController()
  const result = gatherRelay(pc, true, controller.signal)
  pc.add(relay)
  controller.abort()
  assert.equal(await result, '')
  pc.complete()
  assert.equal(await gatherRelay(pc, true, new AbortController().signal), relay)
})

test('Relay test never creates a peer if credentials are denied', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }))
  const original = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection')
  const peer = t.mock.fn()
  Object.defineProperty(globalThis, 'RTCPeerConnection', { value: peer, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'RTCPeerConnection', original)
    else delete globalThis.RTCPeerConnection
  })
  assert.equal(await probeRelay('/api/turn', new AbortController()), 'unavailable')
  assert.equal(request.mock.callCount(), 1)
  assert.equal(request.mock.calls[0].arguments[0], '/api/turn')
  assert.equal(peer.mock.callCount(), 0)
})
