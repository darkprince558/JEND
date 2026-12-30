// Run against either the Vite app or a local preview. Nothing is uploaded.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { chromium, webkit } = require('playwright')
const base = process.env.JEND_TEST_URL

function qrFixture(value) {
  const fromWeb = createRequire(resolve(__dirname, '../../web/package.json'))
  const { createElement } = fromWeb('react')
  const { renderToStaticMarkup } = fromWeb('react-dom/server')
  const { QRCodeSVG } = fromWeb('qrcode.react')
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value, size: 384, marginSize: 4 }))
  return svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
}

test(
  'local photo scanning returns editable QR data and printed text, and handles blank images',
  { skip: !base, timeout: 60000 },
  async (t) => {
    const browser = process.env.JEND_TEST_WEBKIT
      ? await webkit.launch()
      : await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    // Only same-origin GETs may be used for the web app and language model.
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (
        !['data:', 'blob:'].includes(url.protocol) &&
        (url.origin !== new URL(base).origin || request.method() !== 'GET')
      )
        errors.push(request.url())
    })
    for (const [kind, value] of [
      ['qr', 'HELLO JEND QR 5678'],
      ['print', 'JEND 4291'],
      ['blank', ''],
    ]) {
      await page.goto(base)
      const png = await page.evaluate(
        async ({ svg, value }) => {
          const c = document.createElement('canvas')
          c.width = svg ? 384 : 1100
          c.height = svg ? 384 : 260
          const g = c.getContext('2d')
          g.fillStyle = 'white'
          g.fillRect(0, 0, c.width, c.height)
          if (svg) {
            const image = new Image()
            image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
            await image.decode()
            g.drawImage(image, 0, 0)
          } else {
            g.fillStyle = 'black'
            g.font = '72px sans-serif'
            g.fillText(value, 40, 144)
          }
          return c.toDataURL().split(',')[1]
        },
        { svg: kind === 'qr' ? qrFixture(value) : '', value },
      )
      await page
        .locator('input[type=file]:not([accept])[multiple]')
        .first()
        .setInputFiles({
          name: kind + '.png',
          buffer: Buffer.from(png, 'base64'),
          mimeType: 'image/png',
        })
      await page.getByRole('button', { name: 'Scan text & QR' }).click()
      if (value) {
        const note = page.getByRole('textbox', { name: 'Text to send' })
        assert.equal(await note.inputValue(), value)
        await note.fill('Checked')
        assert.equal(await note.inputValue(), 'Checked')
      } else {
        await page.getByRole('alert').filter({ hasText: 'No text or QR found' }).waitFor()
        await page.getByRole('button', { name: 'Get code' }).waitFor()
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    assert.deepEqual(errors, [])
  },
)
