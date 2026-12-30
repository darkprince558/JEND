import { bundle, type BundleOptions } from './bundle'
import { imageType } from '../capture/Photo'

export type PhotoSettings = {
  format: 'original' | 'jpeg' | 'png' | 'webp'
  quality: number
  edge: number
}
export const original: PhotoSettings = { format: 'original', quality: 85, edge: 0 }

export function photoName(name: string, format: PhotoSettings['format']) {
  if (format === 'original') return name
  return name.replace(/(?!^)\.[^.]*$/, '') + '.' + (format === 'jpeg' ? 'jpg' : format)
}

// Conversion is always explicit. It creates a new, flattened copy on this device.
export async function convertPhoto(file: File, settings: PhotoSettings, signal: AbortSignal) {
  if (settings.format === 'original') return file
  if (!(await imageType(file))) throw Error('Choose a supported photo or keep the original.')
  signal.throwIfAborted()
  const image = await createImageBitmap(file).catch(() => {
    throw Error('This browser cannot decode this photo. Keep the original or choose another image.')
  })
  try {
    signal.throwIfAborted()
    const canvas = document.createElement('canvas')
    const max = Math.max(image.width, image.height)
    const scale = settings.edge ? Math.min(1, settings.edge / max) : 1
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    if (canvas.width * canvas.height > 16_000_000 || Math.max(canvas.width, canvas.height) > 8192)
      throw Error('Choose a smaller image dimension or keep the original.')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('Image conversion is unavailable.')
    if (settings.format === 'jpeg') {
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const type = 'image/' + settings.format
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, settings.quality / 100),
    )
    signal.throwIfAborted()
    if (!blob || blob.type !== type)
      throw Error('This browser cannot export that format. Try another.')
    return new File([blob], photoName(file.name, settings.format), { type })
  } finally {
    image.close()
  }
}

export async function prepareCopy(
  files: File[],
  pack: BundleOptions,
  photo: PhotoSettings,
  signal: AbortSignal,
  clean = false,
) {
  if (clean && photo.format === 'webp')
    throw Error('Choose original, JPEG or PNG in Options to remove metadata.')
  const source =
    files.length === 1 && !files[0].webkitRelativePath && photo.format !== 'original'
      ? [await convertPhoto(files[0], photo, signal)]
      : files
  if (clean) {
    const { cleanBundle } = await import('./metadata')
    return cleanBundle(source, pack, signal)
  }
  return bundle(source, pack, signal, true)
}
