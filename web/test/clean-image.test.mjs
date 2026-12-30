import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanImage, stripJPEG, stripPNG } from '../src/lib/cleanImage.ts'

const bytes = async (blob) => Buffer.from(await blob.arrayBuffer())
const segment = (id, data) =>
  Buffer.concat([Buffer.from([0xff, id, 0, data.length + 2]), Buffer.from(data)])

test('remove every JPEG application tag and comment, including between scans and after the image', async () => {
  // Synthetic coding segments isolate the segment walker from image decoders.
  const start = Buffer.from([255, 216])
  const frame = segment(0xc2, Buffer.alloc(9))
  const scan = segment(0xda, Buffer.alloc(6))
  const pixels = Buffer.from([5, 255, 0, 255, 210, 9])
  const end = Buffer.from([255, 217])
  const tags = Array.from({ length: 16 }, (_, i) => segment(224 + i, 'private'))
  const blob = new Blob([
    start,
    ...tags,
    frame,
    scan,
    pixels,
    segment(254, 'notes'),
    scan,
    pixels,
    end,
    'trailing',
  ])
  const result = await stripJPEG(blob)
  assert.equal(result.type, 'image/jpeg')
  assert.deepEqual(
    await bytes(result),
    Buffer.concat([start, frame, scan, pixels, scan, pixels, end]),
  )
  await assert.rejects(stripJPEG(blob.slice(0, blob.size - 9)))
  await assert.rejects(stripJPEG(new Blob([start, Buffer.from([255, 225, 0xff, 0xff]), end])))
})

const chunk = (tag, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  // The serializer copies each retained chunk intact, including the CRC.
  return Buffer.concat([length, Buffer.from(tag), Buffer.from(data), Buffer.alloc(4)])
}

test('PNG retains RGBA coding chunks only and drops embedded profiles, dates, comments and any suffix', async () => {
  const start = Buffer.from('89504e470d0a1a0a', 'hex')
  const header = chunk('IHDR', Buffer.from('00000001000000010806000000', 'hex'))
  const pixels = chunk('IDAT', 'pixels')
  const end = chunk('IEND', '')
  const tags = ['eXIf', 'iCCP', 'tIME', 'iTXt', 'tEXt', 'zTXt', 'pHYs', 'sRGB'].map((k) =>
    chunk(k, 'private'),
  )
  const out = await stripPNG(new Blob([start, header, ...tags, pixels, end, 'extra']))
  assert.equal(out.type, 'image/png')
  assert.deepEqual(await bytes(out), Buffer.concat([start, header, pixels, end]))
  await assert.rejects(stripPNG(new Blob([start, header, pixels])))
  await assert.rejects(
    stripPNG(new Blob([start, header, chunk('XXXX', 'unexpected'), pixels, end])),
  )
})

test('reject disguised SVG and unsupported files before decoding, and honor cancellation', async () => {
  const ctrl = new AbortController()
  for (const contents of ['<svg width="40"></svg>', '%PDF-1.4', '']) {
    const fake = new File([contents], 'fake.jpg', { type: 'image/jpeg' })
    await assert.rejects(cleanImage(fake, ctrl.signal), /supported raster/)
  }
  ctrl.abort()
  await assert.rejects(cleanImage(new File([], 'photo.png'), ctrl.signal), { name: 'AbortError' })
})

test('oversized declared photo dimensions stop before allocating a decoder', async () => {
  const sigs = [
    '89504e470d0a1a0a0000000d494844520000200100000002',
    'ffd8ffc0000b080fff100001010101',
    '474946383961ffff0100',
  ]
  for (const sig of sigs) {
    const file = new File([Buffer.from(sig, 'hex')], 'image')
    await assert.rejects(cleanImage(file, new AbortController().signal), /smaller photo/)
  }
})
