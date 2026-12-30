// One socket per member. A newcomer offers to each existing member, so
// simultaneous joins never produce two competing offers for the same link.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

export const admissionMs = 270000
const maxMembers = 8

// The clients also require relay-only ICE. This second check protects against
// accidental client regressions. TURN candidates may still include a related
// IP, and SDP can repeat addresses outside candidates. Keep only the fields
// needed for one data channel. Never infer a peer's identity from its SDP.
export function chatDescription(sdp) {
  const clean = []
  const foundations = new Map()
  let application = false,
    relay = false
  for (const line of sdp.split(/\r?\n/)) {
    if (!line) continue
    if (/[^ -~]/.test(line)) return
    if (line.startsWith('a=candidate:')) {
      const candidate =
        /^a=candidate:([\w+/\-]{1,64}) ([12]) (udp|tcp) (\d{1,10}) (\S+) (\d{1,5}) typ relay(?: .*)?$/i.exec(
          line,
        )
      if (!application || !candidate) return
      const [, foundation, component, protocol, priority, address, port] = candidate
      if (!isIP(address) || address.includes('%') || +port < 1 || +port > 65535) return
      const tcp = / tcptype (active|passive|so)(?: |$)/i.exec(line)
      if (protocol.toLowerCase() === 'tcp' && !tcp) return
      // A foundation only needs to identify related candidates within this SDP.
      if (!foundations.has(foundation)) foundations.set(foundation, foundations.size + 1)
      clean.push(
        'a=candidate:' +
          [
            foundations.get(foundation),
            component,
            protocol,
            priority,
            address,
            port,
            'typ relay',
          ].join(' ') +
          (tcp ? ' tcptype ' + tcp[1] : ''),
      )
      relay = true
    } else if (line.startsWith('m=')) {
      if (application || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(line))
        return
      application = true
      clean.push('m=application 9 UDP/DTLS/SCTP webrtc-datachannel')
    } else if (line.startsWith('o=')) {
      clean.push('o=- 0 0 IN IP4 0.0.0.0')
    } else if (line.startsWith('c=')) {
      clean.push('c=IN IP4 0.0.0.0')
    } else if (line.startsWith('s=')) {
      clean.push('s=-')
    } else if (
      /^(v=0|t=0 0|a=(end-of-candidates|sendrecv|extmap-allow-mixed|ice-options:trickle))$/.test(
        line,
      ) ||
      /^a=(group:BUNDLE |mid:)[\w-]+$/.test(line) ||
      /^a=ice-(pwd|ufrag):[a-zA-Z0-9+/=_-]+$/.test(line) ||
      /^a=fingerprint:sha-(256|384|512) [a-fA-F0-9:]+$/.test(line) ||
      /^a=setup:(active|passive|actpass)$/.test(line) ||
      /^a=(sctp-port|max-message-size):\d+$/.test(line)
    )
      clean.push(line)
  }
  if (relay) return clean.join('\r\n') + '\r\n'
}

const resumeMs = 30000
const digest = (token) => createHash('sha256').update(token).digest('hex')
const closing = (socket, ttl) => {
  // Only signaling expires. Established WebRTC links stay alive.
  const timer = setTimeout(() => socket.close(1000), ttl)
  socket.once('close', () => clearTimeout(timer))
}
function notify(socket, frame) {
  if (socket?.readyState !== 1) return
  if (socket.bufferedAmount > 262144) return socket.close(1008)
  socket.send(JSON.stringify(frame))
}
function members(socket, id, peers, expiresInMs, hostToken) {
  notify(socket, { type: 'members', approval: true, id, peers, expiresInMs, hostToken })
}

export function attachTunnel(groups, socket, msg) {
  const key = msg.mode + ':' + msg.room
  const now = Date.now()
  let room = groups.get(key)
  if (room && room.until <= now) {
    groups.delete(key)
    room = undefined
  }
  if (msg.intent === 'join' && !room) return socket.close(4004)
  if (msg.intent === 'create' && room) return socket.close(4009)
  room ??= { peers: new Map(), waiting: new Map(), until: now + admissionMs }
  const { peers, waiting, until } = room
  const host = msg.intent === 'create' || !!msg.hostToken
  // The guests' own signaling sockets remain open for host recovery. Let only
  // admitted peers know when sharing a link would lead to a dead invitation.
  const invitations = (open) => {
    for (const peer of peers.values()) notify(peer, { type: 'invites', open })
  }
  const dismiss = () => {
    for (const guest of waiting.values()) guest.close(Date.now() >= until ? 1000 : 4004)
    waiting.clear()
  }
  // The creator alone may reclaim the host slot on reload. The previous
  // connection can still be closing when the replacement socket arrives.
  if (msg.hostToken) {
    if (
      digest(msg.hostToken) !== room.token ||
      (!room.host && now >= room.resumeUntil) ||
      peers.size <= (room.host ? 1 : 0)
    )
      return socket.close(4004)
    const previous = peers.get(room.host)
    peers.delete(room.host)
    room.host = undefined
    dismiss()
    previous?.close(4004)
  }
  if (!host && peers.get(room.host)?.readyState !== 1) return socket.close(4004)
  if (peers.size + waiting.size >= maxMembers) return socket.close(4008)
  const ids = [...peers.keys(), ...waiting.keys()]
  let id = randomUUID()
  while (ids.some((other) => other.slice(0, 6) === id.slice(0, 6))) id = randomUUID()
  groups.set(key, room)
  closing(socket, until - now)
  socket.once('close', () => {
    if (waiting.delete(id)) notify(peers.get(room.host), { type: 'withdraw', id })
    peers.delete(id)
    if (room.host === id) {
      room.host = undefined
      room.resumeUntil = Date.now() + resumeMs
      dismiss()
      invitations(false)
    }
    if (!peers.size && groups.get(key) === room) groups.delete(key)
  })
  if (host) {
    const token = randomBytes(32).toString('hex')
    room.token = digest(token)
    room.host = id
    if (msg.hostToken) invitations(true)
    members(socket, id, [...peers.keys()], until - now, token)
    peers.set(id, socket)
  } else {
    waiting.set(id, socket)
    notify(socket, { type: 'pending', id, expiresInMs: until - now })
    notify(peers.get(room.host), { type: 'request', id })
  }
  return (to, payload) => {
    if (Date.now() >= until) return socket.close(1000)
    if (peers.get(id) !== socket) return socket.close(1008)
    if (payload.type === 'approve' || payload.type === 'deny') {
      if (id !== room.host) return socket.close(1008)
      const guest = waiting.get(to)
      if (!guest) return
      waiting.delete(to)
      notify(socket, { type: 'withdraw', id: to })
      if (payload.type === 'deny') return guest.close(4010)
      if (guest.readyState !== 1) return
      members(guest, to, [...peers.keys()], until - Date.now())
      peers.set(to, guest)
    } else if (to !== id) notify(peers.get(to), { ...payload, from: id })
  }
}

// A single expiring hash per room contains socket roles and the digest of
// the host recovery token. Approval and peers-at-admission are one atomic
// operation across workers. Never put SDP or the raw token in Redis.
const update = `
local key, id, op, target = KEYS[1], ARGV[1], ARGV[2], ARGV[3]
local function publish(dest, frame)
  redis.call('PUBLISH','jend:mesh-socket:'..dest,frame)
end
local function notice(dest, kind, guest)
  publish(dest,cjson.encode({type=kind, id=guest}))
end
local ttl = redis.call('PTTL',key)
if op=='create' then
  if ttl~=-2 then return 4009 end
  redis.call('HSET',key,id,'host','token',ARGV[4])
  redis.call('PEXPIRE',key,ARGV[5])
  return {tonumber(ARGV[5]),{}}
end
if ttl<=0 then return 4004 end
local role = redis.call('HGET',key,id)
if op=='relay' then
  if role~='host' and role~='member' then return 1008 end
  local other = redis.call('HGET',key,target)
  if other=='host' or other=='member' then publish(target,ARGV[4]) end
  return 0
end
local entries = redis.call('HGETALL',key)
local peers, waiting, host = {}, {}, nil
for i=1,#entries,2 do
  local uid, status = entries[i],entries[i+1]
  if status=='host' then host=uid end
  if status=='host' or status=='member' then table.insert(peers,uid) end
  if status=='pending' then table.insert(waiting,uid) end
  if (op=='join' or op=='resume') and string.sub(uid,1,6)==string.sub(id,1,6) then return 4009 end
end
local function dismiss()
  for _,uid in ipairs(waiting) do
    redis.call('HDEL',key,uid)
    publish(uid,'ended')
  end
end
local function invitations(open)
  local frame = cjson.encode({type='invites',open=open})
  for _,uid in ipairs(peers) do
    if uid~=id then publish(uid,frame) end
  end
end
if op=='leave' then
  if not role then return 0 end
  redis.call('HDEL',key,id)
  if role=='pending' then
    if host then notice(host,'withdraw',id) end
  elseif #peers==1 then
    dismiss()
    redis.call('DEL',key)
  elseif role=='host' then
    dismiss()
    invitations(false)
    -- Compare remaining TTL instead of relying on synchronized worker clocks.
    redis.call('HSET',key,'resumeUntil',ttl-tonumber(ARGV[3]))
  end
  return 0
end
if op=='resume' then
  if redis.call('HGET',key,'token')~=target then return 4004 end
  if not host and ttl<=tonumber(redis.call('HGET',key,'resumeUntil') or ttl) then return 4004 end
  if host then
    if #peers==1 then return 4004 end
    for i,uid in ipairs(peers) do if uid==host then table.remove(peers,i) break end end
    redis.call('HDEL',key,host)
    publish(host,'ended')
  end
  dismiss()
  redis.call('HSET',key,id,'host','token',ARGV[4])
  redis.call('HDEL',key,'resumeUntil')
  invitations(true)
  return {ttl,peers}
end
if op=='join' then
  if not host then return 4004 end
  if #peers+#waiting>=tonumber(ARGV[3]) then return 4008 end
  redis.call('HSET',key,id,'pending')
  notice(host,'request',id)
  return {ttl,{}}
end
if host~=id then return 1008 end
if redis.call('HGET',key,target)~='pending' then return 0 end
notice(host,'withdraw',target)
if op=='approve' then
  redis.call('HSET',key,target,'member')
  publish(target,cjson.encode({type='members',approval=true,id=target,peers=peers,expiresInMs=ttl}))
elseif op=='deny' then
  redis.call('HDEL',key,target)
  publish(target,'denied')
end
return 0`

export async function sharedTunnel(socket, msg, key, redis, sub, clients) {
  const id = randomUUID()
  const channel = 'jend:mesh-socket:' + id
  // A quick decision can arrive on Pub/Sub before the join EVAL returns.
  // The guest must see their pending ID first, before any membership frames.
  let initial = true
  const pending = []
  function forward(data) {
    if (socket.readyState !== 1) return
    if (data === 'denied') return socket.close(4010)
    if (data === 'ended') return socket.close(4004)
    if (socket.bufferedAmount > 262144) return socket.close(1008)
    socket.send(data)
  }
  clients.set(channel, {
    get readyState() {
      return socket.readyState
    },
    get bufferedAmount() {
      return socket.bufferedAmount
    },
    send(data) {
      if (!initial) forward(data)
      else if (pending.length < maxMembers * 2) pending.push(data)
      else socket.close(1008)
    },
    close: (code) => socket.close(code),
  })
  const operation = (op, ...args) => redis.eval(update, 1, key, id, op, ...args)
  socket.once('close', () => {
    clients.delete(channel)
    sub.unsubscribe(channel).catch(() => {})
    operation('leave', resumeMs).catch(() => {})
  })
  await sub.subscribe(channel)
  if (socket.readyState !== 1) return
  const action = msg.hostToken ? 'resume' : msg.intent
  const token = action === 'join' ? undefined : randomBytes(32).toString('hex')
  const result = await operation(
    action,
    msg.hostToken ? digest(msg.hostToken) : maxMembers,
    token ? digest(token) : '',
    admissionMs,
  )
  if (typeof result === 'number') return socket.close(result)
  if (socket.readyState !== 1) return
  const [ttl, peers] = result
  closing(socket, ttl)
  if (token) members(socket, id, peers, ttl, token)
  else notify(socket, { type: 'pending', id, expiresInMs: ttl })
  initial = false
  for (const frame of pending) forward(frame)
  pending.length = 0
  return async (to, payload) => {
    const status =
      payload.type === 'approve' || payload.type === 'deny'
        ? await operation(payload.type, to)
        : to !== id && (await operation('relay', to, JSON.stringify({ ...payload, from: id })))
    if (status) socket.close(status)
  }
}
