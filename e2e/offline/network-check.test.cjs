const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'connection check opens only on demand, sends no room data and can recover from failure',
  { skip: !base, timeout: 40000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const p = await browser.newPage({
      viewport: { width: 320, height: 568 },
      reducedMotion: 'reduce',
    })
    p.setDefaultTimeout(10000)
    const calls = []
    await p.addInitScript(() => {
      const Socket = window.WebSocket
      window.checks = []
      window.probeSends = 0
      window.WebSocket = class extends Socket {
        constructor(url, ...args) {
          const path = new URL(url).pathname
          const signal = path === '/api/ws' || path === '/ws'
          if (signal && window.blockSignal) throw new Error('Blocked')
          super(url, ...args)
          if (signal) window.checks.push(this)
        }
        send(data) {
          if (window.checks.includes(this)) {
            window.probeSends++
            throw new Error('The check must not send a message')
          }
          super.send(data)
        }
      }
    })
    p.on('pageerror', (error) => calls.push(error.message))
    p.on('request', (request) => {
      if (['/api/turn', '/turn-auth'].includes(new URL(request.url()).pathname))
        calls.push('Requested TURN credentials')
    })
    await p.goto(base)
    const more = p.getByLabel('More options')
    const dialog = p.getByRole('dialog', { name: 'Connection check' })
    const button = (name) => p.getByRole('button', { name, exact: true })
    const time = dialog.getByText(/^\d+ ms$/)
    await more.click()
    assert.equal(await p.evaluate(() => window.checks.length), 0)
    await button('Check connection').click()
    await time.waitFor()
    await p.waitForFunction(() => window.checks.length === 1 && window.checks[0].readyState === 3)
    assert.ok(
      await dialog.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && !el.getAnimations({ subtree: true }).length,
      ),
    )
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(await more.evaluate((el) => el === document.activeElement))
    await p.evaluate(() => {
      window.blockSignal = true
    })
    await more.click()
    await button('Check connection').click()
    await dialog.getByText('Unreachable').waitFor()
    if (process.env.JEND_TEST_DROP === '1')
      await dialog.getByText('Accessible', { exact: true }).waitFor()
    await p.evaluate(() => {
      window.blockSignal = false
    })
    await button('Check again').click()
    await time.waitFor()
    assert.equal(await p.evaluate(() => window.checks.length), 2)
    await button('Close').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await p.evaluate(() => window.probeSends), 0)
    assert.deepEqual(calls, [])
  },
)

test(
  'optional relay test distinguishes a successful allocation, a blocked path and a credential failure',
  { skip: !base, timeout: 55000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 320, height: 568 } })
    p.setDefaultTimeout(15000)
    await p.addInitScript(() => {
      window.probes = []
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(config) {
          super(config)
          window.probes.push(this)
        }
        setConfiguration(config) {
          super.setConfiguration(window.denyRelay ? { ...config, iceServers: [] } : config)
        }
      }
    })
    await p.goto(base)
    const button = (name) => p.getByRole('button', { name, exact: true })
    await p.getByLabel('More options').click()
    await button('Check connection').click()
    const dialog = p.getByRole('dialog', { name: 'Connection check' })
    await button('Test relay').waitFor()
    assert.equal(await p.evaluate(() => window.probes.length), 0)
    await button('Test relay').click()
    await dialog.getByText('Reachable', { exact: true }).waitFor()
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.deepEqual(
      await p.evaluate(() =>
        window.probes.map((pc) => [pc.getConfiguration().iceTransportPolicy, pc.signalingState]),
      ),
      [['relay', 'closed']],
    )
    await p.evaluate(() => {
      window.denyRelay = true
    })
    await button('Check again').click()
    await button('Test relay').click()
    await dialog.getByText('No route', { exact: true }).waitFor()
    await p.route(/\/(api\/turn|turn-auth)$/, (r) => r.abort())
    await button('Check again').click()
    await button('Test relay').click()
    await dialog.getByText('Unavailable', { exact: true }).waitFor()
    assert.equal(await p.evaluate(() => window.probes.length), 2)
  },
)
