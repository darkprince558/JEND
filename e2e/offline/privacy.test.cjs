// Verify the actual downloads, including files inside ZIPs, across two browser contexts.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { crc32 } = require('node:zlib')
const { chromium } = require('playwright')

const base = process.env.JEND_TEST_URL
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const option = (page) => page.getByRole('checkbox', { name: 'Remove metadata', exact: true })
const marker = 'PrivateCamera-31-GPS-42.0000'

async function fixture(page, format) {
  const encoded = await page.evaluate((type) => {
    const canvas = document.createElement('canvas')
    canvas.width = 48
    canvas.height = 24
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#db2512'
    ctx.fillRect(0, 0, 48, 24)
    if (type === 'png') ctx.clearRect(32, 0, 16, 24)
    return canvas.toDataURL('image/' + type).split(',')[1]
  }, format)
  const image = Buffer.from(encoded, 'base64')
  if (format === 'png') {
    // A valid ancillary text chunk before IEND, including its CRC.
    const body = Buffer.from('tEXtAuthor\0' + marker)
    const chunk = Buffer.alloc(body.length + 8)
    chunk.writeUInt32BE(body.length - 4)
    body.copy(chunk, 4)
    chunk.writeUInt32BE(crc32(body), chunk.length - 4)
    return {
      name: 'PrivateCamera-trip.png',
      mimeType: 'image/png',
      buffer: Buffer.concat([image.subarray(0, -12), chunk, image.subarray(-12)]),
    }
  }
  function segment(tag, bytes) {
    const header = Buffer.from([0xff, tag, 0, 0])
    header.writeUInt16BE(bytes.length + 2, 2)
    return Buffer.concat([header, bytes])
  }
  // TIFF IFD0 containing one Artist field pointing just past the next-IFD offset.
  const tiff = Buffer.from('49492a000800000001003b010200000000001a00000000000000', 'hex')
  tiff.writeUInt32LE(marker.length + 1, 14)
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff, Buffer.from(marker + '\0')])
  return {
    name: 'PrivateCamera-original.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([
      image.subarray(0, 2),
      segment(0xe1, exif),
      segment(0xfe, Buffer.from('HiddenComment')),
      image.subarray(2),
    ]),
  }
}

async function verifyImage(page, bytes, png) {
  for (const secret of [marker, 'HiddenComment', 'Exif\0\0', 'tEXtAuthor']) {
    assert.equal(bytes.includes(secret), false, 'retained ' + secret)
  }
  const pixels = await page.evaluate(async (encoded) => {
    const data = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([data]))
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    const result = [
      bitmap.width,
      bitmap.height,
      ...ctx.getImageData(4, 4, 1, 1).data,
      ctx.getImageData(40, 4, 1, 1).data[3],
    ]
    bitmap.close()
    return result
  }, bytes.toString('base64'))
  const [w, h, r, g, b, a, edge] = pixels
  assert.deepEqual([w, h, a, edge], [48, 24, 255, png ? 0 : 255])
  assert.ok(r > 180 && g < 70 && b < 60, 'the visible image survived')
}

async function pair(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  t.after(() => browser.close())
  const sender = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true })
  const receiver = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] })
  for (const p of [sender, receiver]) p.setDefaultTimeout(18000)
  return { sender, receiver }
}

async function download(page) {
  const [file] = await Promise.all([page.waitForEvent('download'), click(page, 'Save file')])
  return { name: file.suggestedFilename(), buffer: await readFile(await file.path()) }
}

async function transfer(sender, receiver) {
  await click(sender, 'Get code')
  const code = await sender.locator('.pair strong').innerText()
  // Avoid a fragment-only navigation on the previous receipt page.
  await receiver.goto('about:blank')
  await receiver.goto(base + '/receive#code=' + code)
  await click(receiver, 'Join transfer')
  const saved = await download(receiver)
  await sender.getByText('Received in the other browser').waitFor()
  return saved
}

test(
  'Send keeps originals by default and strips names and tags from an entire folder on request',
  { skip: !base, timeout: 75000 },
  async (t) => {
    const { sender, receiver } = await pair(t)
    await sender.goto(base)
    const png = await fixture(sender, 'png')
    const jpg = await fixture(sender, 'jpeg')
    await sender.getByLabel('Photo library').setInputFiles(png)
    assert.equal(await option(sender).isChecked(), false)
    const original = await transfer(sender, receiver)
    assert.equal(original.name, png.name)
    assert.deepEqual(original.buffer, png.buffer)

    const dir = await mkdtemp(join(tmpdir(), 'PrivateCamera-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    for (const file of [png, jpg]) await writeFile(join(dir, file.name), file.buffer)
    await sender.goto(base)
    const [picker] = await Promise.all([
      sender.waitForEvent('filechooser'),
      click(sender, 'Folder'),
    ])
    await picker.setFiles(dir)
    await option(sender).check()
    const zip = await transfer(sender, receiver)
    assert.equal(zip.name, 'Files.zip')
    assert.equal(zip.buffer.includes('PrivateCamera'), false)
    // ZIP's first local header carries a neutral DOS timestamp (1980-01-01).
    assert.equal(zip.buffer.readUInt16LE(10), 0)
    assert.equal(zip.buffer.readUInt16LE(12), 33)
    const { unzipSync } = require('../../web/node_modules/fflate')
    const entries = Object.entries(unzipSync(zip.buffer))
    assert.equal(entries.length, 2)
    assert.deepEqual(entries.map(([name]) => name.split('.').pop()).sort(), ['jpg', 'png'])
    for (const [name, bytes] of entries) {
      assert.match(name, /^Photo-[12]\.(jpg|png)$/)
      await verifyImage(receiver, Buffer.from(bytes), name.endsWith('.png'))
    }
  },
)

test(
  'phone pairing sanitizes the delivered JPEG and stops a mixed unsupported batch before sending',
  { skip: !base, timeout: 60000 },
  async (t) => {
    const { sender, receiver } = await pair(t)
    await receiver.goto(base + '/receive')
    const invite = receiver.locator('.phone-invite')
    await click(invite, 'Copy link')
    await invite.getByText('Copied').waitFor()
    const link = new URL(await receiver.evaluate(() => navigator.clipboard.readText()))
    assert.equal(link.origin, new URL(base).origin)
    assert.equal(link.pathname, '/phone')
    await sender.goto(link.href)
    const jpg = await fixture(sender, 'jpeg')
    const files = sender.getByLabel('Choose files')
    await files.setInputFiles([
      jpg,
      { name: 'PrivateCamera.txt', mimeType: 'text/plain', buffer: Buffer.from(marker) },
    ])
    await option(sender).check()
    await click(sender, 'Send')
    await sender
      .getByRole('alert')
      .filter({ hasText: /Cannot remove metadata/i })
      .waitFor()
    assert.equal(await receiver.getByRole('button', { name: 'Save file' }).count(), 0)
    assert.equal(await sender.getByText('Sent', { exact: true }).count(), 0)
    await click(sender, 'Back')
    await sender.getByLabel('Photo library').setInputFiles(jpg)
    await option(sender).check()
    assert.ok(await sender.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await click(sender, 'Send')
    const saved = await download(receiver)
    assert.equal(saved.name, 'Photo-1.jpg')
    await verifyImage(receiver, saved.buffer, false)
    await sender.getByText('Sent', { exact: true }).waitFor()
  },
)

// A vector page, an Info dictionary, and a non-rendering comment. No external resources.
function privateDocument() {
  const paint = '0.86 0.15 0.07 rg 0 0 100 50 re f\n% HiddenComment\n'
  let source = '%PDF-1.4\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 50] /Resources <<>> /Contents 4 0 R >>',
    '<< /Length ' + paint.length + ' >>\nstream\n' + paint + 'endstream',
    '<< /Author (' + marker + ') /CreationDate (D:19980101123456) >>',
  ]
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [index, body] of objects.entries()) {
    xref += String(source.length).padStart(10, '0') + ' 00000 n \n'
    source += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  const trailer = 'trailer\n<< /Root 1 0 R /Size 6 /Info 5 0 R >>\nstartxref\n'
  return Buffer.from(source + xref + trailer + source.length + '\n%%EOF\n')
}

test(
  'Send rebuilds a PDF from page pixels without author, dates or hidden comments',
  { skip: !base, timeout: 60000 },
  async (t) => {
    const { sender, receiver } = await pair(t)
    await sender.goto(base)
    await sender.locator('input[type=file]:not([accept])').setInputFiles({
      name: 'PrivateCamera-contract.pdf',
      mimeType: 'application/pdf',
      buffer: privateDocument(),
    })
    await option(sender).check()
    const saved = await transfer(sender, receiver)
    assert.equal(saved.name, 'Document-1.pdf')
    assert.equal(saved.buffer.subarray(0, 5).toString(), '%PDF-')
    for (const hidden of [
      marker,
      'HiddenComment',
      '19980101123456',
      '/Info ',
      '/Author',
      '/CreationDate',
    ])
      assert.equal(saved.buffer.includes(hidden), false, 'retained ' + hidden)
    const begin = saved.buffer.indexOf(Buffer.from([255, 216, 255]))
    const end = saved.buffer.indexOf(Buffer.from([255, 217]), begin)
    assert.ok(begin > 0 && end > begin, 'page was rebuilt as an image')
    const rgb = await receiver.evaluate(
      async (encoded) => {
        const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
        const image = await createImageBitmap(new Blob([bytes]))
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.drawImage(image, 0, 0, 8, 8)
        image.close()
        return [...ctx.getImageData(4, 4, 1, 1).data]
      },
      saved.buffer.subarray(begin, end + 2).toString('base64'),
    )
    assert.ok(rgb[0] > 180 && rgb[1] < 70 && rgb[2] < 60, 'red vector page stayed visible')
  },
)
