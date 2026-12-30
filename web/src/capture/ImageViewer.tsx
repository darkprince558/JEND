import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Download, Minus, Plus, Scan, X } from 'lucide-react'
import { saveIncoming } from '../lib/incomingTransfer'

type Point = { x: number; y: number }
type View = Point & { scale: number }
type Props = {
  file: File
  url: string
  width: number
  height: number
  close: () => void
  saved?: () => void
}
const initial = { x: 0, y: 0, scale: 1 }

function gesture(points: Map<number, Point>) {
  const [a, b] = points.values()
  return b
    ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) }
    : { ...a, distance: 0 }
}

export function ImageViewer({ file, url, width, height, close, saved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const points = useRef(new Map<number, Point>())
  const [view, setView] = useState<View>(initial)
  const [fit, setFit] = useState(1)
  const [drag, setDrag] = useState(false)
  const tap = useRef<{ time: number; point: Point } | undefined>(undefined)
  const start = useRef<Point | undefined>(undefined)
  const max = Math.max(8, 1 / fit)

  useLayoutEffect(() => {
    const el = dialog.current!
    const area = frame.current!
    el.showModal()
    el.focus()
    const observer = new ResizeObserver(() => {
      if (!area.clientWidth || !area.clientHeight) return
      setFit(Math.min(area.clientWidth / width, area.clientHeight / height))
      setView(initial)
    })
    observer.observe(area)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = area.getBoundingClientRect()
      zoom(
        Math.exp(-Math.sign(event.deltaY) * 0.18),
        event.clientX - box.left - box.width / 2,
        event.clientY - box.top - box.height / 2,
      )
    }
    area.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      area.removeEventListener('wheel', wheel)
      el.close()
    }

    // Wheel gestures use the current viewport even while resizing.
    function zoom(factor: number, x: number, y: number) {
      const currentFit = Math.min(area.clientWidth / width, area.clientHeight / height)
      setView((old) => transform(old, factor, { x, y }, { x, y }, currentFit, width, height, area))
    }
  }, [width, height])

  function change(factor: number, from: Point = initial, to: Point = from) {
    const area = frame.current
    if (area) setView((old) => transform(old, factor, from, to, fit, width, height, area))
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 }
  }
  function press(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = point(e)
    points.current.set(e.pointerId, p)
    start.current = points.current.size === 1 ? p : undefined
    if (!start.current) tap.current = undefined
    setDrag(true)
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const active = points.current
    if (!active.has(e.pointerId)) return
    const before = gesture(active)
    const p = point(e)
    active.set(e.pointerId, p)
    const after = gesture(active)
    if (start.current && Math.hypot(start.current.x - p.x, start.current.y - p.y) > 6)
      start.current = undefined
    change(before.distance ? after.distance / before.distance : 1, before, after)
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    if (!points.current.delete(e.pointerId)) return
    if (!points.current.size) setDrag(false)
    const p = point(e)
    if (e.type === 'pointerup' && start.current) {
      const last = tap.current
      if (
        last &&
        e.timeStamp - last.time < 350 &&
        Math.hypot(p.x - last.point.x, p.y - last.point.y) < 30
      ) {
        if (view.scale > 1) setView(initial)
        else change(Math.max(2, 1 / fit), p)
        tap.current = undefined
      } else tap.current = { point: p, time: e.timeStamp }
    }
    start.current = undefined
  }

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className="image-viewer"
      aria-label="Image viewer"
      onCancel={close}
      onKeyDown={(e) => {
        if (e.key === '+' || e.key === '=') change(1.35)
        else if (e.key === '-') change(1 / 1.35)
        else if (e.key === '0') setView(initial)
        else if (e.key.startsWith('Arrow'))
          change(1, initial, {
            x: e.key === 'ArrowLeft' ? 70 : e.key === 'ArrowRight' ? -70 : 0,
            y: e.key === 'ArrowUp' ? 70 : e.key === 'ArrowDown' ? -70 : 0,
          })
        else return
        e.preventDefault()
      }}
    >
      <header>
        <div>
          <bdi>{file.name}</bdi>
          <small>
            {width.toLocaleString()} × {height.toLocaleString()} px
          </small>
        </div>
        {saved && (
          <button
            type="button"
            aria-label="Save full image"
            onClick={() => {
              saveIncoming({ name: file.name, blob: file })
              saved()
            }}
          >
            <Download />
          </button>
        )}
        <button type="button" aria-label="Close image" onClick={close}>
          <X />
        </button>
      </header>
      <div
        className="viewer-frame"
        data-dragging={drag}
        ref={frame}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        <img
          src={url}
          draggable={false}
          alt={file.name}
          style={{
            width: width * fit,
            height: height * fit,
            transform: 'translate3d(' + view.x + 'px,' + view.y + 'px,0) scale(' + view.scale + ')',
          }}
        />
      </div>
      <footer>
        <button
          type="button"
          aria-label="Zoom out"
          disabled={view.scale <= 1}
          onClick={() => change(1 / 1.4)}
        >
          <Minus />
        </button>
        <output aria-label="Zoom">{Math.round(view.scale * fit * 100)}%</output>
        <button
          type="button"
          aria-label="Zoom in"
          disabled={view.scale >= max}
          onClick={() => change(1.4)}
        >
          <Plus />
        </button>
        <button type="button" aria-label="Fit image" onClick={() => setView(initial)}>
          <Scan />
          Fit
        </button>
        {fit < 1 && (
          <button
            type="button"
            aria-label="Actual size"
            onClick={() => change(1 / (view.scale * fit))}
          >
            1:1
          </button>
        )}
      </footer>
    </dialog>
  )
}

// Scale around the cursor or pinch midpoint. Clamp each axis to the image edges.
function transform(
  old: View,
  factor: number,
  from: Point,
  to: Point,
  fit: number,
  width: number,
  height: number,
  area: HTMLElement,
) {
  const scale = Math.min(Math.max(8, 1 / fit), Math.max(1, old.scale * factor))
  const axis = (key: 'x' | 'y', pixels: number, viewport: number) => {
    const bound = Math.max(0, (pixels * fit * scale - viewport) / 2)
    return Math.min(bound, Math.max(-bound, to[key] + ((old[key] - from[key]) * scale) / old.scale))
  }
  return { scale, x: axis('x', width, area.clientWidth), y: axis('y', height, area.clientHeight) }
}
