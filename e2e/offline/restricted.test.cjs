const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'paired browsers with no usable ICE route explain network failure on both ends',
  { skip: !base, timeout: 45000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const sender = await browser.newPage()
    const receiver = await browser.newPage()
    for (const page of [sender, receiver]) {
      await page.addInitScript(() => {
        window.RTCPeerConnection = class extends window.RTCPeerConnection {
          constructor() {
            super({ iceServers: [], iceTransportPolicy: 'relay' })
          }
          setConfiguration(config) {
            super.setConfiguration({ ...config, iceServers: [], iceTransportPolicy: 'relay' })
          }
        }
      })
    }
    const uploads = []
    for (const page of [sender, receiver])
      page.on('request', (r) => {
        if (new URL(r.url()).pathname === '/api/drop') uploads.push(r.method())
      })
    await sender.goto(base)
    await sender.getByRole('button', { name: 'Text', exact: true }).click()
    await sender.getByRole('textbox').fill('Unsent note')
    await sender.getByRole('button', { name: 'Get code' }).click()
    const code = await sender.locator('.pair strong').innerText()
    await receiver.goto(base + '/receive#code=' + code)
    await receiver.getByRole('button', { name: 'Join transfer' }).click()
    await receiver.getByText('Connecting…', { exact: true }).waitFor({ timeout: 5000 })
    const errors = await Promise.all(
      [sender, receiver].map((page) =>
        page.getByRole('alert').first().innerText({ timeout: 21000 }),
      ),
    )
    console.log('Paired without a route', errors)
    for (const error of errors) assert.match(error, /network/i)
    assert.equal(await sender.getByText('Received on the other device').count(), 0)
    assert.equal(await receiver.getByRole('button', { name: 'Save file' }).count(), 0)
    assert.equal(await sender.getByRole('textbox').inputValue(), 'Unsent note')
    await receiver.getByText(/ask the sender for an HTTPS link/).waitFor()
    await sender.getByRole('button', { name: 'Use HTTPS' }).click()
    await sender.getByRole('button', { name: 'Create private link' }).waitFor()
    assert.deepEqual(uploads, [], 'failed WebRTC never authorizes an upload')
    await sender.getByRole('button', { name: 'Back', exact: true }).click()
    assert.equal(await sender.getByRole('textbox').inputValue(), 'Unsent note')
  },
)
