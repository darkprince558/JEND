import { useEffect, useRef, useState } from 'react'
import { ScanText, X } from 'lucide-react'
import qr from 'jsqr/dist/jsQR.js?url'
import engine from 'tesseract.js-core/tesseract-core-lstm.js?url'
import wasm from 'tesseract.js-core/tesseract-core-lstm.wasm?url'
import english from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url'
// Keep the worker same-origin (a data URL would block its own WASM fetch).
import reader from './readPhoto.js?url&no-inline'
import { imageType, isPhoto } from './Photo'
import './extract.css'

const absolute = (url: string) => new URL(url, document.baseURI).href

function decode(data: object, signal: AbortSignal, report: (n: number) => void) {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) throw Error('Cancelled.')
    const worker = new Worker(reader)
    const stop = () => {
      worker.terminate()
      signal.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      stop()
      reject(Error('Scan stopped.'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    worker.onerror = cancel
    worker.onmessage = ({ data }) => {
      if (data.failed) return cancel()
      if (typeof data.percent === 'number') return report(Math.round(data.percent))
      stop()
      resolve(data.text)
    }
    worker.postMessage(data)
  })
}

type Detector = new (options?: { formats: string[] }) => {
  detect(image: HTMLCanvasElement): Promise<{ rawValue: string }[]>
}

async function nativeRead(image: HTMLCanvasElement, kind: 'BarcodeDetector' | 'TextDetector') {
  const Detector = (window as Window & Partial<Record<typeof kind, Detector>>)[kind]
  if (!Detector) return ''
  try {
    const detector = new Detector(kind === 'BarcodeDetector' ? { formats: ['qr_code'] } : undefined)
    // Some browsers spend seconds initializing a detector on its first use.
    const results = await Promise.race([
      detector.detect(image),
      new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 300)),
    ])
    return results
      .map((line) => line.rawValue)
      .join('\n')
      .trim()
  } catch {
    return ''
  }
}

async function scan(file: File, signal: AbortSignal, report: (n: number) => void) {
  const type = await imageType(file)
  if (!type) throw Error('Unsupported image.')
  const url = URL.createObjectURL(file.slice(0, file.size, type))
  const image = new Image()
  const canvas = document.createElement('canvas')
  try {
    image.src = url
    await image.decode()
    if (signal.aborted) throw Error('Cancelled.')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    function draw(limit: number) {
      const ratio = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    }
    draw(1280)
    const code =
      (await decode(
        {
          qr: absolute(qr),
          image: ctx.getImageData(0, 0, canvas.width, canvas.height),
        },
        signal,
        report,
      )) || (await nativeRead(canvas, 'BarcodeDetector'))
    if (code) return code
    if (signal.aborted) throw Error('Cancelled.')
    draw(2048)
    const text = await nativeRead(canvas, 'TextDetector')
    if (text) return text
    if (signal.aborted) throw Error('Cancelled.')
    // No CDN, upload, or persistent photo cache. Load the local English
    // model and OCR engine only after the faster QR/native passes miss.
    const [response, png, { gunzipSync }] = await Promise.all([
      fetch(english, { signal }),
      new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(Error('No image.')))),
      ),
      import('fflate'),
    ])
    if (!response.ok) throw Error('Missing model.')
    const bytes = new Uint8Array(await response.arrayBuffer())
    const model = bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes
    return await decode(
      { engine: absolute(engine), wasm: absolute(wasm), image: png, model },
      signal,
      report,
    )
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}

export function Extract({ file, onText }: { file: File; onText: (text: string) => void }) {
  const active = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  useEffect(
    () => () => {
      active.current?.abort()
    },
    [file],
  )
  if (!isPhoto(file)) return null

  async function start() {
    const job = new AbortController()
    active.current = job
    setError('')
    setProgress(0)
    const timeout = setTimeout(() => job.abort('timeout'), 45000)
    try {
      const text = await scan(file, job.signal, setProgress)
      if (!job.signal.aborted) {
        if (text.trim()) onText(text)
        else setError('No text or QR found. Try a closer photo.')
      }
    } catch {
      if (!job.signal.aborted || job.signal.reason === 'timeout')
        setError('Couldn’t scan this photo. Try again with a clear image.')
    } finally {
      clearTimeout(timeout)
      if (active.current === job) {
        active.current = null
        setProgress(undefined)
      }
    }
  }
  return (
    <div className="extract">
      {progress === undefined ? (
        <button type="button" className="plain" onClick={start}>
          <ScanText />
          Scan text &amp; QR
        </button>
      ) : (
        <button
          type="button"
          className="plain"
          onClick={() => active.current?.abort()}
          aria-label="Cancel scan"
        >
          <span role="status">Scanning{progress > 0 ? ' ' + progress + '%' : '…'}</span>
          <X />
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
