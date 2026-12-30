import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { WebSocket } from 'ws'

for (const shared of [false, true]) {
  test(
    'only standard eight-character and opted-in legacy transfers accept either case ' +
      (shared ? 'across servers' : 'in memory'),
    { timeout: 15000, skip: shared && !process.env.JEND_TEST_REDIS_URL },
    async (t) => {
      if (shared) process.env.JEND_REDIS_URL = process.env.JEND_TEST_REDIS_URL
      else delete process.env.JEND_REDIS_URL
      const servers = [],
        clients = []
      t.after(() => {
        for (const c of clients) c.terminate()
        for (const s of servers) s.close()
      })
      for (let i = 0; i < (shared ? 2 : 1); i++) {
        const { default: s } = await import('../api/ws.js?case=' + shared + i)
        servers.push(s)
        s.listen(0, '127.0.0.1')
        await once(s, 'listening')
      }
      async function open(index) {
        const c = new WebSocket(
          'ws://127.0.0.1:' + servers[index % servers.length].address().port + '/api/ws',
        )
        clients.push(c)
        await once(c, 'open')
        return c
      }
      const join = (c, room, intent = 'join', flexibleCase = false) =>
        c.send(
          JSON.stringify({
            type: 'join',
            room,
            mode: 'transfer',
            intent,
            ready: true,
            flexibleCase,
          }),
        )
      for (const [prefix, length, optIn, flexible] of [
        ['AB', 6, true, true],
        ['CD', 6, false, false],
        ['eF', 6, true, false],
        ['GH', 8, false, true],
        ['iJ', 24, true, false],
      ]) {
        const room = prefix + randomBytes((length - 2) / 2).toString('hex').toUpperCase()
        const host = await open(0)
        const ready = once(host, 'message')
        join(host, room, 'create', optIn)
        assert.equal(JSON.parse((await ready)[0]).type, 'room-ready')
        if (!flexible) {
          const invalid = await open(1)
          const rejected = once(invalid, 'close')
          join(invalid, room.toLowerCase())
          assert.equal((await rejected)[0], 4004)
        }
        const guest = await open(1)
        const entered = flexible ? room[0].toLowerCase() + room.slice(1) : room
        const paired = Promise.all([once(host, 'message'), once(guest, 'message')])
        join(guest, entered)
        for (const [msg] of await paired) assert.equal(JSON.parse(msg).type, 'peer-joined')
        const delivered = once(host, 'message')
        guest.send(JSON.stringify({ type: 'candidate', room: entered, payload: { id: 1 } }))
        assert.deepEqual(JSON.parse((await delivered)[0]), {
          type: 'candidate',
          payload: { id: 1 },
        })
        const closed = once(host, 'close')
        guest.close()
        await closed
        const late = await open(1)
        const inactive = once(late, 'close')
        join(late, room)
        assert.equal((await inactive)[0], 4004)
      }
    },
  )
}
