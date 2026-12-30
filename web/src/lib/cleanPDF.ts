import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { scanPDF, type Page } from '../capture/document'
import { stripJPEG } from './cleanImage'

const maxBytes = 32 * 1024 * 1024
const maxPages = 32
const longEdge = 2000

// Rebuild from visible pixels only. PDF object copies and incremental saves
// can retain deleted objects, attachments, metadata or previous revisions.
export async function cleanPDF(file: File, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted()
  if (file.size > maxBytes) throw Error('Choose a PDF up to 32 MiB.')
  if ((await file.slice(0, 5).text()) !== '%PDF-') throw Error('Choose a valid PDF.')
  const [{ getDocument, PDFWorker }, data] = await Promise.all([
    import('pdfjs-dist'),
    file.arrayBuffer(),
  ])
  signal.throwIfAborted()

  // A dedicated, same-origin worker prevents falling back to a main-thread
  // parser if a browser or managed network blocks module workers.
  const port = new Worker(workerURL, { type: 'module' })
  const worker = PDFWorker.create({ port })
  let task: ReturnType<typeof getDocument> | undefined
  let render: { cancel(): void } | undefined
  let fail!: (reason: unknown) => void
  const stopped = new Promise<never>((_, reject) => {
    fail = reject
  })
  const abort = () => fail(signal.reason)
  const timer = setTimeout(() => fail(Error('PDF took too long. Try fewer pages.')), 60000)
  port.onerror = () => fail(Error('Cannot open the PDF reader in this browser.'))
  signal.addEventListener('abort', abort, { once: true })
  const wait = <T>(promise: Promise<T>) => Promise.race([promise, stopped])
  try {
    // Local bytes only. No viewer, scripting sandbox, annotation links,
    // remote resource URLs, or form submission handlers are installed.
    task = getDocument({
      worker,
      data,
      useWorkerFetch: false,
      useWasm: false,
      enableXfa: false,
      stopAtErrors: true,
      maxImageSize: 16_000_000,
      canvasMaxAreaInBytes: 64_000_000,
    })
    const pdf = await wait(task.promise)
    if (pdf.numPages < 1 || pdf.numPages > maxPages) throw Error('Choose a PDF with 1 to 32 pages.')
    const { info } = await wait(pdf.getMetadata())
    if ('IsXFAPresent' in info && info.IsXFAPresent)
      throw Error('Dynamic PDF forms cannot be cleaned safely.')
    const pages: Page[] = []
    let total = 0
    for (let i = 1; i <= pdf.numPages; i++) {
      signal.throwIfAborted()
      const page = await wait(pdf.getPage(i))
      const canvas = document.createElement('canvas')
      try {
        const view = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: longEdge / Math.max(view.width, view.height) })
        const width = Math.ceil(viewport.width)
        const height = Math.ceil(viewport.height)
        if (!(Math.min(width, height) >= 2 && Math.max(width, height) <= longEdge + 1))
          throw Error('Invalid PDF page dimensions.')
        canvas.width = width
        canvas.height = height
        const drawing = page.render({ canvas, viewport, background: 'white' })
        render = drawing
        await wait(drawing.promise)
        render = undefined
        const image = await wait(
          new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92)),
        )
        if (!image || image.type !== 'image/jpeg') throw Error('Cannot render this PDF page.')
        const jpeg = await wait(stripJPEG(image))
        total += jpeg.size
        if (total > maxBytes) throw Error('Clean PDF is too large. Try fewer pages.')
        pages.push({ jpeg, width, height })
      } finally {
        render?.cancel()
        canvas.width = canvas.height = 0
        page.cleanup()
      }
    }
    signal.throwIfAborted()
    return scanPDF(pages)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    // Do not leave a worker running on cancellation or a malformed PDF.
    if (task) {
      await Promise.race([
        task.destroy().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ])
    }
    worker.destroy()
    port.terminate()
  }
}
