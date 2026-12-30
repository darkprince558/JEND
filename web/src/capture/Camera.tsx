import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Camera as CameraIcon, Image, LoaderCircle, ScanLine, SwitchCamera, X } from 'lucide-react'
import './camera.css'

type CameraProps = {
  onCapture: (file: File) => void
  onClose: () => void
  onScan?: () => void
  documentMode?: boolean
}

type Facing = 'environment' | 'user'
type View = 'opening' | 'ready' | 'unavailable' | 'paused'

function stop(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => track.stop())
}

// The browser applies device orientation to the video surface. Use its
// intrinsic size, independent of screen rotation, CSS and the selfie mirror.
async function snapshot(video: HTMLVideoElement): Promise<File> {
  const { videoWidth: w, videoHeight: h } = video
  if (!w || !h || video.readyState < 2) throw Error()
  const scale = Math.min(1, 3264 / Math.max(w, h), Math.sqrt(8_000_000 / (w * h)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  try {
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw Error()
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.94),
    )
    if (!blob || !blob.size) throw Error()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    return new File([blob], 'Photo-' + stamp + '.jpg', { type: 'image/jpeg' })
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function Camera({ onCapture, onClose, onScan, documentMode }: CameraProps) {
  const [lens, setLens] = useState<{ facing: Facing; device?: string }>({ facing: 'environment' })
  const [aspect, setAspect] = useState(1)
  const [view, setView] = useState<View>('opening')
  const [selfie, setSelfie] = useState(false)
  const [otherLens, setOtherLens] = useState<typeof lens>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const native = useRef<HTMLInputElement>(null)
  const active = useRef(false)

  useEffect(() => {
    const player = video.current!
    let stream: MediaStream | undefined
    let disposed = false
    let timeout: ReturnType<typeof setTimeout>
    active.current = true

    function release() {
      clearTimeout(timeout)
      stop(stream)
      player.srcObject = null
    }
    function fallback() {
      if (disposed) return
      disposed = true
      release()
      setView('unavailable')
    }

    // Navigation can hide this screen without unmounting it. Release the
    // camera even if permission is still pending, and require an explicit
    // tap to restart so returning to a draft never activates the camera.
    const panels = Array.from(
      document.querySelectorAll('[role="tabpanel"], [data-jend-page]'),
    ).filter((panel) => panel.contains(player))
    function pauseIfHidden() {
      if (disposed || !panels.some((panel) => panel.matches('[hidden], [inert]'))) return
      disposed = true
      release()
      setView('paused')
    }
    const visibility = new MutationObserver(pauseIfHidden)
    for (const panel of panels) {
      visibility.observe(panel, { attributeFilter: ['hidden', 'inert'] })
    }

    async function open() {
      pauseIfHidden()
      if (disposed) return
      if (!navigator.mediaDevices?.getUserMedia) return fallback()
      try {
        const next = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(lens.device
              ? { deviceId: { exact: lens.device } }
              : { facingMode: { ideal: lens.facing } }),
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          },
          audio: false,
        })
        if (disposed) {
          stop(next)
          return
        }
        stream = next
        const track = next.getVideoTracks()[0]
        track.addEventListener('ended', fallback, { once: true })
        const settings = track.getSettings?.()
        const front = (settings?.facingMode || lens.facing) === 'user'
        setSelfie(front)
        player.muted = true
        player.srcObject = next
        timeout = setTimeout(fallback, 8000)
        await player.play()
        if (disposed) return
        clearTimeout(timeout)
        resize()
        setView('ready')
        navigator.mediaDevices
          .enumerateDevices?.()
          .then((devices) => {
            if (disposed) return
            const cameras = devices.filter((item) => item.kind === 'videoinput')
            if (cameras.length < 2) return
            // Desktop webcams may have device IDs but no facing direction.
            const index = cameras.findIndex((item) => item.deviceId === settings?.deviceId)
            const device =
              !settings?.facingMode && index >= 0
                ? cameras[(index + 1) % cameras.length].deviceId
                : undefined
            setOtherLens({
              facing: device ? 'environment' : front ? 'environment' : 'user',
              device,
            })
          })
          .catch(() => {})
      } catch {
        fallback()
      }
    }
    // Do not request hardware for a mount discarded by React StrictMode.
    queueMicrotask(open)
    function resize() {
      if (player.videoHeight) setAspect(player.videoWidth / player.videoHeight)
    }
    player.addEventListener('resize', resize)
    window.addEventListener('pagehide', fallback)
    return () => {
      disposed = true
      active.current = false
      visibility.disconnect()
      player.removeEventListener('resize', resize)
      window.removeEventListener('pagehide', fallback)
      release()
    }
  }, [lens])

  async function capture() {
    if (!video.current || busy || view !== 'ready') return
    setBusy(true)
    setError('')
    try {
      const file = await snapshot(video.current)
      if (active.current) onCapture(file)
    } catch {
      if (active.current) setError('Couldn’t take that photo. Try again or choose a photo.')
    } finally {
      if (active.current) setBusy(false)
    }
  }
  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.size || (file.type && !file.type.startsWith('image/'))) {
      setError('Choose a photo.')
      return
    }
    setError('')
    onCapture(file)
  }
  const unavailable = view === 'unavailable' || view === 'paused'
  const canTakePhoto = 'capture' in document.createElement('input')
  return (
    <div className="capture-camera">
      <input
        ref={gallery}
        aria-label="Photo library"
        type="file"
        accept="image/*"
        hidden
        onChange={choose}
      />
      <input
        ref={native}
        aria-label="Device photo"
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={choose}
      />
      <div className="camera-top">
        {documentMode && (
          <strong className="scan-label">
            <ScanLine />
            <span>Scan document</span>
          </strong>
        )}
        {onScan && !documentMode && (
          <button
            type="button"
            className="plain"
            aria-label="Scan document"
            title="Scan document"
            disabled={busy}
            onClick={onScan}
          >
            <ScanLine />
            <span>Scan document</span>
          </button>
        )}
        <button type="button" aria-label="Close camera" title="Close camera" onClick={onClose}>
          <X />
        </button>
      </div>
      <div className="camera-preview" hidden={unavailable}>
        <video
          aria-label="Live camera"
          ref={video}
          autoPlay
          playsInline
          muted
          className={selfie ? 'mirror' : ''}
        />
        {documentMode && view === 'ready' && (
          <svg className="camera-corners" aria-hidden="true" viewBox={`0 0 ${aspect * 100} 100`}>
            {[0, 1].flatMap((x) =>
              [0, 1].map((y) => (
                <path
                  key={x + '-' + y}
                  d="M0 6V0H6"
                  vectorEffect="non-scaling-stroke"
                  transform={`translate(${(x ? 0.94 : 0.06) * aspect * 100} ${y ? 94 : 6}) scale(${x ? -1 : 1} ${y ? -1 : 1})`}
                />
              )),
            )}
          </svg>
        )}
        {view === 'opening' && (
          <span role="status">
            <LoaderCircle className="spin" />
            Opening camera…
          </span>
        )}
      </div>
      {unavailable ? (
        <div className="stack center">
          {view === 'paused' ? (
            <button
              type="button"
              className="primary"
              onClick={() => {
                setView('opening')
                setOtherLens(undefined)
                setLens({ ...lens })
              }}
            >
              <CameraIcon />
              Resume camera
            </button>
          ) : (
            <p role="status">Live camera unavailable.</p>
          )}
          {view !== 'paused' && canTakePhoto && (
            <button type="button" className="primary" onClick={() => native.current?.click()}>
              <CameraIcon />
              Use device camera
            </button>
          )}
          <button
            type="button"
            className={canTakePhoto || view === 'paused' ? 'secondary' : 'primary'}
            onClick={() => gallery.current?.click()}
          >
            <Image />
            Choose photo
          </button>
        </div>
      ) : (
        <div className="camera-controls">
          <button
            type="button"
            aria-label="Choose photo"
            title="Choose photo"
            disabled={busy}
            onClick={() => gallery.current?.click()}
          >
            <Image />
          </button>
          <button
            type="button"
            className="shutter"
            aria-label="Take photo"
            title="Take photo"
            disabled={view !== 'ready' || busy}
            onClick={capture}
          >
            {busy && <LoaderCircle className="spin" />}
          </button>
          {otherLens && (
            <button
              type="button"
              aria-label="Switch camera"
              title="Switch camera"
              disabled={busy || view !== 'ready'}
              onClick={() => {
                setView('opening')
                setError('')
                setLens(otherLens)
                setOtherLens(undefined)
              }}
            >
              <SwitchCamera />
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
