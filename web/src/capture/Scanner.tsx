import { stripJPEG } from '../lib/cleanImage'
import { markFreshScan } from '../lib/metadata'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  LoaderCircle,
  Maximize,
  RotateCw,
  ScanLine,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { Camera } from './Camera'
import {
  detectPage,
  frame,
  scanPDF,
  straighten,
  validCrop,
  type Corners,
  type Page,
  type Point,
} from './document'
import './scanner.css'

type Draft = { file: File; corners: Corners; turn: number; enhance: boolean }
type Props = { onDone: (file: File) => void; onClose: () => void }
const labels = ['Top left', 'Top right', 'Bottom right', 'Bottom left']
const clamp = (n: number) => Math.min(1, Math.max(0, n))

async function photo(file: File, turn: number) {
  const img = new Image()
  const url = URL.createObjectURL(file)
  try {
    img.src = url
    await img.decode()
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.round(img.naturalWidth * scale),
      height = Math.round(img.naturalHeight * scale)
    if (width < 2 || height < 2) throw Error()
    const canvas = document.createElement('canvas')
    canvas.width = turn % 2 ? height : width
    canvas.height = turn % 2 ? width : height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((turn * Math.PI) / 2)
    ctx.drawImage(img, -width / 2, -height / 2, width, height)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
    canvas.width = 0
    return data
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function encode(image: ImageData, draft: Draft): Promise<Page> {
  const fixed = straighten(image, draft.corners, draft.enhance)
  const canvas = document.createElement('canvas')
  canvas.width = fixed.width
  canvas.height = fixed.height
  try {
    canvas.getContext('2d')!.putImageData(fixed, 0, 0)
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92),
    )
    if (!jpeg || jpeg.type !== 'image/jpeg') throw Error()
    return { jpeg: await stripJPEG(jpeg), width: fixed.width, height: fixed.height }
  } finally {
    canvas.width = 0
  }
}

function Crop({
  image,
  draft,
  onCorners,
}: {
  image: ImageData
  draft: Draft
  onCorners: (corners: Corners) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ x: number; y: number; point: Point; id: number } | undefined>(undefined)
  const corners = draft.corners
  useEffect(() => {
    ref.current!.getContext('2d')!.putImageData(image, 0, 0)
  }, [image])
  function move(index: number, x: number, y: number) {
    const next = [...corners] as Corners
    next[index] = { x: clamp(x), y: clamp(y) }
    if (validCrop(next)) onCorners(next)
  }
  const outline = corners.map(({ x, y }) => 100 * x + ',' + 100 * y).join(' ')
  return (
    <div className="scan-preview">
      <canvas
        ref={ref}
        width={image.width}
        height={image.height}
        style={{ filter: draft.enhance ? 'contrast(1.28) brightness(1.01)' : 'none' }}
        aria-label="Document preview"
      />
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path fill="#120a3690" fillRule="evenodd" d={'M0 0H100V100H0Z M' + outline + 'Z'} />
        <polygon
          fill="none"
          stroke="#7347ff"
          strokeWidth="3"
          points={outline}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {corners.map((point, i) => (
        <button
          key={i}
          className="scan-point"
          aria-label={labels[i] + ' corner'}
          title={labels[i] + ' corner'}
          aria-describedby="scan-adjust"
          style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { x: e.clientX, y: e.clientY, point, id: e.pointerId }
          }}
          onPointerMove={(e) => {
            const start = drag.current
            if (start?.id !== e.pointerId) return
            const box = ref.current!.getBoundingClientRect()
            move(
              i,
              start.point.x + (e.clientX - start.x) / box.width,
              start.point.y + (e.clientY - start.y) / box.height,
            )
          }}
          onLostPointerCapture={() => {
            drag.current = undefined
          }}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 0.05 : 0.005
            const x = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
            const y = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
            if (x || y) {
              e.preventDefault()
              move(i, point.x + x, point.y + y)
            }
          }}
        />
      ))}
      <span id="scan-adjust" className="sr-only">
        Drag or use the arrow keys to adjust the crop.
      </span>
    </div>
  )
}

export function Scanner({ onDone, onClose }: Props) {
  const [pages, setPages] = useState<Draft[]>([])
  const [index, setIndex] = useState(0)
  const [image, setImage] = useState<ImageData>()
  const [camera, setCamera] = useState(true)
  const [pdf, setPdf] = useState(true)
  const [automatic, setAutomatic] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const page = pages[index]
  function update(changes: Partial<Draft>) {
    setPages(pages.map((p, i) => (i === index ? { ...p, ...changes } : p)))
  }
  async function load(list: Draft[], at: number, auto = false) {
    setCamera(false)
    setBusy('Reading photo…')
    setError('')
    try {
      const data = await photo(list[at].file, list[at].turn)
      if (auto) {
        const detected = detectPage(data)
        // Retain a stable live outline if the full resolution pass misses.
        if (detected.some(({ x, y }) => x > 0 && x < 1 && y > 0 && y < 1))
          list[at].corners = detected
      }
      setPages(list)
      setIndex(at)
      setImage(data)
    } catch {
      setCamera(!pages.length)
      setError('Could not read the image. Try a JPEG or PNG.')
    } finally {
      setBusy('')
    }
  }
  function rotate() {
    const [a, b, c, d] = page.corners
    const corners = [d, a, b, c].map(({ x, y }) => ({ x: 1 - y, y: x })) as Corners
    const rotated = { ...page, turn: (page.turn + 1) % 4, corners }
    void load(
      pages.map((p, i) => (i === index ? rotated : p)),
      index,
    )
  }
  function remove() {
    if (pages.length === 1) {
      setPages([])
      setImage(undefined)
      setCamera(true)
      return
    }
    void load(
      pages.filter((_, i) => i !== index),
      Math.min(index, pages.length - 2),
    )
  }
  async function finish() {
    if (!image) return
    setBusy('Preparing scan…')
    setError('')
    try {
      const scanned: Page[] = []
      // Render one page at a time to keep decoded memory bounded on phones.
      for (const [i, draft] of pages.entries()) {
        if (pages.length > 1) setBusy('Preparing page ' + (i + 1) + ' of ' + pages.length + '…')
        const data = i === index ? image : await photo(draft.file, draft.turn)
        scanned.push(await encode(data, draft))
      }
      const document = pdf || scanned.length > 1
      const output = document ? scanPDF(scanned) : scanned[0].jpeg
      onDone(
        markFreshScan(
          new File([output], 'Scan-' + Date.now() + (document ? '.pdf' : '.jpg'), {
            type: output.type,
          }),
        ),
      )
    } catch {
      setError('Could not export this scan. Try fewer pages.')
    } finally {
      setBusy('')
    }
  }
  if (busy)
    return (
      <div className="stack center">
        <LoaderCircle className="spin" />
        <p role="status">{busy}</p>
      </div>
    )
  if (camera || !image)
    return (
      <>
        <Camera
          documentMode={{ auto: automatic, toggle: () => setAutomatic(!automatic) }}
          onClose={() => (pages.length ? setCamera(false) : onClose())}
          onCapture={(file, corners) =>
            void load(
              [...pages, { file, turn: 0, corners: corners ?? frame(), enhance: true }],
              pages.length,
              true,
            )
          }
        />
        {error && <p role="alert">{error}</p>}
      </>
    )
  return (
    <div className="scan-editor stack">
      <div className="row">
        <button
          className="plain"
          aria-label="Close scanner"
          title="Close scanner"
          onClick={onClose}
        >
          <X />
        </button>
        {pages.length > 1 ? (
          <div className="scan-pages">
            <button
              className="plain"
              disabled={index === 0}
              onClick={() => void load(pages, index - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft />
            </button>
            <span role="status">
              {index + 1} / {pages.length}
            </span>
            <button
              className="plain"
              disabled={index === pages.length - 1}
              onClick={() => void load(pages, index + 1)}
              aria-label="Next page"
            >
              <ChevronRight />
            </button>
          </div>
        ) : (
          <div className="scan-format">
            {['JPG', 'PDF'].map((name, i) => (
              <button key={name} aria-pressed={pdf === !!i} onClick={() => setPdf(!!i)}>
                {name}
              </button>
            ))}
          </div>
        )}
        <button className="plain" aria-label="Delete page" title="Delete page" onClick={remove}>
          <Trash2 />
        </button>
      </div>
      <Crop draft={page} image={image} onCorners={(corners) => update({ corners })} />
      <div className="scan-tools">
        <button
          aria-label="Detect edges"
          title="Detect edges"
          onClick={() => update({ corners: detectPage(image) })}
        >
          <ScanLine />
        </button>
        <button
          aria-label="Use full image"
          title="Use full image"
          onClick={() => update({ corners: frame() })}
        >
          <Maximize />
        </button>
        <button aria-label="Rotate" title="Rotate" onClick={rotate}>
          <RotateCw />
        </button>
        <button
          aria-label="Enhance contrast"
          title="Enhance contrast"
          aria-pressed={page.enhance}
          onClick={() => update({ enhance: !page.enhance })}
        >
          <Sun />
        </button>
      </div>
      <div className="actions">
        <button
          className="secondary"
          onClick={() => {
            setError('')
            setCamera(true)
          }}
        >
          <FilePlus2 />
          Add page
        </button>
        <button className="primary" onClick={finish}>
          {pages.length > 1 || pdf ? 'Use PDF' : 'Use JPG'}
          <ArrowRight />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
