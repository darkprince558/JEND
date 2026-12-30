import { useEffect, useRef, useState } from 'react'
import { Activity } from 'lucide-react'
import { signalingURL } from '../../lib/webrtc'

type Result = 'idle' | 'checking' | 'failed' | number

export function InternalsScreen() {
  const [result, setResult] = useState<Result>('idle')
  const stop = useRef<() => void>(() => {})
  const webrtc =
    typeof RTCPeerConnection !== 'undefined' &&
    typeof RTCPeerConnection.prototype.createDataChannel === 'function'

  useEffect(() => () => stop.current(), [])

  // A single user-initiated WebSocket handshake. This does not create a
  // room, mint relay credentials or imply that a peer transfer will work.
  function check() {
    stop.current()
    setResult('checking')
    const start = performance.now()
    let socket: WebSocket
    try {
      socket = new WebSocket(signalingURL())
    } catch {
      setResult('failed')
      return
    }
    function finish(next: Result) {
      stop.current()
      setResult(next)
    }
    const timer = window.setTimeout(() => finish('failed'), 8000)
    stop.current = () => {
      clearTimeout(timer)
      socket.onopen = socket.onclose = socket.onerror = null
      socket.close()
    }
    socket.onopen = () => finish(Math.round(performance.now() - start))
    socket.onclose = socket.onerror = () => finish('failed')
  }

  return (
    <section className="h-full overflow-y-auto text-jend-fg font-pixel p-4 sm:p-6">
      <div className="max-w-lg mx-auto">
        <h1 className="text-2xl text-glow uppercase tracking-wider">Browser checks</h1>
        <dl className="my-3 divide-y divide-jend-fg/25 border-y border-jend-fg/25 text-lg">
          {[
            ['WebRTC data', webrtc ? 'Supported' : 'Unavailable'],
            ['Secure context', window.isSecureContext ? 'Yes' : 'No'],
            ['Copy to clipboard', typeof navigator.clipboard?.writeText === 'function' ? 'Supported' : 'Manual'],
            ['Camera API', typeof navigator.mediaDevices?.getUserMedia === 'function' ? 'Supported' : 'Unavailable'],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-3 py-1">
              <dt>{label}</dt>
              <dd className="text-glow">{value}</dd>
            </div>
          ))}
        </dl>
        <button
          className="btn-pixel w-full gap-2 text-lg disabled:opacity-60"
          type="button"
          disabled={result === 'checking'}
          onClick={check}
        >
          <Activity size={18} aria-hidden />
          {result === 'checking' ? 'Checking…' : 'Check connection'}
        </button>
        <p role="status" className="mt-3 text-lg leading-tight">
          {typeof result === 'number' && `Signaling server reached in ${result} ms.`}
          {result === 'failed' && 'Cannot reach the signaling server. Check your network and try again.'}
        </p>
      </div>
    </section>
  )
}
