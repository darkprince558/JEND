import { TransferMeter } from './TransferMeter'
import { TextLinkIcon } from './TextLinkIcon'
import { DeviceLink } from './DeviceLink'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownLeft,
  Download,
  ArrowRight,
  ArrowUpRight,
  Check,
  Files,
  FolderOpen,
  Images,
  Plus,
  LoaderCircle,
  Camera,
  ScanLine,
} from 'lucide-react'
import { Capture, ReceivedItem, ReadPhoto } from './capture/Media'
import {
  directHelp,
  diskHelp,
  fileSize as bytes,
  memoryLimit,
  receiveOnDisk,
  savePicker,
  sendToDisk,
} from './lib/diskTransfer'
import { Photo, isPhoto } from './capture/Photo'
import { interruptedTransfer, rememberInterruption } from './lib/transferReload'
import { setTransferPath } from './navigation'
import { PhoneInbox } from './capture/PhoneLink'
import { FileQueue } from './FileQueue'
import { Shell, CodeField, Pair } from './Shell'
import { Parcel } from './Parcel'
import './drop.css'
import { JendWebRTC } from './lib/webrtc'
import { makeWebCode, roomInput } from './lib/transferCode'
import { receiveOne, transferWatch, type Incoming } from './lib/incomingTransfer'
import {
  bundle,
  chooseFolder,
  validateSelection,
  droppedFiles,
  type BundleOptions,
} from './lib/bundle'

type Phase = 'idle' | 'opening' | 'waiting' | 'moving' | 'choosing' | 'received' | 'sent' | 'error'
const parse = (s: string) => roomInput(s, '/receive', location.origin)

export function TransferDesk({
  embedded,
  initialCode,
}: {
  embedded?: 'send' | 'receive'
  initialCode?: string
}) {
  const [sending, setSending] = useState(
    embedded ? embedded === 'send' : location.pathname !== '/receive',
  )
  const [phase, setPhase] = useState<Phase>('idle')
  const [room, setRoom] = useState('')
  const [input, setInput] = useState(() => parse(initialCode ?? location.href))
  const [previousCode, setPreviousCode] = useState(initialCode)
  const panel = useRef<HTMLElement>(null)
  const [interruption] = useState(() => (embedded ? undefined : interruptedTransfer(sending)))
  const [textMode, setTextMode] = useState(!!interruption?.textMode)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [result, setResult] = useState<Incoming>()
  const [error, setError] = useState(interruption?.message ?? '')
  const [capture, setCapture] = useState<'camera' | 'scan'>()
  const [paired, setPaired] = useState(false)
  const [pairID, setPairID] = useState(0)
  const [options, setOptions] = useState<BundleOptions>({})
  const [disk, setDisk] = useState<{ size: number; written?: number; choose?: () => void }>()
  const [saved, setSaved] = useState(false)
  const [packed, setPacked] = useState(0)
  const [route, setRoute] = useState('')
  const [meter, setMeter] = useState({ completed: 0, total: 0 })
  const [progress, setProgress] = useState(0)
  const [drag, setDrag] = useState(false)
  const [seconds, setSeconds] = useState(240)
  const [negotiating, setNegotiating] = useState(false)
  const [name, setName] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const rtc = useRef<JendWebRTC | null>(null)
  const stop = useRef<() => void>(() => {})
  const idle = phase === 'idle' || phase === 'error'
  const busy =
    phase === 'opening' || phase === 'waiting' || phase === 'moving' || phase === 'choosing'
  const zipped = files.length > 1 || !!files[0]?.webkitRelativePath
  const photo = files.length === 1 && !zipped && isPhoto(files[0])
  const textBytes = new TextEncoder().encode(text).length
  const canDrop = idle && sending && !capture
  // Terminal handoffs prefill the field. A new command must never interrupt
  // a transfer or silently replace an item the user has yet to save.
  if (initialCode !== previousCode) {
    setPreviousCode(initialCode)
    if (initialCode && embedded === 'receive' && idle) {
      setInput(parse(initialCode))
      setError('')
      setPhase('idle')
    }
  }
  useEffect(() => () => stop.current(), [])
  useEffect(() => {
    if (!embedded) rememberInterruption()
    if (!busy && (phase !== 'received' || saved)) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    const leaving = (event: PageTransitionEvent) => {
      if (event.persisted) return
      // Wait for a committed navigation. A cancelled reload leaves the transfer live.
      if (!embedded && location.pathname === (sending ? '/' : '/receive')) {
        if (sending) rememberInterruption(textMode ? 'text' : 'files')
        else rememberInterruption(phase === 'received' ? 'unsaved' : 'receive')
      }
      stop.current()
    }
    window.addEventListener('beforeunload', guard)
    window.addEventListener('pagehide', leaving)
    return () => {
      window.removeEventListener('beforeunload', guard)
      window.removeEventListener('pagehide', leaving)
    }
  }, [busy, embedded, phase, saved, sending, textMode])
  function reset() {
    stop.current()
    setPhase('idle')
    setError('')
    setResult(undefined)
    setSaved(false)
    setDisk(undefined)
    setProgress(0)
    setDrag(false)
  }
  function select(list: FileList | File[] | null) {
    if (!list?.length) return
    const next = [...files, ...list]
    try {
      validateSelection(next, true)
      if (!files.length) setOptions({})
      setFiles(next)
      setTextMode(false)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read these files.')
    }
  }
  useEffect(() => {
    // Inactive screens stay mounted to preserve drafts and transfers.
    const hidden = () => !panel.current || panel.current.closest('[hidden], [inert]')
    if (!canDrop) {
      const prevent = (e: DragEvent) => {
        if (!hidden() && e.dataTransfer?.types.includes('Files')) e.preventDefault()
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
        hidden() ||
        e.defaultPrevented ||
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
        setTransferPath('/receive')
      } else {
        setTextMode(true)
        setText((old) => (old ? old + '\n' + note : note))
      }
      setError('')
    }
    function over(e: DragEvent) {
      if (hidden()) return
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      setDrag(true)
    }
    function cancelDrag() {
      setDrag(false)
    }
    function leave(e: DragEvent) {
      if (hidden()) return
      if (!e.relatedTarget) setDrag(false)
    }
    function drop(e: DragEvent) {
      if (hidden()) return
      setDrag(false)
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      droppedFiles(e.dataTransfer)
        .then(select)
        .catch((err) => setError(err.message))
    }
    window.addEventListener('paste', paste)
    window.addEventListener('dragover', over)
    if (drag) {
      window.addEventListener('dragend', cancelDrag)
      window.addEventListener('blur', cancelDrag)
      window.addEventListener('pointerdown', cancelDrag)
    }
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('paste', paste)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragend', cancelDrag)
      window.removeEventListener('blur', cancelDrag)
      window.removeEventListener('pointerdown', cancelDrag)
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
    // A reload must never prefill the invite that was just claimed.
    if (!sending && !embedded) setTransferPath('/receive')
    setNegotiating(false)
    setRoom(code)
    setSeconds(240)
    setPhase('opening')
    let file: File | undefined
    if (sending && !textMode) {
      const controller = new AbortController()
      stop.current = () => controller.abort()
      try {
        file = await bundle(files, options, controller.signal, true)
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
    const large = file && file.size > memoryLimit ? file : undefined
    if (large) peer.directOnly = true
    let watch: ReturnType<typeof transferWatch> | undefined
    let stopDisk: (() => void) | undefined
    let stopWatching: (() => void) | undefined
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
      if (!sending) setInput('')
      clearInterval(countdown)
      setNegotiating(true)
      clearTimeout(deadline)
      deadline = setTimeout(
        () =>
          fail(
            peer.directOnly
              ? directHelp
              : 'Devices found, but the connection failed. Try another permitted network.',
          ),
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
      watch?.stop()
      stopWatching?.()
      stopDisk?.()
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
    let lastPaint = 0
    function activity(written: number, total: number) {
      if (!active()) return
      const now = performance.now()
      if (written && written < total && now - lastPaint < 250) return
      lastPaint = now
      clearTimeout(deadline)
      deadline = setTimeout(
        () => fail('Transfer stalled. Check both devices and try again.'),
        120000,
      )
      setDisk({ size: total, written })
      setProgress(Math.min(99, Math.floor((100 * written) / total)))
      setPhase('moving')
    }
    const waitForPicker = () => {
      watch?.stop()
      deadline = setTimeout(() => fail('File selection timed out. Try again.'), 600000)
    }
    const opened = () => {
      setMeter({ completed: 0, total: sending ? (size ?? 0) : 0 })
      setRoute('')
      void peer.route().then((path) => {
        if (active()) setRoute(path)
      })
      clearInterval(countdown)
      clearTimeout(deadline)
      if (large) waitForPicker()
      else watch = transferWatch(fail)
      setPhase('moving')
    }
    if (sending) {
      peer.onError = fail
      peer.onDataChannelClose = () =>
        fail('Delivery unconfirmed. Check the other device before getting a new code.')
      peer.onMessageReceived = (data) => {
        if (!active() || typeof data !== 'string') return
        try {
          const ack = JSON.parse(data)
          if (watch?.waiting() && ack.type === 'received' && ack.size === size) {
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
          } else if (large) {
            stopWatching = peer.watchDirectRoute(() => fail(directHelp))
            setDisk({ size: large.size })
            stopDisk = sendToDisk(
              peer,
              large,
              activity,
              () => {
                if (!active()) return
                stop.current()
                setPhase('sent')
              },
              fail,
            )
          } else if (file) {
            await peer.sendFile(
              file,
              (n, completed) => {
                if (!active()) return
                setMeter({ completed, total: size ?? 0 })
                setProgress(n)
              },
              undefined,
              watch?.activity,
            )
          }
          if (active()) watch?.awaitReceipt()
        } catch {
          fail('Sending stopped. Check the other device before getting a new code.')
        }
      }
    } else {
      peer.onDataChannelOpen = opened
      receiveOne(
        peer,
        (label, n, completed, total) => {
          setMeter({ completed, total })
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
        undefined,
        (offer) => {
          waitForPicker()
          peer.onError = fail
          const pick = savePicker()
          if (!pick) {
            peer.sendData(JSON.stringify({ type: 'disk-declined' }))
            return fail(diskHelp)
          }
          stopWatching = peer.watchDirectRoute(() => fail(directHelp))
          const sink = receiveOnDisk(
            peer,
            offer,
            activity,
            (target) => {
              if (!active()) return
              stop.current()
              setName(target)
              setSaved(true)
              setPhase('received')
            },
            fail,
          )
          stopDisk = sink.stop
          void peer
            .isDirect()
            .then((direct) => {
              if (!active()) return
              if (!direct) return fail(directHelp)
              setName(offer.name)
              setDisk({ size: offer.size, choose: () => void sink.choose(pick) })
              setPhase('choosing')
            })
            .catch(() => fail(directHelp))
        },
        () => watch?.activity(),
      )
      peer.onDataChannelClose = () => fail('Connection lost. Ask the sender for a new code.')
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
        if (!embedded) setTransferPath('/receive')
      } else if (textMode) {
        setText('')
        setTextMode(false)
      } else setFiles([])
    }
  }
  if (capture)
    return (
      <Shell embedded={!!embedded}>
        <section ref={panel} className="window">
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
      <input
        ref={gallery}
        type="file"
        aria-label="Photo library"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          select(e.target.files)
          e.target.value = ''
        }}
      />
      <button
        aria-label="Upload photo"
        title="Upload photo"
        onClick={() => gallery.current?.click()}
      >
        <Images />
        Photos
      </button>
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
        title="Text or link"
        onClick={() => {
          setTextMode(true)
          setError('')
        }}
      >
        <TextLinkIcon />
        {text ? 'Edit text' : 'Text'}
      </button>
    </div>
  )
  return (
    <Shell embedded={!!embedded}>
      <section ref={panel} className={'window' + (drag ? ' dragging' : '')} aria-label="Transfer">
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
                  setTransferPath(send ? '/' : '/receive')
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
                  <h1>Send text or a link</h1>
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
                {files.length === 1 && files[0].size > memoryLimit ? (
                  <small>
                    Receive in desktop Chrome or Edge over a direct connection. For resume, use the
                    JEND CLI.
                  </small>
                ) : (
                  fileActions
                )}
              </>
            )}
            {(textMode || files.length > 0) && (
              <button className="primary" disabled={textMode && !text.trim()} onClick={begin}>
                Get code <ArrowRight />
              </button>
            )}
            {drag && (
              <div className="overlay drop-target" role="status">
                <Parcel />
                <span className="headline">Drop to add files</span>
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
              invalid={!!error && !!input.trim()}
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
                  <DeviceLink state="pairing" />
                  <h1 role="status">{negotiating ? 'Connecting…' : 'Checking code…'}</h1>
                  <p>
                    {negotiating
                      ? 'Keep both tabs open.'
                      : 'Codes work once. Check that the sender is still waiting.'}
                  </p>
                </>
              ))}
            {phase === 'choosing' && disk && (
              <>
                <h1>Save large file</h1>
                <p>
                  {name} · {bytes(disk.size)}
                </p>
                <button className="primary" onClick={disk.choose}>
                  <Download /> Choose where to save
                </button>
                <small>
                  Keep both tabs open. Interrupted transfers restart from the beginning.
                </small>
              </>
            )}
            {phase === 'moving' && disk && disk.written === undefined && (
              <>
                <DeviceLink state="connected" />
                <h1 role="status">Waiting for a save location…</h1>
                <p>
                  {name} · {bytes(disk.size)}
                </p>
              </>
            )}
            {phase === 'moving' && (!disk || disk.written !== undefined) && (
              <>
                <DeviceLink state={sending ? 'sending' : 'receiving'} />
                <h1 role="status">
                  {progress >= 99 && sending && !disk
                    ? 'Confirming receipt…'
                    : (sending ? 'Sending' : 'Receiving') + ' · ' + progress + '%'}
                </h1>
                <TransferMeter
                  label="Transfer progress"
                  percent={progress}
                  route={route}
                  total={disk?.size ?? meter.total}
                  completed={disk?.written ?? meter.completed}
                />
                <p>{name} · Keep both tabs open.</p>
              </>
            )}
            {phase === 'received' && !result && saved && (
              <>
                <Check className="success" />
                <h1 role="status">File saved</h1>
                <p>{name}</p>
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
                <h1 role="status">
                  {disk ? 'Saved on the other device' : 'Received in the other browser'}
                </h1>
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
