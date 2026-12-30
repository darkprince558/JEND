// Requires a web build backed by a real signaler. All data is synthetic.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const { chromium } = require('playwright')

const base = process.env.JEND_TEST_URL
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const pane = (page) => page.getByRole('tabpanel')
const tab = (page, name, selected) =>
  page.getByRole('tab', { name: new RegExp('^' + name + '$', 'i'), selected })

async function openTab(page, name, touch = false) {
  const target = tab(page, name)
  if (touch) await target.tap()
  else await target.click()
  await tab(page, name, true).waitFor()
  await pane(page).waitFor()
  assert.equal(new URL(page.url()).pathname, '/console')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}

async function copy(device, name) {
  await device.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
  await device.bringToFront()
  await button(pane(device), name).click()
  await button(pane(device), 'Copied').waitFor()
  return device.evaluate(() => navigator.clipboard.readText())
}

async function pages(t, mobile) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  })
  const errors = []
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  const desktop = { viewport: { width: 1280, height: 800 } }
  const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true }
  const device = await browser.newPage(mobile ? phone : desktop)
  const peer = await browser.newPage(mobile ? desktop : phone)
  for (const page of [device, peer]) {
    page.setDefaultTimeout(15000)
    page.on('pageerror', (error) => errors.push(error.message))
  }
  await device.goto(base + '/console')
  return { device, peer }
}

test('console buttons, keyboard and guide reach the same screens', {
  skip: !base,
  timeout: 45000,
}, async (t) => {
  const { device } = await pages(t, false)
  for (const [control, screen] of [
    ['A · Send', 'Send'],
    ['B · Receive', 'Receive'],
    ['Left · Send', 'Send'],
    ['Return to terminal', 'Terminal'],
    ['Open Guide', 'Guide'],
  ]) {
    await button(device, control).click()
    await tab(device, screen, true).waitFor()
  }
  await pane(device).getByRole('button', { name: /^Install/i }).click()
  await tab(device, 'Install', true).waitFor()
  await button(pane(device), 'Windows').click()
  await button(pane(device), 'Update').click()
  await pane(device).getByText('scoop update jend').waitFor()
  await button(pane(device), 'Back to install').click()
  await button(pane(device), 'macOS').click()
  await button(pane(device), 'Uninstall').click()
  await pane(device).getByText('brew uninstall jend').waitFor()
  await tab(device, 'Install').press('ArrowRight')
  await tab(device, 'Guide', true).waitFor()
  await device.keyboard.press('Home')
  await tab(device, 'Terminal', true).waitFor()
  await button(device, 'Focus mode').click()
  await device.keyboard.press('Escape')
  await button(device, 'Focus mode').waitFor()
})

test('terminal opens a code for confirmation without saving it in history', {
  skip: !base,
  timeout: 45000,
}, async (t) => {
  const { device } = await pages(t, false)
  await openTab(device, 'Terminal')
  const input = pane(device).getByRole('textbox', { name: 'Terminal command or code' })
  await input.fill('jend receive AbCd23')
  await input.press('Enter')
  await button(pane(device), 'Join transfer').waitFor()
  assert.equal(await pane(device).getByLabel('Transfer code').inputValue(), 'AbCd23')
  await openTab(device, 'Terminal')
  const log = pane(device).getByRole('log', { name: 'Command history' })
  assert.doesNotMatch(await log.innerText(), /AbCd23/)
  await input.press('ArrowUp')
  assert.equal(await input.inputValue(), 'receive')
  await input.fill('system')
  await input.press('Enter')
  await button(pane(device), 'Check connection').click()
  await pane(device).getByText(/Signaling server reached in \d+ ms/).waitFor()
})

test('console keeps a file and a live invitation across navigation', {
  skip: !base,
  timeout: 75000,
}, async (t) => {
  const { device, peer } = await pages(t, false)
  await openTab(device, 'Send')
  const name = '東京 é.bin'
  const buffer = Buffer.alloc(262147, 79)
  const [chooser] = await Promise.all([
    device.waitForEvent('filechooser'),
    button(pane(device), 'Choose files').click(),
  ])
  await chooser.setFiles({ name, buffer, mimeType: 'application/octet-stream' })
  await pane(device).getByLabel('Remove ' + name).waitFor()
  await openTab(device, 'Receive')
  await openTab(device, 'Send')
  await pane(device).getByLabel('Remove ' + name).waitFor()
  await button(pane(device), 'Get code').click()
  const code = await pane(device).locator('.pair strong').innerText()
  await button(device, 'Focus mode').click()
  assert.equal(await pane(device).locator('.pair strong').innerText(), code)
  await button(device, 'Show console').click()
  await openTab(device, 'Guide')

  // Joining while Send is hidden catches remounts that close the room.
  await peer.goto(base + '/receive#code=' + code)
  await button(peer, 'Join transfer').click()
  const [download] = await Promise.all([
    peer.waitForEvent('download'),
    button(peer, 'Save file').click(),
  ])
  assert.equal(download.suggestedFilename(), name)
  assert.deepEqual(await readFile(await download.path()), buffer)
  await openTab(device, 'Send')
  await pane(device).getByText('Received on the other device').waitFor()
})

test('leaving Send releases the camera until the user resumes', {
  skip: !base,
  timeout: 45000,
}, async (t) => {
  const { device } = await pages(t, true)
  await device.bringToFront()
  await device.evaluate(require('./camera-fixture.js'))
  await openTab(device, 'Send', true)
  await button(pane(device), 'Camera').tap()
  const liveTrack = () => device.waitForFunction(() => {
    const video = document.querySelector('[role="tabpanel"]:not([hidden]) video')
    const track = video?.srcObject?.getVideoTracks()[0]
    return video?.videoWidth && track?.readyState === 'live' && track
  })
  const track = await liveTrack()
  assert.equal(await device.evaluate(() => window.cameraCount), 1)
  await openTab(device, 'Guide', true)
  await device.waitForFunction((track) => track.readyState === 'ended', track)
  await openTab(device, 'Send', true)
  const resume = button(pane(device), 'Resume camera')
  await resume.waitFor()
  assert.equal(await device.evaluate(() => window.cameraCount), 1)
  await resume.tap()
  const resumed = await liveTrack()
  assert.equal(await device.evaluate(() => window.cameraCount), 2)
  await button(pane(device), 'Close camera').tap()
  await device.waitForFunction((track) => track.readyState === 'ended', resumed)
})

test('phone console reaches every tab, isolates drafts and receives a web note', {
  skip: !base,
  timeout: 75000,
}, async (t) => {
  const { device, peer } = await pages(t, true)
  await openTab(device, 'Send', true)
  await button(pane(device), 'Text').tap()
  const draft = 'Keep this draft ✨'
  await pane(device).getByLabel('Text to send').fill(draft)
  await openTab(device, 'Guide', true)
  // A background sender must not ingest clipboard data from unrelated panels.
  await pane(device).evaluate((panel) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'Unrelated clipboard data')
    panel.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
  })
  for (const name of ['System', 'Install', 'Chat', 'Phone', 'Terminal', 'Send']) {
    await openTab(device, name, true)
  }
  assert.equal(await pane(device).getByLabel('Text to send').inputValue(), draft)

  const note = 'Web to console 👋'
  await peer.goto(base)
  await button(peer, 'Text').click()
  await peer.getByLabel('Text to send').fill(note)
  await button(peer, 'Get code').click()
  const code = await peer.locator('.pair strong').innerText()
  await openTab(device, 'Receive', true)
  await pane(device).getByLabel('Transfer code').fill(base + '/receive#code=' + code)
  await button(pane(device), 'Join transfer').tap()
  await button(pane(device), 'Copy text').waitFor()
  await peer.getByText('Received on the other device').waitFor()
  assert.equal(await pane(device).locator('pre').innerText(), note)
  assert.equal(await copy(device, 'Copy text'), note)
  await button(pane(device), 'Done').tap()
  assert.equal(await pane(device).getByLabel('Transfer code').inputValue(), '')
  await pane(device).getByLabel('Transfer code').fill(code)
  await button(pane(device), 'Join transfer').tap()
  await pane(device).getByRole('alert').filter({ hasText: 'No active transfer' }).waitFor({
    timeout: 3000,
  })
})

test('console and browser chat share messages, file receipts and disconnects', {
  skip: !base,
  timeout: 75000,
}, async (t) => {
  const { device, peer } = await pages(t, false)
  await openTab(device, 'Chat')
  const chat = pane(device).locator('.retro-chat')
  await button(chat, 'Start chat').click()
  const code = await chat.locator('.tn-invite strong').innerText()
  assert.match(code, /^[0-9a-f]{20}$/)
  // Exercise browser storage and download without an OS file picker.
  await peer.addInitScript(() => {
    delete window.showSaveFilePicker
  })
  const invite = await copy(device, 'Copy link')
  assert.equal(invite, base + '/connect#code=' + code)
  await peer.goto(invite)
  await button(peer, 'Join').tap()
  await chat.getByRole('button', { name: /^Approve Guest-/ }).click()
  for (const scope of [chat, peer]) {
    await scope.getByText('Connected', { exact: true }).waitFor()
  }
  await chat.getByPlaceholder('Message').fill('Hello phone')
  await chat.getByPlaceholder('Message').press('Enter')
  await peer.getByRole('log').getByText('Hello phone').waitFor()
  await chat.getByRole('log').getByText('Delivered').waitFor()
  await openTab(device, 'Terminal')
  await peer.getByPlaceholder('Message').fill('Hello console')
  await button(peer, 'Send message').tap()
  await openTab(device, 'Chat')
  await chat.getByRole('log').getByText('Hello console').waitFor()

  const name = 'Chat note.bin'
  const buffer = Buffer.alloc(65541, 83)
  const [chooser] = await Promise.all([
    device.waitForEvent('filechooser'),
    button(chat, 'Attach files').click(),
  ])
  await chooser.setFiles({ name, buffer, mimeType: 'application/octet-stream' })
  await button(peer, 'Accept').tap()
  const [download] = await Promise.all([
    peer.waitForEvent('download'),
    peer.locator('a[download="' + name + '"]').tap(),
  ])
  assert.deepEqual(await readFile(await download.path()), buffer)
  await chat.locator('.tn-own .j-attachment').filter({ hasText: name }).getByText(/Received/i).waitFor()
  await button(peer, 'Discard local copy').tap()
  await button(peer, 'Leave').tap()
  await chat.getByText('No one else is connected.').waitFor()
  await button(chat, 'Leave').click()
  await button(chat, 'Start chat').waitFor()
})

test('a phone pairs through the rendered console QR and delivers a note to an inactive tab', {
  skip: !base,
  timeout: 75000,
}, async (t) => {
  const { device, peer } = await pages(t, false)
  await openTab(device, 'Phone')
  const qr = pane(device).locator('.phone-invite svg:has(title)')
  const png = await qr.screenshot({ animations: 'disabled' })
  // Decode the visible pixels, not an internal React prop or a clipboard substitute.
  const { data, width, height } = await device.evaluate(async (base64) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + base64
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    return { data: Array.from(ctx.getImageData(0, 0, width, height).data), width, height }
  }, png.toString('base64'))
  const jsQR = createRequire(require.resolve('../../web/package.json'))('jsqr')
  const decoded = jsQR(new Uint8ClampedArray(data), width, height)
  assert.ok(decoded, 'Console phone QR must be readable at its displayed size')
  const link = new URL(decoded.data)
  assert.equal(link.origin, new URL(base).origin)
  assert.equal(link.pathname, '/phone')
  assert.match(link.hash, /^#code=[0-9a-f]{32}$/)
  await peer.goto(link.href)
  await pane(device).getByText('Phone connected').waitFor()
  await openTab(device, 'Guide')
  await button(peer, 'Text').tap()
  const note = 'Pair once and paste 📐'
  await peer.getByLabel('Text to send').fill(note)
  await button(peer, 'Send').tap()
  await peer.getByText('Sent', { exact: true }).waitFor()
  await openTab(device, 'Phone')
  assert.equal(await pane(device).locator('pre').textContent(), note)
  assert.equal(await copy(device, 'Copy text'), note)
  await button(pane(device), 'End pairing').click()
  await peer.getByText('Pairing ended').waitFor()
})
