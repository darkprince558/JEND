// Requires a running web build and JEND signaler. No file leaves the two
// browser contexts, except via the configured TURN relay when testing relay.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { readFile } = require('node:fs/promises')
const base = process.env.JEND_TEST_URL
test('browser transfer over the actual signaler', { skip: !base, timeout: 115000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  t.after(() => browser.close())
  const a = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const b = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const errors = []
  for (const p of [a, b]) {
    p.setDefaultTimeout(16000)
    p.on('pageerror', (e) => errors.push(e.message))
    await p.addInitScript(() => {
      const RTC = window.RTCPeerConnection
      window.RTCPeerConnection = class extends RTC {
        constructor(...args) {
          super(...args)
          this.addEventListener('connectionstatechange', async () => {
            if (this.connectionState !== 'connected') return
            const stats = await this.getStats()
            stats.forEach((r) => {
              if (r.type === 'transport' && r.selectedCandidatePairId) {
                const pair = stats.get(r.selectedCandidatePairId)
                window.route = [
                  stats.get(pair.localCandidateId).candidateType,
                  stats.get(pair.remoteCandidateId).candidateType,
                ]
              }
            })
          })
        }
      }
    })
  }
  for (const [name, buffer, text] of [
    ['東京 é.txt', Buffer.alloc(4194321, 51)],
    ['empty.bin', Buffer.alloc(0)],
    ['jend-text.txt', Buffer.from('Quick note 👋'), true],
  ]) {
    await a.goto(base)
    if (text) {
      await a.getByRole('button', { name: 'Text', exact: true }).click()
      await a.getByRole('textbox').fill(buffer.toString())
    } else
      await a
        .locator('input[type=file]:not([accept])')
        .setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
    await a.getByRole('button', { name: /Get code/i }).click()
    const code = await a.locator('.pair strong').innerText()
    await b.goto(base + '/receive?code=' + code)
    assert.equal(await b.getByRole('textbox').inputValue(), code)
    await b.getByRole('button', { name: 'Join transfer' }).click()
    if (text) {
      await b.getByRole('button', { name: 'Copy text' }).waitFor()
      assert.equal(await b.locator('pre').innerText(), buffer.toString())
    }
    const button = b.getByRole('button', { name: 'Save file' })
    await button.waitFor()
    await a.getByText('Received in the other browser').waitFor()
    const [download] = await Promise.all([b.waitForEvent('download'), button.click()])
    assert.equal(download.suggestedFilename(), name)
    assert.deepEqual(await readFile(await download.path()), buffer)
    assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const route = await b.evaluate(() => window.route)
    if (process.env.JEND_EXPECT_RELAY) assert.ok(route?.includes('relay'))
    console.log('Verified', buffer.length, 'bytes', route)
    if (text) {
      await b.getByRole('button', { name: 'Done' }).click()
      await b.getByLabel('Transfer code').fill(base + '/receive#code=' + code)
      const start = Date.now()
      await b.getByRole('button', { name: 'Join transfer' }).click()
      await b
        .getByRole('alert')
        .filter({ hasText: 'No active transfer' })
        .waitFor({ timeout: 3000 })
      console.log('Spent transfer code diagnosed in', Date.now() - start, 'ms')
    }
  }
  await b.goto(base)
  await b.getByRole('button', { name: 'Receive', exact: true }).click()
  await b.getByRole('textbox').fill('123')
  await b.getByRole('button', { name: 'Join transfer' }).click()
  await b.getByRole('alert').waitFor()
  assert.deepEqual(errors, [])
})

test('two-way chat, file save and disconnect', { skip: !base, timeout: 70000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  t.after(() => browser.close())
  const a = await browser.newPage()
  const b = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  // Exercise real OPFS storage and downloads without invoking the native save dialog.
  await a.addInitScript(() => {
    delete window.showSaveFilePicker
  })
  for (const p of [a, b]) {
    p.setDefaultTimeout(12000)
    await p.goto(base + '/connect')
    await p.getByText('Start chat').waitFor()
  }
  await a.getByText('Start chat').click()
  const code = await a.locator('.tn-invite strong').innerText()
  assert.match(code, /^[0-9a-f]{20}$/)
  await a.getByRole('button', { name: 'Copy link' }).waitFor()
  await b.getByLabel('Chat code').fill(base + '/connect#code=' + code)
  await b.getByRole('button', { name: 'Join' }).click()
  await a.getByRole('button', { name: /^Approve Guest-/ }).click()
  for (const p of [a, b]) await p.getByText('Connected', { exact: true }).waitFor()
  for (const [from, to, note] of [
    [a, b, 'Hi from desktop'],
    [b, a, 'Hi from phone'],
  ]) {
    await from.getByPlaceholder('Message').fill(note)
    await from.getByPlaceholder('Message').press('Enter')
    await to.getByRole('log').getByText(note, { exact: true }).waitFor()
    await from.getByRole('log').getByText('Delivered', { exact: true }).waitFor()
  }
  const aliases = await Promise.all([a, b].map((p) => p.locator('.tn-self bdi').innerText()))
  assert.notEqual(aliases[0], aliases[1])
  for (const [index, p] of [a, b].entries()) {
    const peer = p.locator('.tn-recipients').getByRole('button', { name: aliases[1 - index] })
    await peer.getByText('Relayed').waitFor()
  }
  for (const size of [0, 64003]) {
    const name = 'test-' + size + '.bin',
      buffer = Buffer.alloc(size, 93)
    await b
      .locator('input[type=file]:not([accept])')
      .setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
    const incoming = a.locator('.j-attachment').filter({ hasText: name })
    await incoming.getByRole('button', { name: 'Accept' }).click()
    await b
      .locator('.j-attachment')
      .filter({ hasText: name })
      .getByText(/Received/)
      .waitFor()
    const [download] = await Promise.all([
      a.waitForEvent('download'),
      a.locator('a[download="' + name + '"]').click(),
    ])
    assert.deepEqual(await readFile(await download.path()), buffer)
  }
  await b.getByRole('button', { name: 'Leave', exact: true }).click()
  await a.getByText('No one else is connected.', { exact: false }).waitFor()
})

test(
  'file queue, draft recovery, cancel and ZIP across phone and desktop',
  { skip: !base, timeout: 50000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const a = await browser.newPage({ viewport: { width: 360, height: 740 } })
    const b = await browser.newPage()
    for (const p of [a, b]) {
      p.setDefaultTimeout(9000)
      await p.goto(base)
    }
    const file = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })
    const picker = a.locator('input[type=file]:not([accept])')
    await picker.setInputFiles([file('alpha.txt'), file('beta.txt')])
    await picker.setInputFiles(file('alpha.txt'))
    await a.getByRole('alert').waitFor()
    assert.equal(await a.locator('.queue li').count(), 2)
    await picker.setInputFiles(file('gamma.txt'))
    await a.getByLabel('Remove beta.txt').click()
    const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
    await click(a, 'Receive')
    await click(a, 'Send')
    await click(a, 'Get code')
    await click(a, 'Cancel transfer')
    assert.equal(await a.locator('.queue li').count(), 2)
    await click(a, 'Get code')
    const code = await a.locator('.pair strong').innerText()
    await b.goto(base + '/receive#code=' + code)
    await click(b, 'Join transfer')
    const [download] = await Promise.all([b.waitForEvent('download'), click(b, 'Save file')])
    const { unzipSync } = require('../../web/node_modules/fflate')
    const entries = unzipSync(await readFile(await download.path()))
    assert.deepEqual(Object.keys(entries), ['alpha.txt', 'gamma.txt'])
    for (const [key, value] of Object.entries(entries))
      assert.equal(Buffer.from(value).toString(), key)
    await a.getByText('Received in the other browser').waitFor()
  },
)
