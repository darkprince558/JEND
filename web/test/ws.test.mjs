import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import server from '../api/ws.js'

test('signal only a joined pair, reject third client, close the room on disconnect', async (t) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const all = []
  t.after(() => {
    for (const ws of all) ws.terminate()
    server.close()
  })
  const connect = async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/ws')
    all.push(ws)
    await once(ws, 'open')
    return ws
  }
  const join = (client) => client.send(JSON.stringify({ type: 'join', room: 'ABC123' }))
  const a = await connect(),
    b = await connect(),
    c = await connect()
  const both = Promise.all([once(a, 'message'), once(b, 'message')])
  join(a)
  join(b)
  for (const [data] of await both) assert.equal(JSON.parse(data).type, 'peer-joined')
  const rejected = once(c, 'close')
  join(c)
  assert.equal((await rejected)[0], 1008)
  const passed = once(b, 'message')
  a.send(JSON.stringify({ type: 'offer', payload: { sdp: 'test' }, room: 'ABC123' }))
  assert.equal(JSON.parse((await passed)[0]).payload.sdp, 'test')
  const left = once(b, 'close')
  a.close()
  await left
})
