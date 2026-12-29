// Real WebRTC and clipboard, with a synthetic camera and a local paste target.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'one phone invite delivers a camera photo and a note for pasting on a laptop',
  { skip: !base, timeout: 80000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--use-fake-device-for-media-stream'],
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
      permissions: ['camera'],
    })
    const errors = []
    for (const page of [laptop, phone]) {
      page.setDefaultTimeout(18000)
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
    await click(phone, 'Take photo')
    const photoSize = async (page) =>
      page.locator('.photo-preview img').evaluate(async (img) => {
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      })
    const captured = await photoSize(phone)
    assert.ok(captured.every((n) => n > 0))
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
    await click(laptop, 'End pairing')
    await phone.getByText('Pairing ended').waitFor()
    assert.deepEqual(errors, [])
  },
)
