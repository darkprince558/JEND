import { useRef, useState, useEffect } from 'react'
import {
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  LoaderCircle,
  ScanLine,
  X,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CopyButton, Shell } from '../Shell'
import { DeviceLink } from '../DeviceLink'

import { receiveOne, saveIncoming, transferWatch, type Incoming } from '../lib/incomingTransfer'
import { JendWebRTC } from '../lib/webrtc'
import { Capture, ReadPhoto, ReceivedItem } from './Media'
import { Photo, isPhoto } from './Photo'
import './phone.css'

type Status = 'opening' | 'ready' | 'pairing' | 'connected' | 'ended'
const capacity = 128 * 1024 * 1024
const maxItems = 50

// The laptop creates the WebRTC channel. File data travels back over it.
// The QR contains a fresh invitation, never a file or persistent device ID.
function usePhoneLink(host: boolean, code: string) {
  const [status, setStatus] = useState<Status>('opening')
  const [reason, setReason] = useState('')
  const [items, setItems] = useState<Incoming[]>([])
  const [progress, setProgress] = useState<number>()
  const [sent, setSent] = useState(0)
  const current = useRef<JendWebRTC | null>(null)
  const expected = useRef<number | undefined>(undefined)
  const watch = useRef<ReturnType<typeof transferWatch> | undefined>(undefined)
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    let active = true
    let peer: JendWebRTC | undefined
    function end(message: string) {
      if (!active) return
      active = false
      clearTimeout(timeout.current)
      watch.current?.stop()
      watch.current = undefined
      current.current = null
      peer?.disconnect()
      setStatus('ended')
      setProgress(undefined)
      setReason(message)
    }
    async function connect() {
      if (!active) return
      if (!/^[0-9a-f]{32}$/.test(code)) return end('Scan a new QR code on the receiving device.')
      try {
        const rtc = (peer = new JendWebRTC())
        current.current = rtc
        timeout.current = setTimeout(
          () => end(host ? 'QR code expired.' : 'Pairing timed out. Scan a new code.'),
          host ? 240000 : 18000,
        )
        rtc.onDataChannelOpen = () => {
          if (!active) return
          clearTimeout(timeout.current)
          setStatus('connected')
        }
        if (host) {
          // A matched invitation can't be scanned twice. Show the handshake
          // and use the same deadline as the phone instead of waiting 4 min.
          rtc.onPeerFound = () => {
            if (!active) return
            clearTimeout(timeout.current)
            setStatus('pairing')
            timeout.current = setTimeout(() => end('Pairing timed out.'), 18000)
          }
          receiveOne(
            rtc,
            (_, n) => setProgress(n),
            (item) => {
              if (!active) return
              setProgress(undefined)
              watch.current?.stop()
              watch.current = undefined
              setItems((list) => [item, ...list])
            },
            end,
            (n) => rtc.sendData(JSON.stringify({ type: 'received', size: n })),
            { remainingBytes: capacity, remainingItems: maxItems },
            undefined,
            () => {
              if (!active) return
              watch.current ??= transferWatch(end)
              watch.current.activity()
            },
          )
          await rtc.startAsSender()
          if (!active) return
        } else {
          rtc.onError = end
          rtc.onMessageReceived = (data) => {
            if (!active || typeof data !== 'string' || expected.current === undefined) return
            try {
              const ack = JSON.parse(data)
              if (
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
        const incoming = rtc.onDataChannelClose
        rtc.onDataChannelClose = () => {
          const interrupted = expected.current !== undefined
          end(
            interrupted ? 'Disconnected. Check the other device before retrying.' : 'Disconnected.',
          )
          incoming?.()
        }
        await rtc.connectSignalingServer(code, host, 'phone')
        if (active) setStatus((s) => (s === 'opening' ? 'ready' : s))
      } catch {
        end('Cannot pair. Check the connection and try again.')
      }
    }
    queueMicrotask(() => void connect())
    return () => {
      active = false
      clearTimeout(timeout.current)
      watch.current?.stop()
      watch.current = undefined
      current.current = null
      peer?.disconnect()
    }
  }, [code, host])
  useEffect(() => {
    if (status !== 'connected') return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [status])
  async function send(value: File | string) {
    const rtc = current.current
    if (!rtc || status !== 'connected' || expected.current !== undefined) return
    setProgress(0)
    expected.current = typeof value === 'string' ? new Blob([value]).size : value.size
    const sending = transferWatch((message) => rtc.onError?.(message))
    watch.current = sending
    try {
      if (typeof value === 'string') rtc.sendData(JSON.stringify({ type: 'text', payload: value }))
      else
        await rtc.sendFile(
          value,
          (n) => {
            if (current.current === rtc && expected.current !== undefined) setProgress(n)
          },
          undefined,
          sending.activity,
        )
      if (watch.current === sending) sending.awaitReceipt()
    } catch {
      rtc.onError?.('Transfer interrupted. Check the other device.')
    }
  }
  return { status, items, reason, progress, send, sent }
}

export function PhoneInbox({
  onClose,
  onActive,
}: {
  onClose: () => void
  onActive: (active: boolean) => void
}) {
  const [code] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join(''),
  )
  const { status, reason, items, progress } = usePhoneLink(true, code)
  const [position, setPosition] = useState(0)
  const now = items.length
  const index = position ? now - position : 0
  const item = items[index]
  const active = status === 'pairing' || status === 'connected' || !!item
  useEffect(() => {
    onActive(active)
  }, [active, onActive])
  const previewOrigin =
    location.hostname === '127.0.0.1' &&
    document.querySelector<HTMLMetaElement>('meta[name="jend-local-phone"]')?.content
  const link = (previewOrigin || location.origin) + '/phone#code=' + code
  if (status === 'ended' && !item)
    return (
      <div className="row">
        <p role="status">{reason}</p>
        <button className="plain" onClick={onClose}>
          New QR
        </button>
      </div>
    )
  if (!active)
    return (
      <div className="phone-invite">
        {status === 'opening' ? (
          <LoaderCircle className="spin" />
        ) : (
          <QRCodeSVG
            size={160}
            value={link}
            marginSize={4}
            title="Pair a phone"
            fgColor="#251740"
          />
        )}
        <div>
          <h2>Scan with your phone</h2>
          <CopyButton value={link} label="Copy link" link />
        </div>
      </div>
    )
  return (
    <div className="stack center">
      <div className="row">
        <h1 role="status">
          {status === 'pairing' ? 'Pairing…' : status === 'ended' ? 'Phone disconnected' : 'Phone connected'}
        </h1>
        <button className="plain" aria-label="End pairing" title="End pairing" onClick={onClose}>
          <X />
        </button>
      </div>
      {progress !== undefined && <progress value={progress} max={100} aria-label="Receiving" />}
      {status === 'pairing' ? (
        <DeviceLink state="pairing" />
      ) : !item ? (
        <>
          <DeviceLink state={progress === undefined ? 'connected' : 'receiving'} />
          {progress === undefined && <p>Send a photo, scan or text from your phone.</p>}
        </>
      ) : (
        <>
          {now > 1 && (
            <div className="pager">
              <button
                disabled={index === now - 1}
                aria-label="Previous"
                onClick={() => setPosition(now - index - 1)}
              >
                <ChevronLeft />
              </button>
              <small>
                {now - index} / {now}
              </small>
              <button
                disabled={!index}
                aria-label="Next"
                onClick={() => setPosition(index === 1 ? 0 : now - index + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          )}
          <ReceivedItem key={now - index} item={item} onSaved={() => {}} />
        </>
      )}
      {status === 'ended' && reason !== 'Disconnected.' && <p role="alert">{reason}</p>}
    </div>
  )
}

type Tool = 'camera' | 'scan' | 'text' | 'review' | 'choose'
export function PhoneSender() {
  const [code] = useState(() => {
    const codes = new URLSearchParams(location.hash.slice(1)).getAll('code')
    return codes.length === 1 ? codes[0] : ''
  })
  useEffect(() => {
    history.replaceState(null, '', location.pathname)
  }, [])
  const { status, reason, send, sent, progress } = usePhoneLink(false, code)
  const [tool, setTool] = useState<Tool>('camera')
  const [file, setFile] = useState<File>()
  const [text, setText] = useState('')
  const [reviewed, setReviewed] = useState(0)
  const delivered = sent > reviewed
  const busy = progress !== undefined
  function start(next: Tool) {
    setTool(next)
    if (delivered) {
      setReviewed(sent)
      setFile(undefined)
      setText('')
    }
  }
  const value = tool === 'text' ? text : file
  const tooBig =
    typeof value === 'string' ? new Blob([value]).size > 48000 : (value?.size ?? 0) > capacity
  return (
    <Shell direct>
      <section className="window handset">
        {status === 'ended' ? (
          <>
            <h1>Pairing ended</h1>
            <p role="alert">{reason}</p>
            {file && (
              <button
                className="secondary"
                onClick={() => saveIncoming({ name: file.name, blob: file })}
              >
                Save photo or scan
              </button>
            )}
            {text && <CopyButton value={text} label="Copy text" />}
            <a className="primary" href="/">
              Open JEND
            </a>
          </>
        ) : status !== 'connected' ? (
          <div className="stack center">
            <DeviceLink state="pairing" local="phone" remote="laptop" />
            <h1 role="status">Pairing…</h1>
          </div>
        ) : busy ? (
          <>
            <DeviceLink state="sending" local="phone" remote="laptop" />
            <h1 role="status">Sending…</h1>
            <progress aria-label="Sending" value={progress} max={100} />
          </>
        ) : delivered || tool === 'choose' ? (
          <>
            {delivered && (
              <div className="stack center">
                <Check className="success" />
                <h1 role="status">Sent</h1>
              </div>
            )}
            <button className="primary" onClick={() => start('camera')}>
              <Camera />
              {delivered ? 'Take another' : 'Camera'}
            </button>
            <div className="actions">
              <button className="secondary" onClick={() => start('scan')}>
                <ScanLine />
                Scan document
              </button>
              <button className="secondary" onClick={() => start('text')}>
                <FileText />
                Text
              </button>
            </div>
          </>
        ) : tool === 'camera' || tool === 'scan' ? (
          <>
            <Capture
              mode={tool}
              onClose={() => start('choose')}
              onFile={(f) => {
                setFile(f)
                setText('')
                setTool('review')
              }}
              onScan={() => setTool('scan')}
            />
            {tool === 'camera' && (
              <button className="plain" onClick={() => setTool('text')}>
                <FileText />
                Text
              </button>
            )}
          </>
        ) : (
          <>
            <div className="row">
              <h1>{tool === 'text' ? 'Text' : file?.name}</h1>
              <button
                className="plain"
                aria-label="Back"
                onClick={() => setTool(tool === 'text' && file ? 'review' : 'choose')}
              >
                <X />
              </button>
            </div>
            {tool === 'text' ? (
              <textarea
                autoFocus
                aria-label="Text to send"
                placeholder="Type or paste…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            ) : (
              file &&
              isPhoto(file) && (
                <>
                  <Photo file={file} />
                  <ReadPhoto
                    file={file}
                    onText={(s) => {
                      setText(s)
                      setTool('text')
                    }}
                  />
                </>
              )
            )}
            {tooBig && <p role="alert">Too large. Send a smaller item.</p>}
            <button
              className="primary"
              disabled={
                status !== 'connected' ||
                tooBig ||
                !value ||
                (typeof value === 'string' && !value.trim())
              }
              onClick={() => value && send(value)}
            >
              {status === 'connected' ? (
                <>
                  Send <ArrowUp />
                </>
              ) : (
                'Connecting…'
              )}
            </button>
          </>
        )}
      </section>
    </Shell>
  )
}
