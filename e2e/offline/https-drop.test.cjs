// Opt in only against a test deployment with /api/drop and a disposable Redis.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { once } = require('node:events')
const { createInterface } = require('node:readline')
const playwright = require('playwright')

const base = process.env.JEND_TEST_URL
const cli = process.env.JEND_TEST_BIN
const skip = process.env.JEND_TEST_DROP !== '1' || !base
const engine = process.env.JEND_DROP_BROWSER || 'chromium'
const note = 'Offline chemistry notes · ǅ ☘'
const filename = 'private-exercise.bin'
const delivered = 'Received on the other device'
const button = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => button(p, name).click()
const op = (r) => new URL(r.url()).pathname === '/api/drop' && r.postDataJSON()?.op

async function setup(t) {
  const browser = await playwright[engine].launch({
    executablePath: engine === 'chromium' ? process.env.CHROMIUM_PATH || undefined : undefined,
  })
  t.after(() => browser.close())
  return async (mobile = false) => {
    const p = await browser.newPage(mobile ? { viewport: { width: 375, height: 740 } } : {})
    p.setDefaultTimeout(15000)
    await p.addInitScript(() => {
      for (const api of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebSocket'])
        Object.defineProperty(window, api, { value: undefined })
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (s) => {
            window.copied = s
          },
        },
      })
    })
    const requests = []
    p.on('request', (r) => requests.push(r))
    p.operations = () => requests.map(op).filter(Boolean)
    p.checkWire = (link) => {
      const key = new URL(link).hash.split('.')[1]
      assert(key && key.length === 43, 'expected a private link')
      for (const r of requests) {
        const wire = [r.url(), JSON.stringify(r.headers()), r.postData()].join(' ')
        for (const content of [key, note, filename, Buffer.from(note).toString('base64url')])
          assert(!wire.includes(content), 'sensitive value on wire')
        if (!op(r)) continue
        assert.equal(r.method(), 'POST')
        assert(r.url() === new URL('/api/drop', base).href, 'unexpected drop endpoint')
      }
    }
    return p
  }
}

async function prepare(p, data) {
  await p.goto(base)
  if (data) {
    await p.locator('input[type=file]:not([accept])').setInputFiles({
      name: filename,
      mimeType: 'application/octet-stream',
      buffer: data,
    })
  } else {
    await click(p, 'Text')
    await p.getByLabel('Text to send').fill(note)
  }
  await click(p, 'Use HTTPS')
  await button(p, 'Create private link').waitFor()
  assert.deepEqual(p.operations(), [], 'never upload before explicit consent')
  await click(p, 'Create private link')
}

async function send(p, data) {
  await prepare(p, data)
  const error = p.getByRole('alert').first()
  await button(p, 'Copy link').or(error).first().waitFor()
  if (await error.isVisible()) throw new Error('Create failed. ' + (await error.innerText()))
  await click(p, 'Copy link')
  await p.waitForFunction(() => !!window.copied)
  const link = await p.evaluate(() => window.copied)
  assert(new URL(link).origin === new URL(base).origin)
  assert.equal(await p.getByText(delivered).count(), 0)
  return link
}

async function receive(p, link) {
  await p.goto(link)
  await button(p, 'Receive securely').waitFor()
  await p.waitForFunction(() => !location.hash)
  assert.deepEqual(p.operations(), [], 'link previews cannot claim the transfer')
  await click(p, 'Receive securely')
}

async function download(p, bytes) {
  await p.getByText('Ready to save', { exact: true }).waitFor()
  const [file] = await Promise.all([p.waitForEvent('download'), click(p, 'Save file')])
  assert.equal(file.suggestedFilename(), filename)
  assert(bytes.equals(await readFile(await file.path())), 'download did not match')
}

async function unavailable(p, link) {
  await receive(p, link)
  await p.getByRole('alert').filter({ hasText: /ask for a new link/i }).waitFor()
  assert.deepEqual(p.operations(), ['claim'], 'consumed links must stop at claim')
  assert.equal(await button(p, 'Save file').count(), 0)
  assert.equal(await p.getByText(note).count(), 0)
}

test(
  'HTTPS without WebRTC or sockets: byte-exact multi-chunk file, single use',
  {
    skip,
    timeout: 60000,
  },
  async (t) => {
    const page = await setup(t)
    const sender = await page(true)
    const receiver = await page()
    const bytes = randomBytes(262144 + 17)
    const link = await send(sender, bytes)
    await receive(receiver, link)
    await download(receiver, bytes)
    await sender.getByText(delivered).waitFor()
    assert.equal(sender.operations().filter((s) => s === 'put').length, 3)
    assert(receiver.operations().includes('ack'))
    sender.checkWire(link)
    receiver.checkWire(link)
    await unavailable(await page(), link)
  },
)

test(
  'HTTPS text is copyable and encrypted in transit, cancellation disables a fresh link',
  {
    skip,
    timeout: 60000,
  },
  async (t) => {
    const page = await setup(t)
    const sender = await page()
    const receiver = await page(true)
    const link = await send(sender)
    await receive(receiver, link)
    await receiver.getByText('Text received', { exact: true }).waitFor()
    await click(receiver, 'Copy text')
    assert.equal(await receiver.evaluate(() => window.copied), note)
    await sender.getByText(delivered).waitFor()
    sender.checkWire(link)
    receiver.checkWire(link)

    const other = await page()
    const cancelled = await send(other)
    const [reply] = await Promise.all([
      other.waitForResponse((r) => op(r.request()) === 'cancel'),
      click(other, 'Cancel transfer'),
    ])
    assert(reply.ok())
    await unavailable(await page(), cancelled)
  },
)

test(
  'blocked HTTPS endpoint shows a failure without claiming delivery',
  {
    skip,
    timeout: 40000,
  },
  async (t) => {
    const page = await setup(t)
    const sender = await page()
    await sender.route('**/api/drop', (r) =>
      r.fulfill({ status: 403, contentType: 'text/html', body: 'Blocked by policy' }),
    )
    await prepare(sender)
    await sender.getByRole('alert').filter({ hasText: /access denied/i }).waitFor()
    assert.deepEqual(sender.operations().filter((op) => op !== 'cancel'), ['create'],
      'policy denial allows cleanup only')
    assert.equal(await button(sender, 'Copy link').count(), 0)
    assert.equal(await sender.getByText(delivered).count(), 0)
  },
)

test(
  'HTTPS between CLI and web in both directions without WebRTC or sockets',
  {
    skip: skip || !cli || !['localhost', '127.0.0.1'].includes(new URL(base).hostname),
    timeout: 65000,
  },
  async (t) => {
    const page = await setup(t)
    const dir = await mkdtemp(join(tmpdir(), 'jend-https-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    function run(args) {
      const child = spawn(cli, ['https', ...args], {
        cwd: dir,
        env: {
          ...process.env,
          HOME: dir,
          USERPROFILE: dir,
          JEND_HTTPS_ORIGIN: new URL(base).origin,
        },
      })
      t.after(() => {
        if (child.exitCode === null) child.kill()
      })
      child.stderr.resume()
      return { child, done: once(child, 'exit') }
    }
    const bytes = randomBytes(262145)
    await writeFile(join(dir, filename), bytes)
    const src = run(['send', filename])
    const lines = createInterface({ input: src.child.stdout })
    const [link] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) })
    const receiver = await page()
    await receive(receiver, link)
    await download(receiver, bytes)
    assert.equal((await src.done)[0], 0)
    receiver.checkWire(link)

    const sender = await page()
    const invite = await send(sender)
    const dst = run(['receive', '--dir', dir])
    dst.child.stdin.end(invite + '\n')
    assert.equal((await dst.done)[0], 0)
    assert.equal(await readFile(join(dir, 'message.txt'), 'utf8'), note)
    await sender.getByText(delivered).waitFor()
    sender.checkWire(invite)
  },
)
