// One socket per member. A newcomer offers to each existing member, so
// simultaneous joins never produce two competing offers for the same link.
import { randomUUID } from 'node:crypto'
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

function admitted(socket, id, peers, expiresInMs) {
  socket.send(JSON.stringify({ type: 'members', id, peers, expiresInMs }))
  // Only the signaling socket expires. Established WebRTC links stay alive.
  const timer = setTimeout(() => socket.close(1000), expiresInMs)
  socket.once('close', () => clearTimeout(timer))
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
  room ??= { peers: new Map(), until: now + admissionMs }
  const { peers, until } = room
  if (peers.size >= maxMembers) return socket.close(4008)
  // Guest aliases use the first six characters of this connection's ID.
  const members = [...peers.keys()]
  let id = randomUUID()
  while (members.some((other) => other.slice(0, 6) === id.slice(0, 6))) id = randomUUID()
  admitted(socket, id, members, until - now)
  peers.set(id, socket)
  groups.set(key, room)
  socket.once('close', () => {
    peers.delete(id)
    if (!peers.size && groups.get(key) === room) groups.delete(key)
  })
  return (to, payload) => {
    if (Date.now() >= until) return socket.close(1000)
    const other = peers.get(to)
    if (other && other !== socket && other.readyState === 1 && other.bufferedAmount < 262144)
      other.send(JSON.stringify({ ...payload, from: id }))
  }
}

// Redis serializes admissions. Membership and expiry are the only data in
// the keyspace. Newcomers never extend the room's original lifetime.
const enter = `
local ids=redis.call('SMEMBERS',KEYS[1])
if #ids == 0 and ARGV[2]=='join' then return 4004 end
if #ids > 0 and ARGV[2]=='create' then return 4009 end
if #ids >= tonumber(ARGV[3]) then return 4008 end
for _,existing in ipairs(ids) do
  if string.sub(existing,1,6) == string.sub(ARGV[1],1,6) then return 4009 end
end
redis.call('SADD',KEYS[1],ARGV[1])
if #ids == 0 then redis.call('PEXPIRE',KEYS[1],ARGV[4]) end
return {redis.call('PTTL',KEYS[1]),ids}`
const relay = `
if redis.call('SISMEMBER',KEYS[1],ARGV[1])==1 and redis.call('SISMEMBER',KEYS[1],ARGV[2])==1 then
  redis.call('PUBLISH','jend:mesh-socket:'..ARGV[2],ARGV[3])
end
return 0`

export async function sharedTunnel(socket, msg, key, redis, sub, clients) {
  const id = randomUUID()
  const channel = 'jend:mesh-socket:' + id
  // A fast joiner can publish an offer before this worker receives its
  // own EVAL result. Hold those frames until "members" has been sent.
  const pending = []
  clients.set(channel, {
    get readyState() {
      return socket.readyState
    },
    get bufferedAmount() {
      return socket.bufferedAmount
    },
    send(data) {
      if (pending.length < maxMembers) pending.push(data)
      else socket.close(1008)
    },
    close: (code) => socket.close(code),
  })
  socket.once('close', () => {
    clients.delete(channel)
    sub.unsubscribe(channel).catch(() => {})
    redis.srem(key, id).catch(() => {})
  })
  await sub.subscribe(channel)
  if (socket.readyState !== 1) return
  const result = await redis.eval(enter, 1, key, id, msg.intent, maxMembers, admissionMs)
  if (typeof result === 'number') return socket.close(result)
  if (socket.readyState !== 1) return
  const [ttl, peers] = result
  admitted(socket, id, peers, ttl)
  clients.set(channel, socket)
  for (const frame of pending) socket.send(frame)
  return (to, payload) => {
    if (to !== id)
      return redis.eval(relay, 1, key, id, to, JSON.stringify({ ...payload, from: id }))
  }
}
