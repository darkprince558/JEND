import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleCheck, CircleAlert, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { signalingURL } from './lib/webrtc'
import { probeRelay, roomEndpoints, type RelayResult } from './lib/relayCheck'
import './network-check.css'

type Result = 'checking' | 'failed' | number

function CheckRow({ label, value, good }: { label: string; value: string; good?: boolean }) {
  const Icon = good === undefined ? LoaderCircle : good ? CircleCheck : CircleAlert
  return (
    <div>
      <dt>{label}</dt>
      <dd data-state={good === undefined ? 'waiting' : good ? 'ok' : 'error'}>
        {value}
        <Icon aria-hidden />
      </dd>
    </div>
  )
}

export function NetworkCheck({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [relay, setRelay] = useState<RelayResult | 'checking' | null>(null)
  const probe = useRef<AbortController | null>(null)
  const { turn } = roomEndpoints()
  function cancelProbe() {
    probe.current?.abort()
    probe.current = null
  }
  async function checkRelay() {
    cancelProbe()
    const controller = new AbortController()
    probe.current = controller
    setRelay('checking')
    const result = await probeRelay(turn, controller)
    if (probe.current === controller) {
      probe.current = null
      setRelay(result)
    }
  }
  const [online, setOnline] = useState(navigator.onLine)
  const [attempt, setAttempt] = useState(0)
  const [https, setHttps] = useState<'checking' | 'ok' | 'failed'>('checking')
  const [result, setResult] = useState<Result>('checking')
  const supported = typeof window.RTCPeerConnection?.prototype?.createDataChannel === 'function'
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    function change() {
      cancelProbe()
      setRelay(null)
      setOnline(navigator.onLine)
      setHttps('checking')
      setResult('checking')
    }
    window.addEventListener('online', change)
    window.addEventListener('offline', change)
    return () => {
      cancelProbe()
      window.removeEventListener('online', change)
      window.removeEventListener('offline', change)
    }
  }, [])
  useEffect(() => {
    if (!online) return
    // The signaler supports a WebSocket handshake, not an application ping.
    // No room or join message. TURN is tested separately on explicit request.
    let socket: WebSocket | undefined
    let stopped = false
    const timer = window.setTimeout(() => finish('failed'), 8000)
    function stop() {
      stopped = true
      window.clearTimeout(timer)
      if (socket) {
        socket.onopen = socket.onerror = socket.onclose = null
        socket.close()
      }
    }
    function finish(value: Result) {
      stop()
      setResult(value)
    }
    queueMicrotask(() => {
      if (stopped) return
      const start = performance.now()
      try {
        socket = new WebSocket(signalingURL())
        socket.onopen = () => finish(Math.round(performance.now() - start))
        socket.onclose = socket.onerror = () => finish('failed')
      } catch {
        finish('failed')
      }
    })
    return stop
  }, [online, attempt])

  // A successful probe confirms a JSON round trip only. It never creates
  // an invite, allocates upload space or claims the sender's transfer.
  useEffect(() => {
    if (!online) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6500)
    let active = true
    void fetch('/api/drop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      body: JSON.stringify({ op: 'check' }),
    })
      .then(async (response) => {
        const ok = response.ok && (await response.json())?.available === true
        if (active) setHttps(ok ? 'ok' : 'failed')
      })
      .catch(() => {
        if (active) setHttps('failed')
      })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [online, attempt])

  const waiting = online && result === 'checking'
  const reached = typeof result === 'number'
  return (
    <dialog
      ref={dialog}
      aria-labelledby="network-title"
      className="network-check"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) dialog.current?.close()
      }}
    >
      <section>
        <div>
          <h2 id="network-title">Connection check</h2>
          <button type="button" aria-label="Close" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        <dl>
          <CheckRow label="Browser" value={online ? 'Online' : 'Offline'} good={online} />
          <CheckRow
            label="WebRTC"
            value={supported ? 'Supported' : 'Unavailable'}
            good={supported}
          />
          <CheckRow
            label="JEND server"
            value={
              !online ? 'Offline' : waiting ? 'Checking…' : reached ? result + ' ms' : 'Unreachable'
            }
            good={waiting ? undefined : reached}
          />
          {online && (
            <CheckRow
              label="HTTPS links"
              value={
                https === 'checking' ? 'Checking…' : https === 'ok' ? 'Accessible' : 'No response'
              }
              good={https === 'checking' ? undefined : https === 'ok'}
            />
          )}
          {turn &&
            supported &&
            reached &&
            online &&
            (relay ? (
              <CheckRow
                label="Relay"
                value={
                  relay === 'checking'
                    ? 'Checking…'
                    : relay === 'available'
                      ? 'Reachable'
                      : relay === 'unreachable'
                        ? 'No route'
                        : 'Unavailable'
                }
                good={relay === 'checking' ? undefined : relay === 'available'}
              />
            ) : (
              <div>
                <dt>Relay</dt>
                <dd>
                  <button className="probe-relay" type="button" onClick={checkRelay}>
                    Test relay
                  </button>
                </dd>
              </div>
            ))}
        </dl>
        <p role="status">
          {!online
            ? 'Reconnect to the internet to run the check.'
            : waiting
              ? 'Connecting to JEND…'
              : https === 'failed' && (!reached || !supported || relay === 'unreachable')
                ? 'No fallback confirmed. Check with your network administrator.'
                : !reached
                  ? 'WebSockets are unavailable. For files or text up to 8 MiB, try Use HTTPS in Transfer.'
                  : !supported
                    ? 'In Transfer, select a file or text and choose Use HTTPS.'
                    : relay === 'checking'
                      ? 'Checking for a relay route…'
                      : relay === 'available'
                        ? 'This device reached a relay. The other device needs a route too.'
                        : relay === 'unreachable'
                          ? 'No relay route found. Chat and Tunnel need one. For small transfers, try Use HTTPS.'
                          : relay === 'unavailable'
                            ? 'Could not start the relay test. Try again later.'
                            : 'Server connection time only. The transfer route depends on both devices.'}
        </p>
        <button
          type="button"
          disabled={waiting || !online || relay === 'checking'}
          onClick={() => {
            setRelay(null)
            setResult('checking')
            setHttps('checking')
            setAttempt((n) => n + 1)
          }}
        >
          <RefreshCw />
          Check again
        </button>
      </section>
    </dialog>
  )
}
