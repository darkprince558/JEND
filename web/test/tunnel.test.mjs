import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { WebSocket } from 'ws'
import { admissionMs, attachTunnel, chatDescription } from '../server/tunnel.js'

const description = [
  'v=0',
  'o=someone 12 34 IN IP4 192.168.1.42',
  's=personal computer',
  't=0 0',
  'a=group:BUNDLE 0',
  'm=application 50000 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP6 2001:db8::1',
  'a=ice-ufrag:one',
  'a=ice-pwd:two',
  'a=fingerprint:sha-256 00:12:AB',
  'a=sctp-port:5000',
  'a=mid:0',
  'a=setup:actpass',
  'a=candidate:123 1 udp 16777215 203.0.113.9 443 typ relay raddr 192.168.1.42 rport 3456 generation 0 network-cost 999',
  'a=remote-candidates:1 192.168.1.42 3456',
  'a=end-of-candidates',
  '',
].join('\r\n')
test('private chat forwards only data-channel SDP with relay candidates', () => {
  const result = chatDescription(description)
  assert.match(result, /203\.0\.113\.9 443 typ relay\r\n/)
  assert.match(result, /a=fingerprint:sha-256 00:12:AB/)
  assert.match(result, /a=ice-pwd:two/)
  assert.doesNotMatch(
    result,
    /192\.168|2001:db8|someone|personal|raddr|rport|network-cost|remote-candidates/,
  )
  for (const type of ['host', 'srflx', 'prflx'])
    assert.equal(chatDescription(description.replace('typ relay', 'typ ' + type)), undefined)
  assert.equal(
    chatDescription(description + 'a=candidate:123 1 udp 16777215 192.168.1.42 443 typ host\r\n'),
    undefined,
  )
  assert.equal(chatDescription(description.replace('203.0.113.9', 'computer.local')), undefined)
  assert.equal(chatDescription(description.replace('m=application', 'm=audio')), undefined)
  assert.equal(chatDescription(description.split('a=candidate')[0]), undefined)
})

test('a later arrival cannot extend the window for admitting new peers', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  const rooms = new Map()
  class Socket extends EventEmitter {
    send(data) {
      this.frame = JSON.parse(data)
    }
    close(code) {
      this.code = code
      this.emit('close')
    }
  }
  function enter(intent) {
    const s = new Socket()
    attachTunnel(rooms, s, { room: 'room', mode: 'tunnel', intent })
    return s
  }
  const a = enter('create')
  t.mock.timers.tick(admissionMs - 10)
  const b = enter('join')
  assert.equal(b.frame.expiresInMs, 10)
  t.mock.timers.tick(10)
  assert.equal(a.code, 1000)
  assert.equal(b.code, 1000)
  assert.equal(enter('join').code, 4004)
  assert.equal(rooms.size, 0)
})

for (const shared of [false, true]) {
  test(
    'concurrent mesh joins, isolated chat and directed signaling ' +
      (shared ? 'across Redis workers' : 'in process'),
    {
      skip: shared && !process.env.JEND_TEST_REDIS_URL,
      timeout: 15000,
    },
    async (t) => {
      // Never use a deployed application database for tests.
      if (shared) process.env.JEND_REDIS_URL = process.env.JEND_TEST_REDIS_URL
      else delete process.env.JEND_REDIS_URL
      const clients = [],
        servers = []
      t.after(() => {
        for (const c of clients) c.terminate()
        for (const s of servers) s.close()
      })
      for (let i = 0; i < (shared ? 3 : 1); i++) {
        const { default: s } = await import('../api/ws.js?mesh=' + shared + '-' + i)
        servers.push(s)
        s.listen(0, '127.0.0.1')
        await once(s, 'listening')
      }
      const room = randomBytes(10).toString('hex')
      async function join(mode, intent = 'join', rejected = 0, key = room) {
        const s = servers[clients.length % servers.length]
        const c = new WebSocket('ws://127.0.0.1:' + s.address().port + '/api/ws')
        clients.push(c)
        await once(c, 'open')
        const reply = once(c, rejected ? 'close' : 'message')
        c.send(JSON.stringify({ type: 'join', mode, intent, room: key }))
        const [response] = await reply
        if (rejected) return assert.equal(response, rejected)
        const frame = JSON.parse(response)
        assert.equal(frame.type, 'members')
        assert.ok(frame.expiresInMs > 0 && frame.expiresInMs <= admissionMs)
        assert.match(frame.id, /^[0-9a-f-]{36}$/)
        return { ...frame, c }
      }
      await join('tunnel', 'create', 1008, 'short')
      const a = await join('tunnel', 'create')
      await join('tunnel', 'create', 4009)
      await join('group-chat', 'join', 4004)
      const newcomers = await Promise.all(Array.from({ length: 7 }, () => join('tunnel')))
      const members = [a, ...newcomers].sort((a, b) => a.peers.length - b.peers.length)
      assert.equal(new Set(members.map((m) => m.id.slice(0, 6))).size, 8)
      for (const [index, member] of members.entries())
        assert.deepEqual(
          member.peers.sort(),
          members
            .slice(0, index)
            .map((m) => m.id)
            .sort(),
        )
      await join('tunnel', 'join', 4008)
      const x = await join('group-chat', 'create')
      const y = await join('group-chat')
      assert.deepEqual(x.peers, [])
      assert.deepEqual(y.peers, [x.id])
      const send = (from, to, sdp) =>
        from.c.send(
          JSON.stringify({
            type: 'offer',
            room,
            to: to.id,
            from: 'spoof',
            username: 'private',
            sdp,
          }),
        )
      const delivered = once(x.c, 'message')
      send(a, x, description)
      send(y, x, description)
      const response = JSON.parse((await delivered)[0])
      assert.deepEqual(response, { type: 'offer', sdp: chatDescription(description), from: y.id })
      const rejected = once(y.c, 'close')
      send(y, x, description.replace('typ relay', 'typ host'))
      assert.equal((await rejected)[0], 1008)
      const b = members[1]
      const left = once(b.c, 'close')
      b.c.close()
      await left
      const c = members[2]
      const signal = once(a.c, 'message')
      const direct = description.replace('typ relay', 'typ host')
      send(c, a, direct)
      assert.deepEqual(JSON.parse((await signal)[0]), { type: 'offer', sdp: direct, from: c.id })
    },
  )
}
