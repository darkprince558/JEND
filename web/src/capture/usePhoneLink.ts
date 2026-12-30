import { useEffect, useRef, useState } from 'react'
import { receiveOne, transferWatch, type Incoming } from '../lib/incomingTransfer'
import { JendWebRTC } from '../lib/webrtc'

type Status = 'opening' | 'ready' | 'pairing' | 'connected' | 'reconnecting' | 'ended'
export const capacity = 128 * 1024 * 1024
const key = 'jend:phone-reload'
const grace = 25000
const valid = (s: string) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s)
const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

// Only pagehide writes the next, single-use rendezvous. No original QR,
// payload, filenames, or reusable device credentials in storage or URLs.
export function phoneReload(host: boolean) {
  if (
    !location.hash &&
    !location.search &&
    (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type ===
      'reload'
  ) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
      const left = saved?.until - Date.now()
      if (
        saved?.host === host &&
        saved.path === location.pathname &&
        valid(saved.code) &&
        left > 0 &&
        left <= grace
      )
        return { code: String(saved.code), until: Number(saved.until) }
    } catch {
      /* Storage may be disabled. */
    }
  }
}

function initial(host: boolean) {
  const restored = phoneReload(host)
  if (restored) return restored
  const codes = new URLSearchParams(location.hash.slice(1)).getAll('code')
  return { code: host ? randomCode() : codes.length === 1 ? codes[0] : '', until: 0 }
}

export function usePhoneLink(host: boolean) {
  const [invite] = useState(() => initial(host))
  const [status, setStatus] = useState<Status>(invite.until ? 'reconnecting' : 'opening')
  const [reason, setReason] = useState('')
  const [items, setItems] = useState<Incoming[]>([])
  const [route, setRoute] = useState('')
  const [bytes, setBytes] = useState({ completed: 0, total: 0 })
  const [progress, setProgress] = useState<number>()
  const [sent, setSent] = useState(0)
  const current = useRef<JendWebRTC | null>(null)
  const expected = useRef<number | undefined>(undefined)
  const watch = useRef<ReturnType<typeof transferWatch> | undefined>(undefined)
  useEffect(() => {
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* Private browsing. */
    }
    if (!host) history.replaceState(null, '', location.pathname)
    let active = true
    let next = invite.until ? invite.code : ''
    let until = invite.until
    let retry: ReturnType<typeof setTimeout> | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let disconnected: ReturnType<typeof setTimeout> | undefined
    let connected = false
    let attempts = 0
    const budget = { remainingBytes: capacity, remainingItems: 50 }
    function release() {
      clearTimeout(timeout)
      clearTimeout(retry)
      clearTimeout(disconnected)
      watch.current?.stop()
      watch.current = undefined
      expected.current = undefined
      const rtc = current.current
      current.current = null
      connected = false
      rtc?.disconnect()
    }
    function end(message: string) {
      if (!active) return
      active = false
      release()
      setStatus('ended')
      setProgress(undefined)
      setReason(message)
    }
    function leave(event: PageTransitionEvent) {
      if (!active) return
      try {
        if (next && !event.persisted)
          sessionStorage.setItem(
            key,
            JSON.stringify({
              code: next,
              path: location.pathname,
              host,
              until: until || Date.now() + grace,
            }),
          )
      } catch {
        /* A fresh QR is still available. */
      }
      release()
    }
    function back(event: PageTransitionEvent) {
      if (event.persisted) end('Open Receive and scan a new QR code.')
    }
    const expired = host ? 'Phone disconnected. Pair again.' : 'Scan a new QR code in Receive.'
    async function connect(code: string) {
      if (!active) return
      if (!valid(code)) return end('Scan a new QR code on the receiving device.')
      if (until && Date.now() >= until) return end(expired)
      let rtc: JendWebRTC
      try {
        rtc = new JendWebRTC()
      } catch {
        return end('Cannot pair in this browser.')
      }
      current.current = rtc
      const live = () => active && current.current === rtc
      let matched = false
      function lost() {
        if (!live()) return
        const interrupted = expected.current !== undefined
        const recovering = !!until
        if (!recovering && (!next || !connected)) return end(expired)
        // A host may retry only before its socket ever opened. Once it opens,
        // the registration might have reached the server even without a reply.
        if (recovering && (matched || (host && rtc.signalingOpened) || Date.now() >= until))
          return end(expired)
        release()
        setProgress(undefined)
        if (interrupted)
          setReason('Delivery unconfirmed. Check the other device before sending again.')
        if (!recovering) {
          until = Date.now() + grace
          attempts = 0
          setStatus('reconnecting')
        }
        const token = recovering ? code : next
        // Both pages can reload together. Keep the unused token until a
        // match and give pagehide a chance to run before registering it.
        const delay = host && !recovering ? 180 : Math.min(2200, 450 * ++attempts)
        retry = setTimeout(() => void connect(token), delay)
      }
      function fail(message: string) {
        if (!live()) return
        if (until && !matched && (!host || !rtc.signalingOpened)) return lost()
        end(message)
      }
      timeout = setTimeout(
        () =>
          fail(until ? expired : host ? 'QR code expired.' : 'Pairing timed out. Scan a new code.'),
        until ? Math.max(1, until - Date.now()) : host ? 240000 : 18000,
      )
      rtc.onDataChannelOpen = () => {
        if (!live()) return
        clearTimeout(timeout)
        connected = true
        next = ''
        until = 0
        if (host) {
          next = randomCode()
          rtc.sendData(JSON.stringify({ type: 'pair-next', code: next }))
        }
        setStatus('connected')
        setRoute('')
        void rtc.route().then((path) => {
          if (live()) setRoute(path)
        })
      }
      rtc.onPeerFound = () => {
        if (!live()) return
        matched = true
        next = ''
        if (!until && host) {
          clearTimeout(timeout)
          setStatus('pairing')
          timeout = setTimeout(() => fail('Pairing timed out.'), 18000)
        }
      }
      if (host) {
        receiveOne(
          rtc,
          (_, n, completed, total) => {
            if (!live()) return
            setBytes({ completed, total })
            setProgress(n)
          },
          (item) => {
            if (!live()) return
            setProgress(undefined)
            watch.current?.stop()
            watch.current = undefined
            setItems((list) => [item, ...list])
          },
          fail,
          (n) => rtc.sendData(JSON.stringify({ type: 'received', size: n })),
          budget,
          undefined,
          () => {
            if (!live()) return
            watch.current ??= transferWatch(fail)
            watch.current.activity()
          },
        )
      } else {
        rtc.onError = fail
        rtc.onMessageReceived = (data) => {
          if (!live() || typeof data !== 'string') return
          try {
            const ack = JSON.parse(data)
            if (ack.type === 'pair-end') return end('The other device closed the connection.')
            if (ack.type === 'pair-next' && !next && valid(ack.code) && ack.code !== code) {
              next = ack.code
              return
            }
            if (
              expected.current === undefined ||
              !watch.current?.waiting() ||
              ack.type !== 'received' ||
              ack.size !== expected.current
            )
              return
            watch.current.stop()
            watch.current = undefined
            expected.current = undefined
            setProgress(undefined)
            setSent((n) => n + 1)
          } catch {
            return
          }
        }
      }
      rtc.onDataChannelClose = lost
      rtc.onConnectionStateChange = (s) => {
        if (!live() || !connected) return
        clearTimeout(disconnected)
        if (s === 'failed') lost()
        if (s === 'disconnected') disconnected = setTimeout(lost, 3500)
      }
      try {
        if (host) await rtc.startAsSender()
        if (!live()) return
        await rtc.connectSignalingServer(code, host, 'phone')
        if (live() && !until) setStatus((s) => (s === 'opening' ? 'ready' : s))
      } catch {
        fail('Cannot pair. Check the connection and try again.')
      }
    }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    queueMicrotask(() => void connect(invite.code))
    return () => {
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', back)
      active = false
      if (connected && host) {
        try {
          current.current?.sendData(JSON.stringify({ type: 'pair-end' }))
        } catch {
          /* closed */
        }
      }
      release()
    }
  }, [invite, host])
  useEffect(() => {
    if (progress === undefined && !items.length) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [progress, items.length])
  async function send(value: File | string) {
    const rtc = current.current
    if (!rtc || status !== 'connected' || expected.current !== undefined) return
    setReason('')
    setProgress(0)
    expected.current = typeof value === 'string' ? new Blob([value]).size : value.size
    setBytes({ completed: 0, total: expected.current })
    const sending = transferWatch((message) => rtc.onError?.(message))
    watch.current = sending
    try {
      if (typeof value === 'string') rtc.sendData(JSON.stringify({ type: 'text', payload: value }))
      else
        await rtc.sendFile(
          value,
          (n, completed) => {
            if (current.current !== rtc || expected.current === undefined) return
            setBytes({ completed, total: expected.current })
            setProgress(n)
          },
          undefined,
          sending.activity,
        )
      if (watch.current === sending) sending.awaitReceipt()
    } catch {
      // A rejected send can precede the channel's close event. Use the same
      // recovery path and never replay data without a fresh Send action.
      if (current.current === rtc) rtc.onDataChannelClose?.()
    }
  }
  return { code: invite.code, status, items, reason, progress, send, sent, route, bytes }
}
