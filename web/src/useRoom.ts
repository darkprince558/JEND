import { useEffect, useRef, useState } from 'react'
import { gatherRelay, roomEndpoints } from './lib/relayCheck'
import { Pipe, type Entry } from './lib/pipe'
import { iceConfiguration, applyIceConfiguration } from './lib/webrtc'

export type Invite = {
  limit?: number
  seconds?: number
  code: string
  create: boolean
  resume?: string[]
  hostToken?: string
}
type Member = { id: string; name: string; route: string }
type Link = { pc: RTCPeerConnection; pipe?: Pipe; timer: ReturnType<typeof setTimeout> }
type Signal = {
  ticket?: string
  limit?: number
  requests?: string[]
  renewAfterMs?: number
  approval?: boolean
  open?: boolean
  hostToken?: string
  expiresInMs: number
  type: string
  id: string
  peers: string[]
  sdp: string
  from: string
}
export function makeRoom() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export function parseInvite(input: string, chat: boolean) {
  const code = input.trim().replace(chat ? /^jend\s+chat\s+/i : /^jend\s+tunnel\s+/i, '')
  const valid = (s: string) => (/^[a-f0-9]{20}$/i.test(s) ? s.toLowerCase() : '')
  if (valid(code)) return valid(code)
  try {
    const url = new URL(code)
    if (
      url.origin !== location.origin ||
      url.pathname !== (chat ? '/connect' : '/tunnel') ||
      url.search ||
      url.username ||
      url.password
    )
      return ''
    const values = new URLSearchParams(url.hash.slice(1)).getAll('code')
    return values.length === 1 ? valid(values[0]) : ''
  } catch {
    return ''
  }
}

export function useRoom(invite: Invite | undefined, chat: boolean) {
  const [capacity, setCapacity] = useState(8)
  const controls = useRef<((limit: number, seconds: number) => void) | undefined>(undefined)
  const [requests, setRequests] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const hostToken = useRef<string | undefined>(undefined)
  const decisions = useRef<((id: string, allow: boolean) => void) | undefined>(undefined)
  const [expiresAt, setExpiresAt] = useState(0)
  const [alias, setAlias] = useState('')
  const [peers, setPeers] = useState<Member[]>([])
  const [entries, setEntries] = useState<Entry[]>([])
  const [status, setStatus] = useState('Opening room…')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [hostAway, setHostAway] = useState(false)
  const generation = useRef({ number: 0 })
  const pipes = useRef(new Map<string, Pipe>())
  const initialLimit = invite?.limit ?? 8,
    initialSeconds = invite?.seconds ?? 270
  const code = invite?.code,
    create = invite?.create,
    resume = invite?.resume,
    resumeToken = invite?.hostToken
  function update(entry: Entry) {
    const row = { ...entry }
    setEntries((prev) => {
      const index = prev.findIndex(
        (item) => item.id === row.id && item.peer === row.peer && item.mine === row.mine,
      )
      if (index !== -1) {
        const copy = prev.slice()
        copy[index] = row
        return copy
      }
      // Discard old completed events, never an active offer or pending download.
      const next = [...prev, row]
      if (next.length > 800) {
        const i = next.findIndex(
          (e) =>
            !e.url &&
            !e.accept &&
            !['Queued', 'Transferring', 'Waiting for approval', 'Sending'].includes(e.state || ''),
        )
        if (i >= 0) next.splice(i, 1)
      }
      return next
    })
  }
  useEffect(() => {
    if (!code) {
      let current = true
      queueMicrotask(() => {
        if (current) {
          setEntries([])
          setPeers([])
          setAlias('')
          setError('')
          setOpen(false)
          setExpiresAt(0)
          setStatus('Opening room…')
        }
      })
      return () => {
        current = false
      }
    }
    let live = true
    let socket: WebSocket | undefined
    let admitted = false
    let refresh: ReturnType<typeof setTimeout> | undefined
    let replacement: WebSocket | undefined
    let ticket: string | undefined
    let self = ''
    const links = new Map<string, Link>()
    // A blocked guest may never produce an offer. Until one arrives there
    // is no peer connection on the host to report a failure.
    const approvals = new Map<string, ReturnType<typeof setTimeout>>()
    function clearApprovals() {
      for (const timer of approvals.values()) clearTimeout(timer)
      approvals.clear()
    }
    const saved = new Set<Pipe>()
    const currentRoom = generation.current
    const active = pipes.current
    const { turn, signal } = roomEndpoints()
    const controller = new AbortController()
    const fail = (reason: string) => {
      if (!live) return
      if (!active.size) setError(reason)
      setStatus(reason)
    }
    const start = async () => {
      setRequests([])
      setPending(false)
      setExpiresAt(0)
      setAlias('')
      setPeers([])
      setEntries([])
      setOpen(false)
      setError('')
      setStatus(resume ? 'Reconnecting…' : 'Opening room…')
      if (!window.RTCPeerConnection) {
        fail('WebRTC is unavailable in this browser.')
        return
      }
      if (!turn) throw Error('Private relay unavailable. No direct connection was attempted.')
      let config = await iceConfiguration(turn, true, controller)
      let configured = Date.now()
      if (!live) return
      let ws = (socket = new WebSocket(signal))
      function schedule(m: Signal) {
        if (chat || !ticket) return
        clearTimeout(refresh)
        refresh = setTimeout(
          () => {
            if (!live || ws.readyState !== WebSocket.OPEN) return
            const next = (replacement = new WebSocket(signal))
            const timeout = setTimeout(() => next.close(), 10000)
            next.onopen = () =>
              next.send(
                JSON.stringify({
                  type: 'join',
                  intent: 'join',
                  mode: 'tunnel',
                  room: code,
                  approval: true,
                  renewable: true,
                  memberId: self,
                  ticket,
                }),
              )
            next.onclose = () => {
              clearTimeout(timeout)
              if (live && ws.readyState === WebSocket.OPEN) schedule({ ...m, renewAfterMs: 5000 })
            }
            next.onmessage = ({ data }) => {
              clearTimeout(timeout)
              if (!live) return next.close()
              let ack: Signal
              try {
                ack = JSON.parse(data)
              } catch {
                return next.close()
              }
              if (ack.type !== 'renewed' || ack.id !== self || !ack.ticket) return next.close()
              const previous = ws
              next.onmessage = previous.onmessage
              next.onclose = previous.onclose
              previous.onclose = previous.onmessage = null
              socket = ws = next
              replacement = undefined
              ticket = ack.ticket
              if (create) {
                hostToken.current = ack.hostToken
                setRequests(ack.requests ?? [])
              }
              setCapacity(ack.limit ?? 8)
              setExpiresAt(Date.now() + ack.expiresInMs)
              previous.close()
              schedule(ack)
            }
          },
          Math.min(210000, Math.max(5000, m.renewAfterMs ?? 210000)),
        )
      }
      let deadline = setTimeout(() => {
        if (!admitted) ws.close()
      }, 12000)
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: 'join',
            approval: true,
            hostToken: resumeToken,
            ...(!chat ? { renewable: true, limit: initialLimit, seconds: initialSeconds } : {}),
            mode: chat ? 'group-chat' : 'tunnel',
            intent: create && !resume ? 'create' : 'join',
            room: code,
          }),
        )
      controls.current = (limit, seconds) => {
        if (live && !chat && admitted && create && ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ type: 'settings', room: code, limit, seconds }))
      }
      decisions.current = (to, allow) => {
        if (!live || !admitted || !create || ws.readyState !== WebSocket.OPEN) return
        ws.send(JSON.stringify({ type: allow ? 'approve' : 'deny', to, room: code }))
        if (allow) {
          clearTimeout(approvals.get(to))
          setError('')
          setStatus('Connecting to Guest-' + to.slice(0, 6) + '…')
          // Two 7 s relay attempts plus retry backoff and signaling time.
          approvals.set(
            to,
            setTimeout(() => {
              approvals.delete(to)
              if (live && !links.has(to))
                fail(
                  'Guest-' +
                    to.slice(0, 6) +
                    ' could not connect. Ask them to check relay access and rejoin.',
                )
            }, 18000),
          )
        }
        setRequests((list) => list.filter((id) => id !== to))
      }
      ws.onclose = (e) => {
        clearTimeout(deadline)
        clearTimeout(refresh)
        clearApprovals()
        if (!live) return
        setOpen(false)
        setRequests([])
        setPending(false)
        hostToken.current = undefined
        if (!admitted && e.code === 4010) return fail('The host declined this request.')
        if (!admitted && e.code === 4012)
          return fail('This room needs a newer JEND version. Update both clients.')
        if (!admitted && e.code === 1000) return fail('Invites closed. Ask for a new room.')
        if (!admitted)
          return fail(
            e.code === 4004
              ? resume
                ? 'That room closed. Ask for a new invite.'
                : 'Invite expired or incorrect. Check the room type and code.'
              : e.code === 4008
                ? 'Room full. Ask the host to increase the participant limit.'
                : e.code === 4009
                  ? 'Code already in use. Open a fresh room.'
                  : 'Could not reach the room. Try again.',
          )
        setStatus('Invites closed')
        if (!links.size) fail('Invite closed. Open a new room to invite people.')
      }
      const pair = async (id: string, offer?: string, retry = true): Promise<void> => {
        if (!live || links.has(id) || id === self || links.size >= 7 || !/^[a-f0-9-]{36}$/.test(id))
          return
        let pc: RTCPeerConnection
        try {
          pc = new RTCPeerConnection({
            iceTransportPolicy: 'relay',
            iceServers: [],
          })
        } catch {
          fail('WebRTC is unavailable in this browser.')
          return
        }
        const drop = (failed = false) => {
          if (links.get(id)?.pc !== pc) return
          links.delete(id)
          active.delete(id)
          clearTimeout(link.timer)
          link.pipe?.close()
          pc.close()
          if (!live) return
          setPeers((list) => list.filter((member) => member.id !== id))
          if (failed) fail('Relay connection failed. Try a new room.')
          else if (!active.size)
            setStatus(ws.readyState === 1 ? 'Waiting for people…' : 'Room ended')
        }
        const link: Link = { pc, timer: setTimeout(() => drop(true), 30000) }
        links.set(id, link)
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop(true)
        }
        function attach(dc: RTCDataChannel) {
          if (
            dc.label !== 'jend-tunnel' ||
            link.pipe ||
            !dc.ordered ||
            dc.maxPacketLifeTime !== null ||
            dc.maxRetransmits !== null
          ) {
            dc.close()
            return
          }
          dc.onopen = () => {
            dc.onopen = null
            if (link.pipe || !live || links.get(id) !== link) {
              dc.close()
              return
            }
            const pipe = (link.pipe = new Pipe(
              dc,
              id,
              'Guest-' + self.slice(0, 6),
              (e) => {
                if (live) update(e)
              },
              (name) => {
                clearTimeout(link.timer)
                active.set(id, pipe)
                setError('')
                setStatus(ws.readyState === 1 ? 'Connected' : 'Invites closed')
                setPeers((list) => [...list, { id, name, route: 'Relayed' }])
              },
              () => drop(),
            ))
            saved.add(pipe)
          }
          if (dc.readyState === 'open') dc.onopen(new Event('open'))
        }
        try {
          if (Date.now() - configured > 45000 && turn) {
            config = await iceConfiguration(turn, true, controller)
            configured = Date.now()
            if (!live || links.get(id) !== link) return
          }
          applyIceConfiguration(pc, config)
          if (offer) {
            pc.ondatachannel = (e) => attach(e.channel)
            await pc.setRemoteDescription({ type: 'offer', sdp: offer })
          } else attach(pc.createDataChannel('jend-tunnel', { ordered: true }))
          const sdp = await gatherRelay(pc, !offer, controller.signal)
          if (!live || links.get(id) !== link) return
          // No SDP has left this link. A simultaneous burst can briefly exhaust
          // a relay allocation. Retry once and preserve the relay-only policy.
          if (!sdp.includes('a=candidate:') && retry && ws.readyState === WebSocket.OPEN) {
            clearTimeout(link.timer)
            links.delete(id)
            pc.close()
            await new Promise((resolve) => setTimeout(resolve, 600))
            if (live && ws.readyState === WebSocket.OPEN) await pair(id, offer, false)
            else if (live) fail('Invites closed before the relay connected.')
            return
          }
          if (
            !sdp.includes('a=candidate:') ||
            !/ typ relay\b/.test(sdp) ||
            / typ (host|srflx|prflx)\b/.test(sdp)
          )
            throw Error()
          ws.send(JSON.stringify({ type: offer ? 'answer' : 'offer', to: id, room: code, sdp }))
        } catch {
          drop(true)
        }
      }
      ws.onmessage = ({ data }) => {
        if (!live || ws.readyState !== WebSocket.OPEN) return
        try {
          const m = JSON.parse(data) as Signal
          if (!chat && admitted && (m.type === 'settings' || m.type === 'settings-error')) {
            setExpiresAt(Date.now() + m.expiresInMs)
            setCapacity(m.limit ?? 8)
            if (m.type === 'settings-error')
              setStatus('Limit must include everyone already admitted.')
            else setStatus(m.expiresInMs ? 'Invites open' : 'Invites closed')
            return
          }
          if (m.type === 'pending' && !admitted && !create) {
            ticket = m.ticket
            if (!/^[a-f0-9-]{36}$/.test(m.id)) return ws.close(4012)
            clearTimeout(deadline)
            deadline = setTimeout(() => ws.close(1000), Math.min(270000, m.expiresInMs) + 1000)
            setPending(true)
            setAlias('Guest-' + m.id.slice(0, 6))
            setStatus('Waiting for host approval…')
            return
          }
          if (admitted && !create && m.type === 'invites' && typeof m.open === 'boolean') {
            setHostAway(!m.open)
            return
          }
          if (admitted && create && /^[a-f0-9-]{36}$/.test(m.id)) {
            if (m.type === 'request') {
              setRequests((list) =>
                list.includes(m.id) || list.length >= 7 ? list : [...list, m.id],
              )
              return
            }
            if (m.type === 'withdraw') {
              setRequests((list) => list.filter((id) => id !== m.id))
              return
            }
          }
          if (m.type === 'members' && !admitted) {
            if (m.approval !== true) return ws.close(4012)
            ticket = m.ticket ?? ticket
            if (!chat && !ticket) return ws.close(4012)
            if (create) hostToken.current = m.hostToken
            setCapacity(m.limit ?? 8)
            setPending(false)
            // Never offer WebRTC to a newly-created room reusing a previous code.
            // Connection IDs belong to the signaler, not to aliases chosen by peers.
            if (resume && !m.peers.some((id) => resume.includes(id))) {
              ws.close(4004)
              return
            }
            admitted = true
            setExpiresAt(Date.now() + m.expiresInMs)
            clearTimeout(deadline)
            self = m.id
            schedule(m)
            setHostAway(false)
            setOpen(true)
            setAlias('Guest-' + self.slice(0, 6))
            setStatus(m.peers.length ? 'Connecting…' : 'Waiting for people…')
            for (const id of m.peers) void pair(id)
          } else if (admitted && (m.type === 'offer' || m.type === 'answer')) {
            if (!/ typ relay\b/.test(m.sdp) || / typ (host|srflx|prflx)\b/.test(m.sdp)) return
            if (m.type === 'offer') {
              clearTimeout(approvals.get(m.from))
              approvals.delete(m.from)
              void pair(m.from, m.sdp)
            } else {
              const pc = links.get(m.from)?.pc
              if (pc?.signalingState === 'have-local-offer')
                void pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => pc.close())
            }
          }
        } catch {
          ws.close()
        }
      }
    }
    queueMicrotask(() => {
      if (live)
        void start().catch(() =>
          fail('Private relay unavailable. No direct connection was attempted.'),
        )
    })
    return () => {
      live = false
      clearTimeout(refresh)
      replacement?.close()
      controls.current = undefined
      decisions.current = undefined
      hostToken.current = undefined
      currentRoom.number++
      clearApprovals()
      controller.abort()
      socket?.close()
      for (const link of links.values()) {
        clearTimeout(link.timer)
        link.pc.close()
      }
      links.clear()
      active.clear()
      for (const pipe of saved) pipe.dispose()
    }
  }, [code, create, resume, resumeToken, chat, initialLimit, initialSeconds])
  function targets(target: string) {
    return [...pipes.current.values()].filter((p) => target === 'all' || p.id === target)
  }
  function send(text: string, target: string) {
    const list = targets(target)
    if (!list.length || !text.trim()) return false
    const row: Entry = {
      id: makeRoom(),
      peer: target,
      who: target === 'all' ? 'Everyone' : list[0].name,
      text,
      mine: true,
      state: 'Sending',
      private: target !== 'all',
    }
    let pending = list.length,
      delivered = 0
    const ticket = generation.current.number
    const receipt = (ok: boolean) => {
      if (ticket !== generation.current.number) return
      if (ok) delivered++
      if (--pending === 0) {
        row.state =
          delivered === list.length
            ? 'Delivered'
            : delivered
              ? 'Delivered to ' + delivered + ' of ' + list.length
              : 'Unconfirmed'
        update(row)
      }
    }
    const accepted = list.filter((p) => p.text(text, target !== 'all', receipt)).length
    if (!accepted) return false
    pending = accepted
    update(row)
    return true
  }
  function offer(files: File[], target: string) {
    const list = targets(target)
    if (!list.length || !files.length) return false
    let ok = true
    for (const file of files)
      for (const pipe of list) if (!pipe.offer(file, target !== 'all')) ok = false
    return ok
  }
  function decide(id: string, allow: boolean) {
    if (requests.includes(id)) decisions.current?.(id, allow)
  }
  function reloadToken() {
    return hostToken.current
  }
  return {
    capacity,
    configure: (limit: number, seconds: number) => controls.current?.(limit, seconds),
    requests,
    pending,
    decide,
    reloadToken,
    expiresAt,
    alias,
    peers,
    entries,
    status: open && hostAway ? 'Invites closed · Host offline' : status,
    error,
    open,
    canInvite: open && !hostAway,
    send,
    offer,
  }
}
