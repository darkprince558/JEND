const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test('file drops stay local until confirmed and respect reduced motion',
  { skip: !base, timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
    t.after(() => browser.close())
    const p = await browser.newPage({ reducedMotion: 'no-preference' })
    p.setDefaultTimeout(5000)
    const connections = []
    p.on('websocket', (ws) => connections.push(ws.url()))
    await p.goto(base)
    await p.getByRole('button', { name: 'Choose files' }).waitFor()
    const initial = connections.length // Vite may have opened its own socket.
    const dataTransfer = await p.evaluateHandle(() => {
      const data = new DataTransfer()
      data.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }))
      return data
    })
    const drag = (kind) => p.locator('body').dispatchEvent(kind, { dataTransfer })
    const target = p.getByRole('status').filter({ hasText: 'Drop to add files' })
    const animations = () => target.evaluate((el) => el.getAnimations({ subtree: true }).length)
    await drag('dragover')
    assert.ok((await animations()) > 0)
    await drag('dragleave')
    await target.waitFor({ state: 'hidden' })
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p.setViewportSize({ width: 320, height: 568 })
    await drag('dragover')
    assert.equal(await animations(), 0)
    await drag('drop')
    await target.waitFor({ state: 'hidden' })
    await p.getByRole('button', { name: 'Get code' }).waitFor()
    assert.equal(await p.locator('.queue li').count(), 1)
    assert.match(await p.locator('.queue li').innerText(), /notes\.txt/)
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.equal(connections.length, initial)
  },
)
