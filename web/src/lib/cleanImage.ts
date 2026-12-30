// Only raster formats are eligible. Decode a Blob typed from its signature,
// never a URL, SVG, HTML or a MIME type supplied by an uploader.
function raster(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes)
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (/^GIF8[79]a/.test(head)) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  const brand = head.slice(4, 12)
  if (/^ftyp(heic|heix|hevc|hevx)$/.test(brand)) return 'image/heic'
  if (/^ftyp(mif1|msf1)$/.test(brand)) return 'image/heif'
  if (/^ftyp(avif|avis)$/.test(brand)) return 'image/avif'
  throw Error('Choose a supported raster photo to remove metadata.')
}

function invalid(): never {
  throw Error('Could not verify the clean image. Nothing was sent.')
}

// Canvas encoders can add their own EXIF, ICC, JFIF, comments, etc. Keep
// only coding segments and scan data, including stuffed bytes and restarts.
// This pass is only for freshly rendered JPEGs, after orientation is baked in.
export async function stripJPEG(blob: Blob): Promise<Blob> {
  const data = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(data.buffer)
  if (data[0] !== 0xff || data[1] !== 0xd8) invalid()
  let offset = 2
  let keep = 0
  let frame = false
  let scan = false
  const parts: Blob[] = []
  while (offset < data.length) {
    const start = offset
    if (data[offset++] !== 0xff) invalid()
    while (data[offset] === 0xff) offset++
    const marker = data[offset++]
    if (marker === 0xd9) {
      if (!scan) invalid()
      parts.push(blob.slice(keep, offset))
      return new Blob(parts, { type: 'image/jpeg' })
    }
    if (offset + 2 > data.length) invalid()
    const size = view.getUint16(offset)
    if (size < 2 || size > data.length - offset) invalid()
    offset += size
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      if (start > keep) parts.push(blob.slice(keep, start))
      keep = offset
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame || size < 11) invalid()
      frame = true
    } else if (marker === 0xda) {
      if (!frame || size < 8) invalid()
      scan = true
      // Stop at the next unescaped marker, including between progressive scans.
      while (offset < data.length) {
        const ff = data.indexOf(0xff, offset)
        if (ff < 0) invalid()
        const code = data[ff + 1]
        if (code !== 0 && !(code >= 0xd0 && code <= 0xd7)) {
          offset = ff
          break
        }
        offset = ff + 2
      }
    } else if (![0xc4, 0xdb, 0xdd].includes(marker)) invalid()
  }
  return invalid()
}

// Browser canvases encode RGB or RGBA pixels. Drop ancillary chunks including
// eXIf, iTXt, tEXt, profiles, density and timestamps. Keep original chunk CRCs.
export async function stripPNG(blob: Blob): Promise<Blob> {
  const data = new Uint8Array(await blob.arrayBuffer())
  if (raster(data.subarray(0, 16)) !== 'image/png') invalid()
  const view = new DataView(data.buffer)
  const parts: Blob[] = [blob.slice(0, 8)]
  let pixels = false
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = view.getUint32(offset)
    const end = offset + 12 + size
    if (end > data.length) invalid()
    const tag = String.fromCharCode(...data.subarray(offset + 4, offset + 8))
    if (offset === 8) {
      if (tag !== 'IHDR' || size !== 13 || ![2, 6].includes(data[offset + 17])) invalid()
    } else if (tag === 'IDAT') {
      if (size) pixels = true
    } else if (tag === 'IEND') {
      if (size || !pixels) invalid()
      parts.push(blob.slice(offset, end))
      return new Blob(parts, { type: 'image/png' })
    } else {
      if (!/^[a-z]/.test(tag) || tag === 'tRNS') invalid()
      offset = end
      continue
    }
    parts.push(blob.slice(offset, end))
    offset = end
  }
  return invalid()
}

function checkDimensions(width: number, height: number) {
  if (!width || !height || width * height > 16_000_000 || Math.max(width, height) > 8192)
    throw Error(
      'Choose a smaller photo to remove metadata (up to 16 MP and 8,192 pixels per side).',
    )
}

// Reject large declarations in common file headers before allocating a
// bitmap. The final check on decoded dimensions covers all formats.
function preflight(data: Uint8Array, type: string) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (type === 'image/png' && data.length >= 24)
    checkDimensions(view.getUint32(16), view.getUint32(20))
  if (type === 'image/gif' && data.length >= 10)
    checkDimensions(view.getUint16(6, true), view.getUint16(8, true))
  if (type !== 'image/jpeg') return
  let i = 2
  while (i + 9 < data.length && data[i] === 255) {
    while (data[i] === 255) i++
    if (i + 8 > data.length) return
    const marker = data[i++]
    const size = view.getUint16(i)
    if (size < 2 || marker === 0xda) return
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      checkDimensions(view.getUint16(i + 5), view.getUint16(i + 3))
      return
    }
    i += size
  }
}

export async function cleanImage(file: File, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted()
  if (file.size > 32 * 1024 * 1024) throw Error('Choose a photo up to 32 MiB to remove metadata.')
  const header = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer())
  const type = raster(header.subarray(0, 16))
  preflight(header, type)
  signal.throwIfAborted()
  const source = file.slice(0, file.size, type)
  // Use the decoder's first oriented frame. Safari can display some HEIC
  // images through an image element even when ImageBitmap rejects them.
  let bitmap: ImageBitmap | undefined
  let url: string | undefined
  const canvas = document.createElement('canvas')
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' }).catch(
        () => undefined,
      )
    }
    signal.throwIfAborted()
    const image = bitmap ?? new Image()
    if (image instanceof HTMLImageElement) {
      url = URL.createObjectURL(source)
      image.src = url
      await image.decode().catch(() => {
        throw Error('This browser could not read the photo. Try JPG or PNG.')
      })
    }
    signal.throwIfAborted()
    const { width, height } = image
    checkDimensions(width, height)
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) invalid()
    ctx.drawImage(image, 0, 0)
    bitmap?.close()
    bitmap = undefined
    const output = type === 'image/jpeg' ? type : 'image/png'
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, output, 0.95),
    )
    signal.throwIfAborted()
    if (!encoded || encoded.type !== output) invalid()
    const copy = await (output === 'image/jpeg' ? stripJPEG(encoded) : stripPNG(encoded))
    signal.throwIfAborted()
    return copy
  } finally {
    bitmap?.close()
    if (url) URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}
