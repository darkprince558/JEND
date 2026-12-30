// Renewable tunnel signaling. The invitation clock is independent of socket
// lifetime. A rotating, per-member ticket transfers only that member's slot.
// Already established data channels never need to reconnect for a new invite.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { admissionMs } from './tunnel.js'
const digest = (s) => createHash('sha256').update(s).digest('hex')
const token = () => randomBytes(32).toString('hex')
const valid = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const lease = 275000
const renewAfterMs = 210000
const bounded = (n, min, max) => Number.isInteger(n) && n >= min && n <= max
function settings(msg) {
  return bounded(msg.limit, 2, 8) && (msg.seconds === 0 || bounded(msg.seconds, 15, 900))
}
// No tokens or SDP in stored state. Serialize state changes and notifications
// together across workers. Conflicting joins must see the new membership.
const commit = `
local prev=redis.call('GET', KEYS[1]) or ''
if prev~=ARGV[1] then return 0 end
if ARGV[2]=='' then redis.call('DEL',KEYS[1])
else redis.call('SET',KEYS[1],ARGV[2],'PX',ARGV[3]) end
for i=4,#ARGV,2 do redis.call('PUBLISH',ARGV[i],ARGV[i+1]) end
return 1`
const localClients = new Map()
function deliver(socket, text) {
  if (socket?.readyState !== 1) return
  if (text === 'denied') return socket.close(4010)
  if (text === 'expired') return socket.close(1000)
  if (socket.bufferedAmount > 262144) return socket.close(1008)
  socket.send(text)
}

export async function liveTunnel(socket, msg, local, shared) {
  // Released clients use the same approval and relay protocol but cannot
  // rotate tickets. Keep them in the same room, with the original time limit.
  const legacy = msg.renewable !== true
  if (legacy) msg = { ...msg, seconds: admissionMs / 1000, limit: 8 }
  const key = 'jend:live:' + digest(msg.room)
  const route = 'jend:live-socket:' + randomUUID()
  const { redis, sub, clients = localClients } = shared ?? {}
  const resuming = msg.memberId !== undefined || msg.ticket !== undefined
  if (
    resuming &&
    (legacy ||
      !valid(msg.ticket) ||
      typeof msg.memberId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(msg.memberId) ||
      msg.intent !== 'join' ||
      msg.hostToken)
  )
    return socket.close(4004)
  const id = resuming ? msg.memberId : randomUUID()
  const ticket = token()
  let connected = false,
    initial = true
  const queue = []
  const emit = (text) => {
    if (pending && text.startsWith('{') && JSON.parse(text).type === 'members') {
      clearTimeout(pending)
      pending = undefined
    }
    if (!initial) deliver(socket, text)
    else if (queue.length < 24) queue.push(text)
    else socket.close(1008)
  }
  clients.set(route, {
    get readyState() {
      return socket.readyState
    },
    get bufferedAmount() {
      return socket.bufferedAmount
    },
    send: emit,
    close: (c) => socket.close(c),
  })
  let expiry, pending, lifetime
  function timer() {
    clearTimeout(expiry)
    expiry = setTimeout(() => socket.close(1000), lifetime)
    expiry.unref?.()
  }
  socket.once('close', () => {
    clearTimeout(expiry)
    clearTimeout(pending)
    clients.delete(route)
    sub?.unsubscribe(route).catch(() => {})
    if (connected) void change('leave').catch(() => {})
  })
  if (sub) await sub.subscribe(route)
  if (socket.readyState !== 1) return
  async function change(op, to, payload) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const before = (redis ? await redis.get(key) : local.get(key)) || ''
      const now = Date.now()
      let state = before ? JSON.parse(before) : null
      const events = []
      const notify = (slot, frame) => {
        if (slot) events.push(slot.route, typeof frame === 'string' ? frame : JSON.stringify(frame))
      }
      async function persist() {
        const after = Object.keys(state.slots).length ? JSON.stringify(state) : ''
        if (redis) return redis.eval(commit, 1, key, before, after, lease + 5000, ...events)
        if (after) local.set(key, after)
        else local.delete(key)
        for (let i = 0; i < events.length; i += 2) clients.get(events[i])?.send(events[i + 1])
        return true
      }
      const invitations = (open) => {
        for (const [uid, slot] of Object.entries(state.slots))
          if (!slot.waiting && uid !== state.host) notify(slot, { type: 'invites', open })
      }
      const joining = op === 'enter'
      if (state) {
        const expiredHost = state.slots[state.host]?.expires <= now
        for (const [uid, m] of Object.entries(state.slots)) {
          if (m.expires <= now || (m.waiting && (expiredHost || now >= state.until))) {
            if (m.waiting) notify(state.slots[state.host], { type: 'withdraw', id: uid })
            notify(m, 'expired')
            delete state.slots[uid]
          }
        }
        // Commit expiry before handling a request which might itself be denied.
        if (events.length) {
          if (expiredHost) invitations(false)
          await persist()
          continue
        }
      }
      const fresh = joining && msg.intent === 'create'
      if (fresh) {
        if (state) return 4009
        if (!settings(msg)) return 1008
        state = { host: id, limit: msg.limit, until: now + msg.seconds * 1000, slots: {} }
      }
      if (!state) return 4004
      const slots = state.slots
      const members = () => Object.keys(slots).filter((uid) => !slots[uid].waiting)
      const info = () => ({ expiresInMs: Math.max(0, state.until - now), limit: state.limit })
      const dismiss = () => {
        for (const [uid, m] of Object.entries(slots))
          if (m.waiting) {
            notify(m, 'expired')
            notify(slots[state.host], { type: 'withdraw', id: uid })
            delete slots[uid]
          }
      }
      const host = () => slots[state.host]
      const me = slots[id]
      let reply
      if (joining) {
        lifetime = legacy ? Math.min(admissionMs, Math.max(0, state.until - now)) : lease
        const slot = { route, expires: now + lifetime }
        if (!legacy) slot.proof = digest(ticket)
        if (resuming) {
          if (!me || me.waiting || me.proof !== digest(msg.ticket)) return 4004
          // The client closes its previous socket after this assignment arrives.
        } else if (msg.hostToken) {
          if (
            !valid(msg.hostToken) ||
            state.recovery !== digest(msg.hostToken) ||
            (!host() && !(now < state.resumeUntil)) ||
            !members().some((uid) => uid !== state.host)
          )
            return 4004
          dismiss()
          notify(host(), 'expired')
          delete slots[state.host]
          state.host = id
        } else if (!fresh) {
          if (!host() || now >= state.until) return 4004
          if (Object.keys(slots).length >= state.limit) return 4008
          slot.waiting = true
          notify(host(), { type: 'request', id })
        }
        if (!resuming && Object.keys(slots).some((uid) => uid.slice(0, 6) === id.slice(0, 6)))
          return 4009
        const peers = members().filter((uid) => uid !== id)
        slots[id] = slot
        reply = {
          type: slot.waiting ? 'pending' : resuming ? 'renewed' : 'members',
          id,
          approval: true,
          ...info(),
          ...(legacy ? { expiresInMs: lifetime } : { ticket, renewAfterMs }),
        }
        if (!slot.waiting) reply.peers = peers
        if (state.host === id) {
          const secret = token()
          state.recovery = digest(secret)
          reply.hostToken = secret
          if (msg.hostToken) invitations(true)
          reply.requests = Object.keys(slots).filter((uid) => slots[uid].waiting)
        }
      } else {
        if (!me || me.route !== route) return 4004
        if (op === 'leave') {
          if (me.waiting) notify(host(), { type: 'withdraw', id })
          delete slots[id]
          if (id === state.host) {
            dismiss()
            state.resumeUntil = now + 30000
            invitations(false)
          }
        } else if (me.waiting) return 1008
        else if (op === 'settings') {
          if (
            id !== state.host ||
            (!settings(payload) && !(payload.seconds === -1 && bounded(payload.limit, 2, 8)))
          )
            return 1008
          if (payload.limit < members().length) notify(me, { type: 'settings-error', ...info() })
          else {
            state.limit = payload.limit
            if (payload.seconds !== -1) state.until = now + payload.seconds * 1000
            if (!payload.seconds || Object.keys(slots).length > state.limit) dismiss()
            for (const uid of members()) notify(slots[uid], { type: 'settings', ...info() })
          }
        } else if (op === 'approve' || op === 'deny') {
          if (id !== state.host) return 1008
          const guest = slots[to]
          if (guest?.waiting) {
            notify(me, { type: 'withdraw', id: to })
            if (op === 'deny' || now >= state.until) {
              notify(guest, 'denied')
              delete slots[to]
            } else {
              notify(guest, {
                type: 'members',
                approval: true,
                id: to,
                peers: members(),
                ...info(),
                ...(guest.proof ? { renewAfterMs } : { expiresInMs: guest.expires - now }),
              })
              guest.waiting = false
            }
          }
        } else if (to !== id && slots[to] && !slots[to].waiting)
          notify(slots[to], { ...payload, from: id })
      }
      if (!(await persist())) continue
      return reply
    }
    return 1011
  }
  const reply = await change('enter')
  if (typeof reply === 'number') return socket.close(reply)
  connected = true
  if (socket.readyState !== 1) {
    await change('leave')
    return
  }
  timer()
  if (reply.type === 'pending') {
    pending = setTimeout(() => socket.close(1000), Math.min(60000, reply.expiresInMs))
    pending.unref?.()
  }
  deliver(socket, JSON.stringify(reply))
  initial = false
  for (const text of queue) emit(text)
  queue.length = 0
  return async (to, payload) => {
    const result = await change(payload.type, to, payload)
    if (typeof result === 'number') socket.close(result)
  }
}
