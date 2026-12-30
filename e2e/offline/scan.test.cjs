// Real capture, crop, PDF export and WebRTC transfer. Only the camera source is simulated.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

function cameraFixture() {
  window.scene = 'blank'
  window.tracks = []
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 840
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(24)
    const [track] = stream.getVideoTracks()
    window.tracks.push(track)
    function draw(time) {
      if (track.readyState === 'ended') return
      ctx.fillStyle = '#403a36'
      ctx.fillRect(0, 0, 640, 840)
      if (window.scene !== 'blank') {
        ctx.save()
        if (window.scene === 'moving') ctx.translate(Math.sin(time / 130) * 50, 0)
        ctx.fillStyle = '#fffdf6'
        ctx.beginPath()
        ctx.moveTo(106, 80)
        ctx.lineTo(535, 97)
        ctx.lineTo(575, 735)
        ctx.lineTo(97, 771)
        ctx.fill()
        ctx.fillStyle = '#181923'
        for (let y = 145; y < 710; y += 36) ctx.fillRect(148, y, 315, 5)
        ctx.restore()
      }
      requestAnimationFrame(draw)
    }
    draw(performance.now())
    window.libraryPhoto = () => canvas.toDataURL('image/png').split(',')[1]
    return stream
  }
}

test(
  'Scan waits for a steady page, supports manual and library capture, then delivers a cropped PDF',
  { skip: !base, timeout: 65000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    const errors = []
    phone.on('pageerror', (e) => errors.push(e.message))
    phone.setDefaultTimeout(12000)
    await phone.addInitScript(cameraFixture)
    await phone.goto(base)
    const button = (name) => phone.getByRole('button', { name, exact: true })
    const shutter = button('Take photo')
    const auto = button('Auto capture')
    const outline = phone.locator('.camera-corners polygon')
    const preview = phone.getByLabel('Document preview')
    await button('Scan document').click()
    await phone.locator('button[aria-label="Take photo"]:enabled').waitFor()
    assert.equal(await auto.getAttribute('aria-pressed'), 'true')

    // Hold each negative case longer than the automatic shutter delay.
    await phone.waitForTimeout(1600)
    assert.equal(await outline.count(), 0)
    assert.ok(await shutter.isVisible())
    await phone.evaluate(() => (window.scene = 'moving'))
    await outline.waitFor()
    await phone.waitForTimeout(1600)
    assert.ok(await shutter.isVisible())
    await phone.evaluate(() => (window.scene = 'still'))
    await preview.waitFor()
    assert.equal(await button('PDF').getAttribute('aria-pressed'), 'true')
    assert.ok(await phone.evaluate(() => window.tracks[0].readyState === 'ended'))
    const corner = button('Top left corner')
    const left = () => corner.evaluate((el) => parseFloat(el.style.left))
    const start = await left()
    assert.ok(Math.abs(start - (106 / 640) * 100) < 3)
    await corner.press('ArrowRight')
    assert.ok((await left()) > start)

    await button('Add page').click()
    await auto.click()
    assert.equal(await auto.getAttribute('aria-pressed'), 'false')
    await phone.waitForTimeout(1600)
    assert.ok(await shutter.isVisible())
    await shutter.click()
    await phone.getByText('2 / 2', { exact: true }).waitFor()

    await phone.evaluate(() => (window.scene = 'blank'))
    await button('Add page').click()
    await phone.locator('button[aria-label="Take photo"]:enabled').waitFor()
    const [picker] = await Promise.all([
      phone.waitForEvent('filechooser'),
      button('Choose photo').click(),
    ])
    await picker.setFiles({
      name: 'library.png',
      mimeType: 'image/png',
      buffer: Buffer.from(await phone.evaluate(() => window.libraryPhoto()), 'base64'),
    })
    await phone.getByText('3 / 3', { exact: true }).waitFor()
    assert.ok(
      await phone.evaluate(() => window.tracks.every((track) => track.readyState === 'ended')),
    )
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    // A short landscape screen should keep the crop and the next action together.
    await phone.setViewportSize({ width: 568, height: 320 })
    await phone.waitForFunction(() =>
      [...document.querySelectorAll('.scan-editor button')].every((button) => {
        const box = button.getBoundingClientRect()
        return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
      }),
    )
    await button('Use PDF').click()
    await button('Get code').click()
    const code = await phone.locator('.pair strong').innerText()
    const laptop = await browser.newPage()
    laptop.setDefaultTimeout(18000)
    await laptop.goto(base + '/receive#code=' + code)
    await laptop.getByRole('button', { name: 'Join transfer' }).click()
    await phone.getByText('Received in the other browser').waitFor()
    const [download] = await Promise.all([
      laptop.waitForEvent('download'),
      laptop.getByRole('button', { name: 'Save file' }).click(),
    ])
    assert.match(download.suggestedFilename(), /^Scan-\d+\.pdf$/)
    const pdf = await readFile(await download.path(), 'latin1')
    assert.match(pdf, /^%PDF-/)
    assert.match(pdf, /\/Count 3\b/)
    const pages = [...pdf.matchAll(/\/Subtype \/Image \/Width (\d+) \/Height (\d+)/g)]
    assert.equal(pages.length, 3)
    for (const [, w, h] of pages.slice(0, 2)) {
      assert.ok(Math.abs(w - 480) < 30 && Math.abs(h - 690) < 30, 'desk should be cropped out')
    }
    // A gallery image without detectable edges must retain its full dimensions.
    assert.deepEqual(pages[2].slice(1), ['640', '840'])
    assert.match(pdf, /%%EOF\s*$/)
    assert.deepEqual(errors, [])
  },
)

test(
  'a denied camera still allows scanning a saved photo as JPG',
  { skip: !base, timeout: 30000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const phone = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
    })
    phone.setDefaultTimeout(10000)
    await phone.addInitScript(() => {
      window.cameraRequests = 0
      navigator.mediaDevices.getUserMedia = async () => {
        window.cameraRequests++
        throw new DOMException('Denied', 'NotAllowedError')
      }
    })
    await phone.goto(base)
    const button = (name) => phone.getByRole('button', { name, exact: true })
    await button('Scan document').click()
    const [picker] = await Promise.all([
      phone.waitForEvent('filechooser'),
      button('Choose photo').click(),
    ])
    const png = await phone.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 640
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#332211'
      ctx.fillRect(0, 0, 480, 640)
      ctx.fillStyle = 'white'
      ctx.fillRect(60, 80, 360, 480)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    await picker.setFiles({
      name: 'saved.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    })
    await button('JPG').click()
    await button('Use full image').click()
    const left = () => button('Top left corner').evaluate((el) => parseFloat(el.style.left))
    assert.equal(await left(), 0)
    await button('Detect edges').click()
    assert.ok(Math.abs((await left()) - 12.5) < 2)
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await button('Use JPG').click()
    await button('Get code').waitFor()
    await phone.locator('.photo-preview img').evaluate((img) => img.decode())
    assert.equal(await phone.evaluate(() => window.cameraRequests), 1)
  },
)
