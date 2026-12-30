import { useEffect, useRef, useState } from 'react'
import { ImageViewer } from './ImageViewer'
import { Check, Copy, LoaderCircle, Maximize2 } from 'lucide-react'
import './photo.css'

const rasterName = /\.(avif|gif|heic|heif|jpe?g|png|webp)$/i
const rasterType = /^image\/(avif|gif|heic|heif|jpe?g|png|webp)$/i

// File transfers may lose the MIME type. This is a quick filter only.
// eslint-disable-next-line react-refresh/only-export-components
export function isPhoto(file: File) {
  return (
    file.size > 0 &&
    file.size <= 32 * 1024 * 1024 &&
    (rasterType.test(file.type) ||
      ((!file.type || file.type === 'application/octet-stream') && rasterName.test(file.name)))
  )
}

// A filename and a sender-supplied type are not enough to create a preview.
// Only expose a typed raster Blob URL, including when dragging off the page.
// eslint-disable-next-line react-refresh/only-export-components
export async function imageType(file: File) {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const head = String.fromCharCode(...bytes)
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(head)) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  const brand = head.slice(4, 12)
  if (/^ftyp(heic|heix|hevc|hevx)$/.test(brand)) return 'image/heic'
  if (/^ftyp(mif1|msf1)$/.test(brand)) return 'image/heif'
  if (/^ftyp(avif|avis)$/.test(brand)) return 'image/avif'
  return ''
}

function clipboardPNG(image: HTMLImageElement): Promise<Blob> {
  // Leave the original untouched. Bound the decoded canvas on phones, but
  // keep ordinary screenshots at their native resolution for small text.
  return new Promise((resolve, reject) => {
    const w = image.naturalWidth,
      h = image.naturalHeight
    const scale = Math.min(1, 4096 / Math.max(w, h), Math.sqrt(12_000_000 / (w * h)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return reject(Error('No canvas'))
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    canvas.toBlob((blob) => {
      canvas.width = canvas.height = 0
      if (blob) resolve(blob)
      else reject(Error('Cannot copy image'))
    }, 'image/png')
  })
}

type PhotoProps = { file: File; copy?: boolean; onCopied?: () => void }
type Preview = { source: File; url: string; image: File; width: number; height: number }

export function Photo({ file, copy = false, onCopied }: PhotoProps) {
  const [expanded, expand] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const [feedback, setFeedback] = useState<'copying' | 'copied' | 'failed'>()
  const image = useRef<HTMLImageElement>(null)

  useEffect(() => {
    if (!isPhoto(file)) return
    let url = ''
    let active = true
    async function prepare() {
      const type = await imageType(file)
      if (!type || !active) return
      const suffix = type.slice(6)
      const name = file.name.replace(rasterName, '') + '.' + suffix
      const image = new File([file], name, { type })
      url = URL.createObjectURL(image)
      const probe = new Image()
      probe.src = url
      await probe.decode()
      if (!active || !probe.naturalWidth || probe.naturalWidth * probe.naturalHeight > 52_000_000)
        return
      setPreview({
        source: file,
        url,
        image,
        width: probe.naturalWidth,
        height: probe.naturalHeight,
      })
      setFeedback(undefined)
    }
    // A browser without a decoder for this format can still save the file.
    void prepare().catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])

  useEffect(() => {
    if (feedback !== 'copied') return
    const timer = setTimeout(() => setFeedback(undefined), 2200)
    return () => clearTimeout(timer)
  }, [feedback])

  if (preview?.source !== file) return null

  async function copyImage() {
    const node = image.current
    if (!node) return
    setFeedback('copying')
    try {
      // WebKit requires write() in the original click, before any await.
      const item = new ClipboardItem({ 'image/png': clipboardPNG(node) })
      await navigator.clipboard.write([item])
      if (node === image.current) {
        setFeedback('copied')
        onCopied?.()
      }
    } catch {
      if (node === image.current) setFeedback('failed')
    }
  }

  const available = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write
  return (
    <div className="photo-preview">
      <button
        type="button"
        className="photo-open"
        aria-label="Enlarge image"
        onClick={() => expand(true)}
      >
        <img
          ref={image}
          src={preview.url}
          alt={file.name}
          draggable={copy}
          onDragStart={(event) => {
            if (!copy) return
            const transfer = event.dataTransfer
            transfer.effectAllowed = 'copy'
            // Some platforms only support the browser's default image drag.
            try {
              transfer.items.add(preview.image)
            } catch {
              /* Keep the native drag. */
            }
          }}
        />
        <span>
          <Maximize2 /> Enlarge
        </span>
      </button>
      {expanded && (
        <ImageViewer
          file={file}
          url={preview.url}
          width={preview.width}
          height={preview.height}
          close={() => expand(false)}
          saved={onCopied}
        />
      )}
      {copy && available && (
        <button
          type="button"
          className="secondary photo-copy"
          aria-live="polite"
          disabled={feedback === 'copying'}
          onClick={copyImage}
        >
          {feedback === 'copying' ? (
            <>
              <LoaderCircle className="spin" />
              Copying…
            </>
          ) : feedback === 'copied' ? (
            <>
              <Check />
              Copied
            </>
          ) : (
            <>
              <Copy />
              Copy image
            </>
          )}
        </button>
      )}
      {copy && (!available || feedback === 'failed') && (
        <small role="status">Use the image menu to copy, or save the file.</small>
      )}
    </div>
  )
}
