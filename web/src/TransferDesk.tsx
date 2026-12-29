import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Files,
  FileText,
  FolderOpen,
  Plus,
  LoaderCircle,
  ClipboardPaste,
  Camera,
  ScanLine,
} from 'lucide-react'
import { Capture, ReceivedItem, ReadPhoto } from './capture/Media'
import { Photo, isPhoto } from './capture/Photo'
import { PhoneInbox } from './capture/PhoneLink'
import { FileQueue } from './FileQueue'
import { Shell, CodeField, Pair } from './Shell'
import { Parcel } from './Parcel'
import { JendWebRTC } from './lib/webrtc'
import { makeWebCode, roomInput } from './lib/transferCode'
import { receiveOne, type Incoming } from './lib/incomingTransfer'
import {
  bundle,
  chooseFolder,
  validateSelection,
  droppedFiles,
  type BundleOptions,
} from './lib/bundle'

type Phase = 'idle' | 'opening' | 'waiting' | 'moving' | 'received' | 'sent' | 'error'
const bytes = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(1) + ' MiB'
const parse = (s: string) => roomInput(s, '/receive', location.origin)

export function TransferDesk({ embedded }: { embedded?: 'send' | 'receive' }) {
  const [sending, setSending] = useState(
    embedded ? embedded === 'send' : location.pathname !== '/receive',
  )
  const [phase, setPhase] = useState<Phase>('idle')
  const [room, setRoom] = useState('')
  const [input, setInput] = useState(() => parse(location.href))
  const [textMode, setTextMode] = useState(false)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [result, setResult] = useState<Incoming>()
  const [error, setError] = useState('')
  const [capture, setCapture] = useState<'camera' | 'scan'>()
  const [paired, setPaired] = useState(false)
  const [pairID, setPairID] = useState(0)
  const [options, setOptions] = useState<BundleOptions>({})
  const [saved, setSaved] = useState(false)
  const [packed, setPacked] = useState(0)
  const [progress, setProgress] = useState(0)
  const [drag, setDrag] = useState(false)
  const [seconds, setSeconds] = useState(240)
  const [negotiating, setNegotiating] = useState(false)
  const [name, setName] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const rtc = useRef<JendWebRTC | null>(null)
  const stop = useRef<() => void>(() => {})
  const idle = phase === 'idle' || phase === 'error'
  const busy = phase === 'opening' || phase === 'waiting' || phase === 'moving'
  const zipped = files.length > 1 || !!files[0]?.webkitRelativePath
  const photo = files.length === 1 && !zipped && isPhoto(files[0])
  const textBytes = new TextEncoder().encode(text).length
  const canDrop = idle && sending && !capture
  useEffect(() => () => stop.current(), [])
  useEffect(() => {
    if (!busy && (phase !== 'received' || saved)) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [busy, phase, saved])
  function reset() {
    stop.current()
    setPhase('idle')
    setError('')
    setResult(undefined)
    setSaved(false)
    setProgress(0)
    setDrag(false)
  }
  function select(list: FileList | File[] | null) {
    if (!list?.length) return
    const next = [...files, ...list]
    try {
      validateSelection(next)
      if (!files.length) setOptions({})
      setFiles(next)
      setTextMode(false)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read these files.')
    }
  }
  useEffect(() => {
    if (!canDrop) {
      const prevent = (e: DragEvent) => {
        if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
      }
      window.addEventListener('dragover', prevent)
      window.addEventListener('drop', prevent)
      return () => {
        window.removeEventListener('dragover', prevent)
        window.removeEventListener('drop', prevent)
      }
    }
    function paste(e: ClipboardEvent) {
      if (
        !e.clipboardData ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLInputElement
      )
        return
      if (e.clipboardData.files.length) {
        e.preventDefault()
        select(e.clipboardData.files)
        return
      }
      const note = e.clipboardData.getData('text/plain')
      if (!note) return
      e.preventDefault()
      const code = parse(note)
      if (!embedded && code && /^https?:\/\//i.test(note.trim())) {
        setSending(false)
        setInput(code)
        history.replaceState(null, '', '/receive')
      } else {
        setTextMode(true)
        setText((old) => (old ? old + '\n' + note : note))
      }
      setError('')
    }
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDrag(true)
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDrag(false)
    }
    function drop(e: DragEvent) {
      setDrag(false)
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      droppedFiles(e.dataTransfer)
        .then(select)
        .catch((err) => setError(err.message))
    }
    window.addEventListener('paste', paste)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('paste', paste)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  })
  async function begin() {
    if (!idle) return
    const code = sending ? makeWebCode() : parse(input)
    if (!code) {
      setError('Enter a six-character code, three-word room or transfer link.')
      return
    }
    if (sending && textMode && textBytes > 48000) {
      setError('Keep text under 48 KB or send a file.')
      return
    }
    reset()
    setNegotiating(false)
    setRoom(code)
    setSeconds(240)
    setPhase('opening')
    let file: File | undefined
    if (sending && !textMode) {
      const controller = new AbortController()
      stop.current = () => controller.abort()
      try {
        file = await bundle(files, options, controller.signal)
        if (!controller.signal.aborted) setPacked(file.size)
      } catch (e) {
        if (!controller.signal.aborted) {
          setPhase('error')
          setError(e instanceof Error ? e.message : 'Could not prepare these files.')
        }
        return
      }
      if (controller.signal.aborted) return
    }
    const size = textMode ? textBytes : file?.size
    setName(sending ? (file?.name ?? 'Text note') : '')
    let peer: JendWebRTC
    try {
      peer = new JendWebRTC()
    } catch {
      setPhase('error')
      setError('This browser cannot start WebRTC. Try a recent browser.')
      return
    }
    rtc.current = peer
    let matched = false
    const active = () => rtc.current === peer
    const fail = (message: string) => {
      if (active()) {
        stop.current()
        setPhase('error')
        setError(message)
      }
    }
    const expires = Date.now() + 240000
    let deadline = setTimeout(
      () => fail('Connection timed out. Check your network and try again.'),
      15000,
    )
    peer.onPeerFound = () => {
      if (!active() || matched) return
      matched = true
      setNegotiating(true)
      clearTimeout(deadline)
      deadline = setTimeout(
        () => fail('Devices found, but the connection failed. Try another permitted network.'),
        15000,
      )
    }
    const countdown = setInterval(() => {
      const left = Math.ceil((expires - Date.now()) / 1000)
      setSeconds(Math.max(0, left))
      if (left <= 0) fail('The room expired. Start a new transfer.')
    }, 1000)
    stop.current = () => {
      rtc.current = null
      clearInterval(countdown)
      clearTimeout(deadline)
      peer.onPeerFound = undefined
      peer.onMessageReceived =
        peer.onDataChannelOpen =
        peer.onDataChannelClose =
        peer.onError =
          undefined
      peer.disconnect()
    }
    const opened = () => {
      clearInterval(countdown)
      clearTimeout(deadline)
      deadline = setTimeout(
        () => fail('The peer did not confirm receipt. Check the other device before retrying.'),
        600000,
      )
      setPhase('moving')
    }
    if (sending) {
      peer.onError = fail
      peer.onDataChannelClose = () =>
        fail('Connection closed before receipt. Check the other device.')
      peer.onMessageReceived = (data) => {
        if (!active() || typeof data !== 'string') return
        try {
          const ack = JSON.parse(data)
          if (ack.type === 'received' && ack.size === size) {
            stop.current()
            setPhase('sent')
          }
        } catch {
          return
        }
      }
      peer.onDataChannelOpen = async () => {
        if (!active()) return
        opened()
        try {
          if (textMode) {
            peer.sendData(JSON.stringify({ type: 'text', payload: text }))
            setProgress(99)
          } else if (file)
            await peer.sendFile(file, (n) => {
              if (active()) setProgress(n)
            })
        } catch {
          fail('Sending stopped. Check both devices and try again.')
        }
      }
    } else {
      peer.onDataChannelOpen = opened
      receiveOne(
        peer,
        (label, n) => {
          setName(label)
          setProgress(n)
        },
        (item) => {
          if (active()) {
            stop.current()
            setResult(item)
            setPhase('received')
          }
        },
        fail,
        (n) => peer.sendData(JSON.stringify({ type: 'received', size: n })),
      )
    }
    try {
      if (sending) await peer.startAsSender()
      if (!active()) return
      await peer.connectSignalingServer(code, sending, 'transfer')
      if (!active()) return
      if (!matched) {
        clearTimeout(deadline)
        if (!sending)
          deadline = setTimeout(() => fail('Could not connect. Ask for a fresh code.'), 15000)
      }
      setPhase((prev) => (prev === 'opening' ? 'waiting' : prev))
    } catch {
      fail('Could not open the transfer room. Check your connection and try again.')
    }
  }
  function finish() {
    reset()
    if (!busy) {
      if (!sending) {
        setInput('')
        if (!embedded) history.replaceState(null, '', '/receive')
      } else if (textMode) {
        setText('')
        setTextMode(false)
      } else setFiles([])
    }
  }
  if (capture)
    return (
      <Shell embedded={!!embedded}>
        <section className="window">
          <Capture
            mode={capture}
            onClose={() => setCapture(undefined)}
            onFile={(file) => {
              setCapture(undefined)
              select([file])
            }}
            onScan={() => setCapture('scan')}
          />
        </section>
      </Shell>
    )
  const fileActions = files.length ? (
    <div className="actions">
      <button className="secondary" onClick={() => picker.current?.click()}>
        <Plus />
        Add files
      </button>
      <button className="secondary" onClick={() => chooseFolder(select)}>
        <FolderOpen />
        Folder
      </button>
    </div>
  ) : (
    <div className="shortcuts">
      <button onClick={() => setCapture('camera')}>
        <Camera />
        Camera
      </button>
      <button aria-label="Scan document" onClick={() => setCapture('scan')}>
        <ScanLine />
        Scan
      </button>
      <button onClick={() => chooseFolder(select)}>
        <FolderOpen />
        Folder
      </button>
      <button
        onClick={() => {
          setTextMode(true)
          setError('')
        }}
      >
        <FileText />
        {text ? 'Edit text' : 'Text'}
      </button>
    </div>
  )
  return (
    <Shell embedded={!!embedded}>
      <section className={'window' + (drag ? ' dragging' : '')} aria-label="Transfer">
        {!embedded && idle && !paired && (
          <div className="modes">
            {[true, false].map((send) => (
              <button
                key={String(send)}
                aria-pressed={sending === send}
                onClick={() => {
                  if (send === sending) return
                  reset()
                  setSending(send)
                  history.replaceState(null, '', send ? '/' : '/receive')
                }}
              >
                {send ? <ArrowUpRight /> : <ArrowDownLeft />}
                {send ? 'Send' : 'Receive'}
              </button>
            ))}
          </div>
        )}
        {idle && sending && (
          <>
            <input
              type="file"
              multiple
              hidden
              ref={picker}
              onChange={(e) => {
                select(e.target.files)
                e.target.value = ''
              }}
            />
            {textMode ? (
              <div className="stack">
                <div className="row">
                  <h1>Send text</h1>
                  <button
                    className="plain"
                    onClick={() => {
                      setTextMode(false)
                      setError('')
                    }}
                  >
                    <Files />
                    Files{files.length ? ' (' + files.length + ')' : ''}
                  </button>
                </div>
                <textarea
                  autoFocus
                  aria-label="Text to send"
                  placeholder="Type or paste a note, link or snippet…"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value)
                    setError('')
                  }}
                />
                {textBytes > 40000 && <small>{textBytes.toLocaleString()} / 48,000 bytes</small>}
              </div>
            ) : (
              <>
                {!files.length ? (
                  <button
                    aria-label="Choose files"
                    className="dropzone"
                    onClick={() => picker.current?.click()}
                  >
                    <Parcel />
                    <span className="headline">Choose files</span>
                    <span className="desktop hint">Drag and drop or paste</span>
                  </button>
                ) : (
                  <>
                    {photo && <Photo file={files[0]} />}
                    <FileQueue
                      files={files}
                      onChange={(next) => {
                        setFiles(next)
                        setError('')
                        if (!next.length) setOptions({})
                      }}
                      options={options}
                      onOptions={setOptions}
                    />
                    {photo && (
                      <ReadPhoto
                        file={files[0]}
                        onText={(s) => {
                          setText(s)
                          setTextMode(true)
                        }}
                      />
                    )}
                  </>
                )}
                {fileActions}
              </>
            )}
            {(textMode || files.length > 0) && (
              <button className="primary" disabled={textMode && !text.trim()} onClick={begin}>
                Get code <ArrowRight />
              </button>
            )}
            {drag && (
              <div className="overlay">
                <ClipboardPaste />
                Drop to add files
              </div>
            )}
          </>
        )}
        {idle && !sending && !paired && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void begin()
            }}
          >
            <CodeField
              label="Transfer code"
              value={input}
              invalid={!!error}
              onChange={(value) => {
                setInput(parse(value) || value)
                setError('')
              }}
            />
            {input.trim() && (
              <button className="primary">
                Join transfer <ArrowDownLeft />
              </button>
            )}
          </form>
        )}
        {idle && !sending && !input.trim() && !embedded && (
          <PhoneInbox
            key={pairID}
            onActive={setPaired}
            onClose={() => {
              setPaired(false)
              setPairID((n) => n + 1)
            }}
          />
        )}
        {!idle && (
          <div className="stack center">
            {phase === 'opening' && (
              <>
                <LoaderCircle className="spin" />
                <h1 role="status">Preparing transfer…</h1>
              </>
            )}
            {phase === 'waiting' &&
              (sending && !negotiating ? (
                <>
                  <h1 role="status">Scan or share this code</h1>

                  <Pair code={room}>
                    <small>
                      Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
                    </small>
                  </Pair>
                  <p className="meta">
                    {name}
                    {zipped && !textMode ? ' · ' + bytes(packed) : ''} · Keep this tab open.
                  </p>
                </>
              ) : (
                <>
                  <LoaderCircle className="spin" />
                  <h1 role="status">{negotiating ? 'Connecting…' : 'Checking code…'}</h1>
                  <p>
                    {negotiating
                      ? 'Keep both tabs open.'
                      : 'Codes work once. Check that the sender is still waiting.'}
                  </p>
                </>
              ))}
            {phase === 'moving' && (
              <>
                <h1 role="status">
                  {progress >= 99 && sending
                    ? 'Confirming receipt…'
                    : (sending ? 'Sending' : 'Receiving') + ' · ' + progress + '%'}
                </h1>
                <progress aria-label="Transfer progress" value={progress} max={100} />
                <p>{name} · Keep both tabs open.</p>
              </>
            )}
            {phase === 'received' && result && (
              <>
                <h1 role="status">
                  {result.text !== undefined ? 'Text received' : 'Ready to save'}
                </h1>
                <ReceivedItem item={result} onSaved={() => setSaved(true)} />
              </>
            )}
            {phase === 'sent' && (
              <>
                <Check className="success" />
                <h1 role="status">Received in the other browser</h1>
                <p>{name}</p>
              </>
            )}
            <button className={phase === 'sent' ? 'primary' : 'plain'} onClick={finish}>
              {busy ? 'Cancel transfer' : sending ? 'Send another' : 'Done'}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </Shell>
  )
}
