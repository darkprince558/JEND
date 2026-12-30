const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFile } = require('node:fs/promises')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'custom output, bounded shares, receiver filters and local save copies',
  { skip: !base, timeout: 90000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const a = await browser.newPage({ viewport: { width: 1280, height: 850 } })
    const b = await browser.newPage({ viewport: { width: 360, height: 700 } })
    const errors = []
    for (const p of [a, b]) {
      p.setDefaultTimeout(12000)
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('dialog', (d) => d.accept())
    }
    const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
    const options = (p) => click(p, 'Transfer options')
    const select = (p, name, v) => p.getByRole('combobox', { name, exact: true }).selectOption(v)
    const code = () => a.locator('.pair strong').innerText()
    const join = async (token) => {
      await b.getByLabel('Transfer code').fill(token)
      await click(b, 'Join transfer')
    }
    const download = async (name) => {
      const [d] = await Promise.all([b.waitForEvent('download'), click(b, 'Save file')])
      assert.equal(d.suggestedFilename(), name)
      return readFile(await d.path())
    }
    await Promise.all([a.goto(base), b.goto(base + '/receive')])
    const bytes = await a.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 640
      return canvas.toDataURL().split(',')[1]
    })
    await a.locator('input[type=file]:not([accept])').setInputFiles({
      name: 'test.png',
      mimeType: 'image/png',
      buffer: Buffer.from(bytes, 'base64'),
    })
    await options(a)
    await click(a, 'More recipients')
    await click(a, '3 words')
    await click(a, '1 min')
    if (process.env.JEND_TEST_OPTIONS_RELAY) {
      await click(a, 'Connection')
      await click(a, 'Relay only')
    }
    await click(a, 'File options')
    await a.getByLabel('File name', { exact: true }).fill('demo.png')
    await select(a, 'Convert photo', 'jpeg')
    await select(a, 'Longest edge', '640')
    await click(a, 'Apply')
    await click(a, 'Get code')
    const first = await code()
    assert.match(first, /^[a-z]+-[a-z]+-[a-z]+$/)
    await b
      .getByLabel('Transfer code')
      .fill(new URL(base).origin + '/receive#code=' + first.toUpperCase())
    await options(b)
    await click(b, 'Files only')
    await b.getByLabel('Show photo previews').uncheck()
    if (process.env.JEND_TEST_OPTIONS_RELAY) {
      await click(b, 'Connection')
      await click(b, 'Relay only')
    }
    await click(b, 'Apply')
    assert.equal(await b.getByLabel('Transfer code').inputValue(), first)
    await click(b, 'Join transfer')
    const firstFile = await download('demo.jpg')
    assert.equal(firstFile.readUInt16BE(0), 0xffd8)
    const dimensions = await b.evaluate(async (data) => {
      const decoded = await createImageBitmap(new Blob([new Uint8Array(data)]))
      return [decoded.width, decoded.height]
    }, Array.from(firstFile))
    assert.deepEqual(dimensions, [640, 320])
    await click(b, 'Save options')
    await b.getByLabel('File name', { exact: true }).fill('local.jpg')
    await b.getByLabel('Pack as ZIP').check()
    await select(b, 'Compression', '9')
    await click(b, 'Prepare copy')
    await b.getByRole('button', { name: 'Restore original' }).waitFor()
    assert.equal((await download('local.zip')).readUInt16BE(0), 0x504b)
    await click(b, 'Restore original')
    assert.deepEqual(await download('demo.jpg'), firstFile)
    await click(b, 'Done')
    await click(a, 'Next code')
    const second = await code()
    assert.notEqual(first, second)
    await options(b)
    await b.getByLabel('Show photo previews').check()
    await click(b, 'Apply')
    await join(second)
    await click(b, 'Enlarge image')
    const viewer = b.getByRole('dialog', { name: 'Image viewer' })
    await click(b, 'Actual size')
    assert.equal(await viewer.locator('output').innerText(), '100%')
    await click(b, 'Zoom in')
    assert.equal(await viewer.locator('output').innerText(), '140%')
    await click(b, 'Fit image')
    await b.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    assert.deepEqual(await download('demo.jpg'), firstFile)
    await a.getByText('2 of 2 shares used').waitFor()
    assert.equal(await a.getByRole('button', { name: 'Next code' }).count(), 0)
    await click(b, 'Done')
    await click(a, 'Send another')
    await click(a, 'Text')
    await a.getByLabel('Text to send').fill('test')
    await options(a)
    await a.getByRole('spinbutton').fill('0.000001')
    await click(a, 'Apply')
    await click(a, 'Get code')
    assert.match(await a.getByRole('alert').innerText(), /Increase/)
    await options(a)
    await click(a, 'Reset')
    await click(a, 'Apply')
    await click(a, 'Get code')
    await join((await code()).toLowerCase())
    assert.match(await b.getByRole('alert').innerText(), /files only/)
    assert.equal(await b.getByText('Save file').count(), 0)
    assert.deepEqual(errors, [])
  },
)
