// Real WebRTC and clipboard, with a synthetic camera and a local paste target.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'paired phone survives reloads and delivers photos, notes, files and links without opening the camera on join',
  { skip: !base, timeout: 80000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const desktop = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const laptop = await desktop.newPage()
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    const errors = []
    for (const page of [laptop, phone]) {
      page.setDefaultTimeout(18000)
      await page.addInitScript(() => {
        // A known two-tone scene lets us detect blank or mirrored captures
        // through the actual video, JPEG, WebRTC and clipboard pipeline.
        window.cameraCount = 0
        MediaDevices.prototype.getUserMedia = async function ({ video, audio }) {
          window.cameraCount++
          if (!video || audio) throw Error('Expected a camera-only request')
          const canvas = document.createElement('canvas')
          canvas.width = 640
          canvas.height = 480
          const ctx = canvas.getContext('2d')
          const stream = canvas.captureStream(15)
          const [track] = stream.getVideoTracks()
          function draw() {
            if (track.readyState === 'ended') return
            ctx.fillStyle = 'red'
            ctx.fillRect(0, 0, 320, 480)
            ctx.fillStyle = 'blue'
            ctx.fillRect(320, 0, 320, 480)
            requestAnimationFrame(draw)
          }
          draw()
          return stream
        }
      })
      page.on('pageerror', (e) => errors.push(e.message))
    }
    const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
    const clipboardText = () => laptop.evaluate(() => navigator.clipboard.readText())
    await laptop.bringToFront()
    await laptop.goto(base + '/receive')
    const invite = laptop.locator('.phone-invite')
    await invite.locator('svg[title], svg:has(title)').first().waitFor()
    await click(invite, 'Copy link')
    await invite.getByText('Copied').waitFor()
    const link = new URL(await clipboardText())
    assert.equal(link.origin, new URL(base).origin)
    assert.equal(link.pathname, '/phone')
    assert.match(link.hash, /^#code=[0-9a-f]{32}$/)
    await phone.bringToFront()
    await phone.goto(link.href)
    const ready = () => phone.getByRole('button', { name: 'Upload photo' }).waitFor()
    await ready()
    for (const page of [laptop, phone])
      assert.equal(await page.evaluate(() => window.cameraCount), 0)
    const gallery = phone.getByLabel('Photo library')
    assert.equal(await gallery.getAttribute('capture'), null)
    assert.equal(await gallery.getAttribute('accept'), 'image/*')
    const png = await phone.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 57
      canvas.height = 29
      return canvas.toDataURL().split(',')[1]
    })
    const select = async () => {
      const pending = phone.waitForEvent('filechooser')
      await click(phone, 'Upload photo')
      await (
        await pending
      ).setFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
      await phone.getByText('notes.png', { exact: true }).waitFor()
    }
    await select()
    await click(phone, 'Back')
    await select()
    assert.equal(await phone.evaluate(() => window.cameraCount), 0)
    await click(phone, 'Send')
    await phone.getByText('Sent', { exact: true }).waitFor()
    await laptop.locator('.photo-preview img').waitFor()
    await phone.reload()
    await ready()
    assert.equal(new URL(phone.url()).hash, '')
    assert.equal(await phone.evaluate(() => window.cameraCount), 0)
    await laptop.locator('.photo-preview img').waitFor()
    await click(phone, 'Text')
    await phone.getByLabel('Text to send').fill('draft survives remote reload')
    laptop.once('dialog', (d) => d.accept())
    await laptop.reload()
    await laptop.getByText('Phone connected', { exact: true }).waitFor()
    assert.equal(
      await phone.getByLabel('Text to send').inputValue(),
      'draft survives remote reload',
    )
    await click(phone, 'Back')
    await ready()
    for (const page of [laptop, phone]) {
      assert.equal(await page.evaluate(() => sessionStorage.getItem('jend:phone-reload')), null)
    }
    await Promise.all([phone.reload(), laptop.reload()])
    await ready()
    await laptop.getByText('Phone connected', { exact: true }).waitFor()
    await phone.bringToFront()
    assert.equal(await phone.evaluate(() => window.cameraCount), 0)
    await click(phone, 'Camera')
    await click(phone, 'Take photo')
    const photoSize = async (page) =>
      page.locator('.photo-preview img').evaluate(async (img) => {
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      })
    const captured = await photoSize(phone)
    assert.deepEqual(captured, [640, 480])
    assert.equal(await phone.evaluate(() => window.cameraCount), 1)
    await click(phone, 'Send')
    await phone.getByText('Sent', { exact: true }).waitFor()
    await laptop.bringToFront()
    assert.deepEqual(await photoSize(laptop), captured)
    await click(laptop, 'Copy image')
    await laptop.getByText('Copied', { exact: true }).waitFor()
    const copied = await laptop.evaluate(async () => {
      const [item] = await navigator.clipboard.read()
      const blob = await item.getType('image/png')
      const bitmap = await createImageBitmap(blob)
      const result = [blob.type, bitmap.width, bitmap.height]
      bitmap.close()
      return result
    })
    assert.deepEqual(copied, ['image/png', ...captured])

    // Exercise a browser paste event like a chat composer without contacting a service.
    const composer = await desktop.newPage()
    composer.setDefaultTimeout(8000)
    await composer.setContent('<div contenteditable="true" role="textbox"></div>')
    await composer.getByRole('textbox').click()
    await composer.keyboard.press('ControlOrMeta+v')
    const pasted = await composer.locator('img').evaluate(async (img) => {
      await img.decode()
      return [img.naturalWidth, img.naturalHeight]
    })
    assert.deepEqual(pasted, captured)
    const colors = await composer.locator('img').evaluate((img) => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, 80, 60)
      return [20, 60].map((x) => [...ctx.getImageData(x, 30, 1, 1).data])
    })
    assert.ok(colors[0][0] > 200 && colors[0][2] < 40, 'missing red half after paste')
    assert.ok(colors[1][2] > 200 && colors[1][0] < 40, 'missing blue half after paste')
    await composer.close()

    await phone.bringToFront()
    await click(phone, 'Text')
    const note = 'Plan B – 17.5 mm\nCheck the sketch 📐'
    await phone.getByLabel('Text to send').fill(note)
    await click(phone, 'Send')
    await phone.getByText('Sent', { exact: true }).waitFor()
    await laptop.bringToFront()
    await click(laptop, 'Copy text')
    await laptop.getByText('Copied', { exact: true }).waitFor()
    assert.equal(await clipboardText(), note)
    await click(laptop, 'Previous')
    assert.deepEqual(await photoSize(laptop), captured)
    await click(laptop, 'Next')
    assert.equal(await laptop.locator('pre').textContent(), note)
    for (const page of [laptop, phone])
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await phone.bringToFront()
    const upload = phone.waitForEvent('filechooser')
    await click(phone, 'Files')
    const picker = await upload
    assert.equal(picker.isMultiple(), true)
    const buffer = Buffer.alloc(5 * 1024 * 1024 + 19, 42)
    await picker.setFiles({ name: 'notes.bin', mimeType: 'application/octet-stream', buffer })
    // Slow the browser file reader so this exercises the measured speed view.
    await phone.evaluate(() => {
      const read = Blob.prototype.arrayBuffer
      Blob.prototype.arrayBuffer = async function () {
        await new Promise((resolve) => setTimeout(resolve, 300))
        return read.call(this)
      }
    })
    await click(phone, 'Send')
    await phone.locator('.meter-trend').waitFor()
    assert.match(await phone.locator('.meter-stats').innerText(), /\/s/)
    await phone.getByText('Sent', { exact: true }).waitFor()
    await laptop.getByText(/notes\.bin/).waitFor()
    const [download] = await Promise.all([
      laptop.waitForEvent('download'),
      click(laptop, 'Save file'),
    ])
    assert.deepEqual(await require('node:fs/promises').readFile(await download.path()), buffer)
    await phone.bringToFront()
    await phone.locator('button .text-link-icon').click()
    const url = 'https://example.org/review?part=2#notes'
    await phone.getByLabel('Text to send').fill(url)
    await click(phone, 'Send')
    await phone.getByText('Sent', { exact: true }).waitFor()
    await laptop.bringToFront()
    await click(laptop, 'Copy link')
    assert.equal(await clipboardText(), url)
    assert.equal(await laptop.locator('a[href^="https://example.org"]').count(), 0)
    await click(laptop, 'End pairing')
    await phone.getByText('Pairing ended').waitFor()
    assert.deepEqual(errors, [])
  },
)
