// Short-lived signaling only. No file data, message history, room listings
// or persisted SDP. Clients can keep using their established data channel.
import { createServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'

import { attachTunnel, chatDescription } from '../server/tunnel.js'
import { liveTunnel } from '../server/liveTunnel.js'
import { sharedRooms } from '../server/sharedRooms.js'
const rooms = new Map()
const groups = new Map()
let shared
const server = createServer((_req, res) => {
  res.writeHead(426, { 'Cache-Control': 'no-store', Upgrade: 'websocket' })
  res.end('JEND signaling requires a WebSocket.')
})
const ws = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false })
server.on('upgrade', (req, socket, head) => {
  const { origin, host } = req.headers
  const local = /^(127\.0\.0\.1|localhost):\d+$/.test(host)
  if (
    req.url?.split('?')[0] !== '/api/ws' ||
    ws.clients.size >= 256 ||
    (origin &&
      origin !== 'https://' + host &&
      !(local && /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(origin)))
  ) {
    socket.destroy()
    return
  }
  ws.handleUpgrade(req, socket, head, (s) => ws.emit('connection', s, req))
})
server.on('close', () => {
  shared?.close()
  shared = undefined
})
ws.on('connection', (socket) => {
  let sendShared,
    tunnel,
    managed = false,
    transferHost = false
  let pending = Promise.resolve()
  let room,
    peers,
    frames = 0
  const timeout = setTimeout(() => socket.terminate(), 10000)
  let expiry
  socket.on('error', () => socket.terminate())
  socket.on('close', () => {
    clearTimeout(timeout)
    clearTimeout(expiry)
    if (!peers) return
    peers.delete(socket)
    if (rooms.get(peers.key) === peers) rooms.delete(peers.key)
    // Do not replace a disconnected participant in a negotiated pair.
    for (const other of peers) other.close(1000)
  })
  socket.on('message', (raw, binary) => {
    if (binary || ++frames > 160) return socket.close(1008)
    pending = pending
      .then(async () => {
        if (socket.readyState !== WebSocket.OPEN) return
        let msg
        try {
          msg = JSON.parse(raw.toString())
        } catch {
          return socket.close(1008)
        }
        if (!msg || typeof msg !== 'object') return socket.close(1008)
        if (tunnel) {
          if (managed && msg.type === 'settings' && msg.room === room)
            return tunnel(null, { type: 'settings', limit: msg.limit, seconds: msg.seconds })
          if (msg.room !== room || typeof msg.to !== 'string' || !/^[0-9a-f-]{36}$/.test(msg.to))
            return socket.close(1008)
          if (msg.type === 'approve' || msg.type === 'deny')
            return tunnel(msg.to, { type: msg.type })
          if (
            !['offer', 'answer'].includes(msg.type) ||
            typeof msg.sdp !== 'string' ||
            !msg.sdp.startsWith('v=0')
          )
            return socket.close(1008)
          const sdp = chatDescription(msg.sdp)
          if (!sdp) return socket.close(1008)
          return tunnel(msg.to, { type: msg.type, sdp })
        }
        if (!peers && !sendShared) {
          if (msg.mode === 'tunnel' || msg.mode === 'group-chat') {
            if (
              msg.type !== 'join' ||
              !['create', 'join'].includes(msg.intent) ||
              typeof msg.room !== 'string' ||
              !/^[0-9a-f]{20}$/.test(msg.room)
            )
              return socket.close(1008)
            // Both mesh clients must understand host approval and relay-only ICE.
            if (msg.approval !== true) return socket.close(4012)
            if (
              msg.hostToken !== undefined &&
              (msg.intent !== 'join' ||
                typeof msg.hostToken !== 'string' ||
                !/^[0-9a-f]{64}$/.test(msg.hostToken))
            )
              return socket.close(4004)
            room = msg.room
            managed = msg.mode === 'tunnel' && msg.renewable === true
            if (process.env.JEND_REDIS_URL) {
              if (process.env.VERCEL && !process.env.JEND_REDIS_URL.startsWith('rediss://'))
                return socket.close(1011)
              shared ??= sharedRooms(process.env.JEND_REDIS_URL)
              tunnel = await shared.connect(socket, msg)
            } else
              tunnel =
                msg.mode === 'tunnel'
                  ? await liveTunnel(socket, msg, groups)
                  : attachTunnel(groups, socket, msg)
            clearTimeout(timeout)
            return
          }
          const newTransfer =
            msg.mode === 'transfer' &&
            typeof msg.room === 'string' &&
            /^(?:[a-zA-Z0-9]{8}|[a-zA-Z0-9]{24})$/.test(msg.room)
          if (
            msg.type !== 'join' ||
            typeof msg.room !== 'string' ||
            (msg.mode === 'phone'
              ? !/^[0-9a-f]{32}$/.test(msg.room)
              : !newTransfer &&
                !/^([a-zA-Z0-9]{6}|[a-z]{1,24}-[a-z]{1,24}-[a-z]{1,24})$/.test(msg.room))
          )
            return socket.close(1008)
          transferHost = msg.mode === 'transfer' && msg.intent === 'create'
          if (newTransfer && msg.room.length === 8) msg.room = msg.room.toUpperCase()
          if (process.env.JEND_REDIS_URL) {
            if (process.env.VERCEL && !process.env.JEND_REDIS_URL.startsWith('rediss://'))
              return socket.close(1011)
            shared ??= sharedRooms(process.env.JEND_REDIS_URL)
            room = msg.room
            sendShared = await shared.connect(socket, msg)
            clearTimeout(timeout)
            if (socket.readyState === WebSocket.OPEN) {
              expiry = setTimeout(() => socket.close(1000), 270000)
              if (msg.ready === true && msg.intent === 'create')
                socket.send('{"type":"room-ready"}')
            }
            return
          }
          // New web clients distinguish creating a room from accepting an
          // invitation. A spent code must never silently open a fresh room.
          // Exact matches keep legacy CLI and phone codes intact. Only an
          // uppercase browser sender can opt its six-character code in.
          let group = rooms.get(msg.room)
          if (!group && msg.mode === 'transfer' && msg.intent === 'join' && msg.room.length === 6) {
            const other = rooms.get(msg.room.toUpperCase())
            if (other?.flexibleCase) group = other
          }
          group ??= new Set()
          if (msg.intent === 'join' && !group.size) return socket.close(4004)
          if (msg.intent === 'create' && group.size) return socket.close(4009)
          if (msg.mode === 'transfer' || msg.mode === 'chat' || msg.mode === 'phone') {
            if (group.mode && group.mode !== msg.mode) return socket.close(4005)
            group.mode = msg.mode
          }
          if (msg.intent === 'create' && msg.mode === 'transfer' && msg.directOnly === true)
            group.directOnly = true
          if (group.size >= 2) return socket.close(1008)
          room = msg.room
          peers = group
          peers.add(socket)
          if (peers.size === 1) {
            peers.key = room
            peers.flexibleCase =
              msg.mode === 'transfer' &&
              msg.intent === 'create' &&
              msg.flexibleCase === true &&
              /^[A-Z0-9]{6}$/.test(room)
            rooms.set(room, peers)
          }
          clearTimeout(timeout)
          expiry = setTimeout(() => socket.close(1000), 270000)
          if (msg.ready === true && msg.intent === 'create') socket.send('{"type":"room-ready"}')
          if (peers.size === 2)
            for (const peer of peers)
              peer.send(JSON.stringify({ type: 'peer-joined', directOnly: group.directOnly }))
          return
        }
        if (room.length === 8 && typeof msg.room === 'string' && /^[a-zA-Z0-9]{8}$/.test(msg.room))
          msg.room = msg.room.toUpperCase()
        const approval =
          transferHost &&
          ['approval-pending', 'approval-declined'].includes(msg.type) &&
          typeof msg.payload?.label === 'string' &&
          /^[A-F0-9]{6}$/.test(msg.payload.label)
        if (
          msg.room !== room ||
          (!approval && !['candidate', 'offer', 'answer'].includes(msg.type)) ||
          !msg.payload ||
          typeof msg.payload !== 'object'
        )
          return socket.close(1008)
        if (sendShared) return sendShared(JSON.stringify({ type: msg.type, payload: msg.payload }))
        for (const peer of peers)
          if (peer !== socket && peer.readyState === WebSocket.OPEN) {
            if (peer.bufferedAmount > 262144) return socket.close(1008)
            peer.send(JSON.stringify({ type: msg.type, payload: msg.payload }))
          }
      })
      .catch(() => socket.close(1011))
  })
})
export default server
