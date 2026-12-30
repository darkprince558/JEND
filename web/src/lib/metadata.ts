import { bundle, type BundleOptions } from './bundle'
import { imageType } from '../capture/Photo'

// Only this tab's freshly rebuilt scans may skip a second lossy render.
// Never trust a filename, a MIME type or a property on an imported file.
const scans = new WeakSet<File>()
export function markFreshScan(file: File) {
  scans.add(file)
  return file
}

const unsupported = 'Cannot remove metadata from this file. Choose photos or PDFs.'
const batchLimit = 128 * 1024 * 1024

export async function cleanFiles(files: File[], signal: AbortSignal): Promise<File[]> {
  if (!files.length || files.length > 2000) throw Error('Choose between 1 and 2,000 files.')
  const copies: File[] = []
  let size = 0
  // Keep only one decoded page or image live. All files must succeed before
  // any of them can be offered to a peer, even in a mixed selection.
  for (const [i, file] of files.entries()) {
    signal.throwIfAborted()
    let output: Blob
    if (scans.has(file)) output = file
    else if ((await file.slice(0, 5).text()) === '%PDF-') {
      const { cleanPDF } = await import('./cleanPDF')
      output = await cleanPDF(file, signal)
    } else {
      if (!(await imageType(file))) throw Error(unsupported)
      const { cleanImage } = await import('./cleanImage')
      output = await cleanImage(file, signal)
    }
    signal.throwIfAborted()
    const pdf = output.type === 'application/pdf'
    if (!output.size || (!pdf && !['image/png', 'image/jpeg'].includes(output.type)))
      throw Error('Cannot verify this copy. Nothing was sent.')
    size += output.size
    if (size > batchLimit)
      throw Error('Clean copies exceed 128 MiB. Choose fewer or smaller files.')
    const name = pdf
      ? `Document-${i + 1}.pdf`
      : `Photo-${i + 1}.${output.type === 'image/png' ? 'png' : 'jpg'}`
    copies.push(new File([output], name, { type: output.type, lastModified: 0 }))
  }
  return copies
}

export async function cleanBundle(files: File[], options: BundleOptions, signal: AbortSignal) {
  const copies = await cleanFiles(files, signal)
  // Discard paths and any user-entered archive name as well as source names.
  return bundle(copies, { ...options, name: 'Files', neutralDates: true }, signal)
}
