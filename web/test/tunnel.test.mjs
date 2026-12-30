import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { EventEmitter, on, once } from 'node:events'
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
    readyState = 1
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
    attachTunnel(rooms, s, { room: 'room', mode: 'tunnel', intent, approval: true })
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

test('host recovery needs an admitted peer and expires after 30 seconds', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  const rooms = new Map()
  function enter(intent, hostToken) {
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1,
      send(data) {
        this.frame = JSON.parse(data)
      },
      close(code) {
        this.readyState = 3
        this.code = code
        this.emit('close')
      },
    })
    socket.decide = attachTunnel(rooms, socket, {
      room: 'test',
      mode: 'group-chat',
      intent,
      approval: true,
      hostToken,
    })
    return socket
  }
  const host = enter('create')
  const token = host.frame.hostToken
  assert.equal(enter('join', token).code, 4004)
  const guest = enter('join')
  host.decide(guest.frame.id, { type: 'approve' })
  host.close(1000)
  t.mock.timers.tick(29999)
  const recovered = enter('join', token)
  assert.equal(recovered.frame.expiresInMs, admissionMs - 29999)
  assert.equal(recovered.frame.type, 'members')
  const rotated = recovered.frame.hostToken
  recovered.close(1000)
  t.mock.timers.tick(30000)
  assert.equal(enter('join', rotated).code, 4004)
  assert.equal(guest.readyState, 1)
  guest.close(1000)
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
      async function join(mode, intent = 'join', rejected = 0, extra = {}) {
        const s = servers[clients.length % servers.length]
        const c = new WebSocket('ws://127.0.0.1:' + s.address().port + '/api/ws')
        clients.push(c)
        await once(c, 'open')
        const messages = on(c, 'message')
        const next = async (type) => {
          const frame = JSON.parse((await messages.next()).value[0])
          assert.equal(frame.type, type)
          return frame
        }
        const reply = rejected
          ? once(c, 'close')
          : next(intent === 'create' || extra.hostToken ? 'members' : 'pending')
        c.send(JSON.stringify({ type: 'join', mode, intent, room, approval: true, ...extra }))
        if (rejected) return assert.equal((await reply)[0], rejected)
        const frame = await reply
        assert.ok(frame.expiresInMs > 0 && frame.expiresInMs <= admissionMs)
        assert.match(frame.id, /^[0-9a-f-]{36}$/)
        if (frame.type === 'members') {
          assert.equal(frame.approval, true)
          assert.match(frame.hostToken, /^[0-9a-f]{64}$/)
        } else {
          assert.equal(frame.hostToken, undefined)
          assert.equal(frame.peers, undefined)
        }
        return { ...frame, c, next }
      }
      const decide = (host, to, type = 'approve') => host.c.send(JSON.stringify({ type, to, room }))
      const send = (from, to, sdp = description) =>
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
      const approve = async (host, guest) => {
        decide(host, guest.id)
        const frame = await guest.next('members')
        assert.equal(frame.id, guest.id)
        assert.equal(frame.hostToken, undefined)
        assert.equal(frame.approval, true)
        assert.ok(frame.expiresInMs <= guest.expiresInMs)
        assert.equal((await host.next('withdraw')).id, guest.id)
        return { ...guest, ...frame }
      }
      const request = async (host, mode) => {
        const guest = await join(mode)
        assert.deepEqual(await host.next('request'), { type: 'request', id: guest.id })
        return guest
      }
      await join('tunnel', 'create', 1008, { room: 'short' })
      await join('tunnel', 'create', 4012, { approval: undefined })
      const a = await join('tunnel', 'create')
      await join('tunnel', 'create', 4009)
      await join('group-chat', 'join', 4004)
      await join('tunnel', 'join', 4012, { approval: false })
      const declined = await request(a, 'tunnel')
      const denied = once(declined.c, 'close')
      decide(a, declined.id, 'deny')
      assert.equal((await denied)[0], 4010)
      assert.equal((await a.next('withdraw')).id, declined.id)
      const withdrawn = await request(a, 'tunnel')
      withdrawn.c.close()
      assert.equal((await a.next('withdraw')).id, withdrawn.id)
      decide(a, withdrawn.id)
      const premature = await request(a, 'tunnel')
      const blocked = once(premature.c, 'close')
      send(premature, a)
      assert.equal((await blocked)[0], 1008)
      assert.equal((await a.next('withdraw')).id, premature.id)
      const newcomers = await Promise.all(Array.from({ length: 7 }, () => join('tunnel')))
      const notices = await Promise.all(newcomers.map(() => a.next('request')))
      assert.deepEqual(notices.map((n) => n.id).sort(), newcomers.map((n) => n.id).sort())
      await join('tunnel', 'join', 4008)
      // A pending participant can neither send nor receive signaling.
      send(a, newcomers[0])
      for (const guest of newcomers) decide(a, guest.id)
      const approved = await Promise.all(
        newcomers.map(async (guest) => {
          const frame = await guest.next('members')
          assert.equal(frame.id, guest.id)
          assert.equal(frame.approval, true)
          assert.equal(frame.hostToken, undefined)
          return { ...guest, ...frame }
        }),
      )
      for (const guest of newcomers) assert.equal((await a.next('withdraw')).id, guest.id)
      const members = [a, ...approved].sort((a, b) => a.peers.length - b.peers.length)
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
      const y = await approve(x, await request(x, 'group-chat'))
      assert.deepEqual(x.peers, [])
      assert.deepEqual(y.peers, [x.id])
      send(a, x)
      send(y, x)
      assert.deepEqual(await x.next('offer'), {
        type: 'offer',
        sdp: chatDescription(description),
        from: y.id,
      })
      const b = members[1]
      send(b, a)
      assert.deepEqual(await a.next('offer'), {
        type: 'offer',
        sdp: chatDescription(description),
        from: b.id,
      })
      for (const [guest, host] of [
        [y, x],
        [b, a],
      ]) {
        const rejected = once(guest.c, 'close')
        send(guest, host, description.replace('typ relay', 'typ host'))
        assert.equal((await rejected)[0], 1008)
      }
      const guest = await approve(x, await request(x, 'group-chat'))
      const joiner = await request(x, 'group-chat')
      const unauthorized = once(guest.c, 'close')
      decide(guest, joiner.id)
      assert.equal((await unauthorized)[0], 1008)
      const admitted = await approve(x, joiner)
      const waiting = await request(x, 'group-chat')
      const pendingFrames = []
      waiting.c.on('message', (data) => pendingFrames.push(JSON.parse(data)))
      const ended = once(waiting.c, 'close')
      x.c.close()
      assert.equal((await ended)[0], 4004)
      assert.deepEqual(pendingFrames, [])
      assert.deepEqual(await admitted.next('invites'), { type: 'invites', open: false })
      await join('group-chat', 'join', 4004)
      await join('group-chat', 'join', 4004, { hostToken: '0'.repeat(64) })
      const resumed = await join('group-chat', 'join', 0, { hostToken: x.hostToken })
      assert.notEqual(resumed.hostToken, x.hostToken)
      assert.deepEqual(await admitted.next('invites'), { type: 'invites', open: true })
      assert.deepEqual(resumed.peers, [admitted.id])
      assert.ok(resumed.expiresInMs <= x.expiresInMs)
      await join('group-chat', 'join', 4004, { hostToken: x.hostToken })
      const retired = once(resumed.c, 'close')
      const replacement = await join('group-chat', 'join', 0, { hostToken: resumed.hostToken })
      assert.equal((await retired)[0], 4004)
      const next = await approve(replacement, await request(replacement, 'group-chat'))
      assert.deepEqual(next.peers.sort(), [admitted.id, replacement.id].sort())
    },
  )
}
