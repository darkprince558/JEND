import { once } from 'node:events'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
test(
  'parallel rooms on isolated server instances',
  { timeout: 20000, skip: !process.env.JEND_TEST_REDIS_URL },
  async (t) => {
    process.env.JEND_REDIS_URL = process.env.JEND_TEST_REDIS_URL
    const servers = await Promise.all(
      [0, 1, 2].map(async (i) => {
        const { default: s } = await import('../api/ws.js?test=' + i)
        s.listen(0, '127.0.0.1')
        await once(s, 'listening')
        return s
      }),
    )
    const clients = []
    t.after(() => {
      for (const sock of clients) sock.terminate()
      for (const s of servers) s.close()
    })
    async function open(i) {
      const c = new WebSocket('ws://127.0.0.1:' + servers[i].address().port + '/api/ws')
      clients.push(c)
      await once(c, 'open')
      return c
    }
    async function pair(i) {
      const room = randomBytes(3).toString('hex')
      const mode = i % 2 ? 'chat' : 'transfer'
      const [a, b, c] = await Promise.all([open(0), open(1), open(2)])
      function join(socket, intent, kind = mode) {
        socket.send(
          JSON.stringify({
            type: 'join',
            room,
            mode: kind,
            intent,
            ready: true,
            directOnly: i % 3 === 0,
          }),
        )
      }
      const ready = once(a, 'message')
      join(a, 'create')
      assert.equal(JSON.parse((await ready)[0]).type, 'room-ready')
      const paired = Promise.all([once(a, 'message'), once(b, 'message')])
      join(b, 'join')
      for (const [json] of await paired) {
        const notice = JSON.parse(json)
        assert.equal(notice.type, 'peer-joined')
        assert.equal(!!notice.directOnly, mode === 'transfer' && i % 3 === 0)
      }
      const closed = once(c, 'close')
      join(c, 'join')
      assert.equal((await closed)[0], 1008)
      for (const [from, to, type] of [
        [a, b, 'offer'],
        [b, a, 'answer'],
        [a, b, 'candidate'],
      ]) {
        const delivered = once(to, 'message')
        from.send(JSON.stringify({ type, room, payload: { id: i } }))
        assert.deepEqual(JSON.parse((await delivered)[0]), { type, payload: { id: i } })
      }
      const disconnected = once(b, 'close')
      a.close()
      await disconnected
      const d = await open(2)
      const spent = once(d, 'close')
      join(d, 'join')
      assert.equal((await spent)[0], 4004)
    }
    await Promise.all(Array.from({ length: 20 }, (_, i) => pair(i)))
  },
)
