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

test('web invitations reject inactive, wrong-purpose and duplicate rooms without taking the host slot', async (t) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const clients = []
  t.after(() => {
    for (const c of clients) c.terminate()
    server.close()
  })
  async function join(mode, intent, room = 'ABC123') {
    const c = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/ws')
    clients.push(c)
    await once(c, 'open')
    c.send(JSON.stringify({ type: 'join', mode, intent, room }))
    return c
  }
  const absent = await join('transfer', 'join')
  assert.equal((await once(absent, 'close'))[0], 4004)
  const invalid = await join('phone', 'create')
  assert.equal((await once(invalid, 'close'))[0], 1008)
  const host = await join('transfer', 'create')
  const wrong = await join('chat', 'join')
  assert.equal((await once(wrong, 'close'))[0], 4005)
  const duplicate = await join('transfer', 'create')
  assert.equal((await once(duplicate, 'close'))[0], 4009)
  const paired = once(host, 'message')
  await join('transfer', 'join')
  assert.equal(JSON.parse((await paired)[0]).type, 'peer-joined')
})
