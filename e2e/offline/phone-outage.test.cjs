const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function pair(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  t.after(() => browser.close())
  const host = await browser.newPage()
  const phone = await browser.newPage()
  await host.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (v) => {
          window.invite = v
        },
      },
    })
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      createDataChannel(...args) {
        window.channel = super.createDataChannel(...args)
        return window.channel
      }
    }
    // Simulate a failed socket handshake while Wi-Fi itself stays up.
    window.handshakes = 0
    window.WebSocket = class extends window.WebSocket {
      constructor(url, ...args) {
        if (window.dropSignal && new URL(url).pathname.endsWith('/ws')) {
          window.handshakes++
          url = 'ws://127.0.0.1:1/ws'
        }
        super(url, ...args)
      }
    }
  })
  for (const p of [host, phone]) p.setDefaultTimeout(15000)
  await host.goto(base + '/receive')
  const invite = host.locator('.phone-invite')
  await invite.locator('svg:has(title)').first().waitFor()
  await button(invite, 'Copy link').click()
  await phone.goto(await host.evaluate(() => window.invite))
  await button(phone, 'Text').click()
  await phone.getByLabel('Text to send').fill('unsent draft')
  return { host, phone }
}

test(
  'phone pairing recovers after the laptop loses upstream access',
  {
    skip: !base,
    timeout: 48000,
  },
  async (t) => {
    const { host, phone } = await pair(t)
    await host.evaluate(() => {
      window.dropSignal = true
      window.channel.close()
    })
    await host.waitForFunction(() => window.handshakes >= 2, null, { timeout: 5500 })
    assert.equal(await host.evaluate(() => navigator.onLine), true)
    await host.evaluate(() => {
      window.dropSignal = false
    })
    await host.getByText('Phone connected', { exact: true }).waitFor()
    assert.equal(await phone.getByLabel('Text to send').inputValue(), 'unsent draft')
    assert.equal(await host.getByText('unsent draft').count(), 0)
    await button(phone, 'Send').click()
    await host.getByText('unsent draft', { exact: true }).waitFor()
    await phone.getByText('Sent', { exact: true }).waitFor()
  },
)

test(
  'phone pairing does not recreate a rejected host room',
  {
    skip: !base,
    timeout: 40000,
  },
  async (t) => {
    const { host } = await pair(t)
    let requests = 0
    await host.routeWebSocket('**/api/ws', (socket) => {
      requests++
      socket.onMessage(() => socket.close({ code: 4009, reason: 'already used' }))
    })
    await host.evaluate(() => window.channel.close())
    await button(host, 'New QR').waitFor({ timeout: 5000 })
    assert.equal(requests, 1)
  },
)
