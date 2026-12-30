// The store holds temporary membership, expiry and a digest of the host resume token.
// SDP and candidates use transient Pub/Sub and never enter the keyspace.
import { randomUUID, createHash } from 'node:crypto'
import { liveTunnel } from './liveTunnel.js'
import { sharedTunnel } from './tunnel.js'
import { Redis } from 'ioredis'

const join = `
local key, id, mode, intent = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
local host = redis.call('HGET', key, 'host')
if ARGV[5]=='alternate' and redis.call('HGET',key,'flex')~='1' then return 4004 end
if not host then
  if intent == 'join' then return 4004 end
  redis.call('HSET', key, 'host', id, 'mode', mode, 'direct', ARGV[4], 'flex', ARGV[5])
  redis.call('EXPIRE', key, 270)
  return 0
end
if intent == 'create' then return 4009 end
local current = redis.call('HGET', key, 'mode')
if current ~= '' and mode ~= '' and current ~= mode then return 4005 end
if redis.call('HEXISTS', key, 'guest') == 1 then return 1008 end
redis.call('HSET', key, 'guest', id)
-- Upstash can deliver a publish from Lua while returning zero subscribers.
-- Use the atomic membership check above, never the publish count.
local notice = '{"type":"peer-joined"}'
if redis.call('HGET', key, 'direct') == '1' then
  notice = '{"type":"peer-joined","directOnly":true}'
end
redis.call('PUBLISH', id, notice)
redis.call('PUBLISH', host, notice)
return 0`
const forward = `
local host = redis.call('HGET', KEYS[1], 'host')
local guest = redis.call('HGET', KEYS[1], 'guest')
local other
if host == ARGV[1] then other = guest
elseif guest == ARGV[1] then other = host
else return 0 end
if ARGV[2] == 'close' then redis.call('DEL', KEYS[1]) end
if other then
  redis.call('PUBLISH', other, ARGV[2])
  return 1
end
return 0`

export function sharedRooms(url) {
  const opts = {
    enableReadyCheck: false,
    connectTimeout: 4000,
    commandTimeout: 4500,
    maxRetriesPerRequest: 1,
    autoResendUnfulfilledCommands: false,
  }
  const redis = new Redis(url, opts)
  const sub = redis.duplicate({ enableReadyCheck: false })
  const clients = new Map()
  for (const client of [redis, sub]) {
    client.on('error', () => {})
    client.on('close', () => {
      for (const socket of clients.values()) socket.close(1011)
    })
  }
  sub.on('message', (id, data) => {
    const socket = clients.get(id)
    if (socket?.readyState !== 1) return
    if (data === 'close') socket.close(1000)
    else if (socket.bufferedAmount > 262144) socket.close(1008)
    else socket.send(data)
  })
  return {
    close() {
      sub.disconnect()
      redis.disconnect()
    },
    async connect(socket, msg) {
      const digest = createHash('sha256').update(msg.room).digest('hex')
      if (msg.mode === 'tunnel' && msg.renewable === true)
        return liveTunnel(socket, msg, undefined, { redis, sub, clients })
      if (msg.mode === 'tunnel' || msg.mode === 'group-chat')
        return sharedTunnel(
          socket,
          msg,
          'jend:approved:' + msg.mode + ':' + digest,
          redis,
          sub,
          clients,
        )
      const id = 'jend:socket:' + randomUUID()
      let key = 'jend:pair:' + digest
      clients.set(id, socket)
      const leave = () => {
        clients.delete(id)
        sub.unsubscribe(id).catch(() => {})
        redis.eval(forward, 1, key, id, 'close').catch(() => {})
      }
      socket.once('close', leave)
      await sub.subscribe(id)
      if (socket.readyState !== 1) return
      const mode = ['transfer', 'chat', 'phone'].includes(msg.mode) ? msg.mode : ''
      const intent = ['create', 'join'].includes(msg.intent) ? msg.intent : ''
      const direct = mode === 'transfer' && intent === 'create' && msg.directOnly === true
      const flex =
        mode === 'transfer' &&
        intent === 'create' &&
        msg.flexibleCase === true &&
        /^[A-Z0-9]{6}$/.test(msg.room)
      let status = await redis.eval(
        join,
        1,
        key,
        id,
        mode,
        intent,
        direct ? '1' : '0',
        flex ? '1' : '0',
      )
      if (
        status === 4004 &&
        mode === 'transfer' &&
        intent === 'join' &&
        msg.room.length === 6 &&
        msg.room !== msg.room.toUpperCase() &&
        socket.readyState === 1
      ) {
        key = 'jend:pair:' + createHash('sha256').update(msg.room.toUpperCase()).digest('hex')
        status = await redis.eval(join, 1, key, id, mode, intent, '0', 'alternate')
      }
      if (status) return socket.close(status, status === 4004 ? 'inactive' : '')
      return async (data) => {
        if (!(await redis.eval(forward, 1, key, id, data))) socket.close(1008)
      }
    },
  }
}
