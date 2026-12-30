import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { on, once } from 'node:events'
import { WebSocket } from 'ws'

for (const redis of [false, true])
  test(
    'renewable tunnel preserves membership and gates late joins ' +
      (redis ? 'across workers' : 'in memory'),
    { skip: redis && !process.env.JEND_TEST_REDIS_URL, timeout: 12500 },
    async (t) => {
      if (redis) process.env.JEND_REDIS_URL = process.env.JEND_TEST_REDIS_URL
      else delete process.env.JEND_REDIS_URL
      const servers = [],
        sockets = []
      t.after(() => {
        for (const c of sockets) c.terminate()
        for (const s of servers) s.close()
      })
      for (let i = 0; i < (redis ? 2 : 1); i++) {
        const { default: s } = await import('../api/ws.js?live=' + redis + i)
        servers.push(s)
        s.listen(0, '127.0.0.1')
        await once(s, 'listening')
      }
      const room = randomBytes(10).toString('hex')
      async function connect(props = {}) {
        const server = servers[sockets.length % servers.length]
        const c = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/ws')
        sockets.push(c)
        const events = on(c, 'message')
        c.read = async (type) => {
          const m = JSON.parse((await events.next()).value[0])
          assert.equal(m.type, type)
          return m
        }
        c.closed = once(c, 'close').then(([code]) => code)
        c.write = (msg) => c.send(JSON.stringify({ room: props.room ?? room, ...msg }))
        await once(c, 'open')
        c.write({
          type: 'join',
          mode: 'tunnel',
          renewable: true,
          approval: true,
          intent: 'join',
          ...props,
        })
        return c
      }
      const a = await connect({ intent: 'create', seconds: 15, limit: 2 })
      const host = await a.read('members')
      assert.equal(host.limit, 2)
      const b = await connect()
      const request = await b.read('pending')
      assert.equal((await a.read('request')).id, request.id)
      a.write({ type: 'approve', to: request.id })
      await a.read('withdraw')
      assert.deepEqual((await b.read('members')).peers, [host.id])
      assert.equal(await (await connect()).closed, 4008)
      a.write({ type: 'settings', seconds: 0, limit: 3 })
      assert.equal((await a.read('settings')).expiresInMs, 0)
      assert.equal((await b.read('settings')).expiresInMs, 0)
      assert.equal(await (await connect()).closed, 4004)
      const renewal = { ticket: host.ticket, memberId: host.id }
      const next = await connect(renewal)
      const renewed = await next.read('renewed')
      assert.equal(renewed.id, host.id)
      assert.notEqual(renewed.ticket, host.ticket)
      assert.equal(await (await connect(renewal)).closed, 4004)
      a.close()
      next.write({ type: 'settings', seconds: 60, limit: 3 })
      await next.read('settings')
      assert.equal((await b.read('settings')).limit, 3)
      const c = await connect()
      const late = await c.read('pending')
      assert.equal((await next.read('request')).id, late.id)
      next.write({ type: 'approve', to: late.id })
      await next.read('withdraw')
      assert.deepEqual(new Set((await c.read('members')).peers), new Set([request.id, host.id]))
      next.write({ type: 'settings', seconds: 60, limit: 2 })
      assert.equal((await next.read('settings-error')).limit, 3)
      b.write({ type: 'settings', seconds: 0, limit: 8 })
      assert.equal(await b.closed, 1008)
      // An admitted peer stays online but must stop sharing the link while
      // the host is absent. Only resuming the actual host reopens it.
      next.close()
      await next.closed
      assert.equal((await c.read('invites')).open, false)
      assert.equal(await (await connect()).closed, 4004)
      const restored = await connect({ hostToken: renewed.hostToken })
      assert.ok((await restored.read('members')).hostToken)
      assert.equal((await c.read('invites')).open, true)

      for (const legacyHost of [true, false]) {
        const room = randomBytes(10).toString('hex')
        const legacy = { renewable: undefined }
        const current = { seconds: 900, limit: 2 }
        const owner = await connect({ room, intent: 'create', ...(legacyHost ? legacy : current) })
        const created = await owner.read('members')
        assert.equal(created.limit, legacyHost ? 8 : 2)
        assert.equal(created.expiresInMs, legacyHost ? 270000 : 900000)
        const guest = await connect({ room, ...(legacyHost ? {} : legacy) })
        const waiting = await guest.read('pending')
        assert.equal(waiting.peers, undefined)
        assert.ok(waiting.expiresInMs > 0 && waiting.expiresInMs <= 270000)
        assert.equal((legacyHost ? created : waiting).ticket, undefined)
        assert.ok((legacyHost ? waiting : created).ticket)
        assert.equal((await owner.read('request')).id, waiting.id)
        owner.write({ type: 'approve', to: waiting.id })
        await owner.read('withdraw')
        const joined = await guest.read('members')
        assert.deepEqual(joined.peers, [created.id])
        assert.equal(joined.id, waiting.id)
        assert.ok(joined.expiresInMs <= waiting.expiresInMs)
      }
    },
  )
