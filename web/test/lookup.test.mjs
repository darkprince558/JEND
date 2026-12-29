import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JendWebRTC } from '../src/lib/webrtc.ts'

test('retry only ambiguous lookup misses before a pair is formed', async (t) => {
  const original = {
    window: globalThis.window,
    WebSocket: globalThis.WebSocket,
    RTCPeerConnection: globalThis.RTCPeerConnection,
  }
  t.after(() => Object.assign(globalThis, original))
  globalThis.window = { location: { hostname: 'localhost' } }
  globalThis.RTCPeerConnection = class {}
  const sockets = []
  globalThis.WebSocket = class {
    constructor() {
      sockets.push(this)
      queueMicrotask(() => this.onopen())
    }
    send(data) {
      this.join = JSON.parse(data)
    }
    close() {}
  }
  async function attempt(code, reason, expected, matched = false, isSender = false) {
    sockets.length = 0
    const peer = new JendWebRTC()
    const errors = []
    peer.onError = (s) => errors.push(s)
    await peer.connectSignalingServer('ABC123', isSender, 'transfer')
    if (matched) await sockets[0].onmessage({ data: '{"type":"peer-joined"}' })
    for (let n = 0; n < expected; n++) {
      assert.equal(sockets[n].join.room, 'ABC123')
      sockets[n].onclose({ code, reason })
      await Promise.resolve()
    }
    assert.equal(sockets.length, expected)
    assert.equal(errors.length, 1)
  }
  await attempt(4004, '', 4)
  await attempt(4004, 'inactive', 1)
  await attempt(4004, '', 1, true)
  await attempt(4004, '', 1, false, true)
  await attempt(4005, '', 1)
  await attempt(1008, '', 1)
})
