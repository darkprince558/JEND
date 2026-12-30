const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const base = process.env.JEND_TEST_URL,
  cli = process.env.JEND_TEST_CLI || process.env.JEND_TEST_BIN
const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
async function setup(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  t.after(() => browser.close())
  const a = await browser.newPage({ viewport: { width: 390, height: 765 } })
  const b = await browser.newPage()
  for (const p of [a, b]) p.setDefaultTimeout(9000)
  await Promise.all([a.goto(base), b.goto(base + '/receive')])
  return { a, b }
}
async function send(a, secure) {
  await click(a, 'Text')
  await a.getByLabel('Text to send').fill('sample-note')
  await click(a, 'Transfer options')
  if (secure) {
    await click(a, 'High security')
    const gate = a.getByLabel('Sender approval')
    assert((await gate.isChecked()) && (await gate.isDisabled()))
  } else await a.getByLabel('Sender approval').check()
  if (process.env.JEND_PREVIEW_DIR)
    await a.screenshot({ path: path.join(process.env.JEND_PREVIEW_DIR, 'settings.png') })
  await click(a, 'Apply')
  await click(a, 'Get code')
  const token = await a.locator('.pair strong').innerText()
  if (process.env.JEND_PREVIEW_DIR)
    await a.screenshot({ path: path.join(process.env.JEND_PREVIEW_DIR, 'code.png') })
  assert.equal(token.length, secure ? 24 : 8)
  return token
}
async function join(b, token) {
  await b.getByLabel('Transfer code').clear()
  await b.getByLabel('Transfer code').pressSequentially(token)
  assert.equal(await b.getByLabel('Transfer code').inputValue(), token)
  await click(b, 'Join transfer')
}
test(
  'web: no offer or text before approval, decline consumes the request',
  { skip: !base, timeout: 45000 },
  async (t) => {
    const { a, b } = await setup(t)
    const signals = []
    a.on('websocket', (s) => s.on('framesent', (f) => signals.push(JSON.parse(f.payload).type)))
    const token = await send(a, true)
    // Toggle a letter instead of relying on random codes to contain uppercase.
    const wrongCase = token.replace(/[A-Za-z]/, (c) =>
      c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase(),
    )
    if (wrongCase !== token) {
      await join(b, wrongCase)
      await b.getByRole('alert').filter({ hasText: /no active transfer/i }).waitFor()
    }
    await join(b, token)
    const label = await a.locator('.approval-label').innerText()
    assert.equal(await b.locator('.approval-label').innerText(), label)
    assert(signals.includes('approval-pending'))
    assert(!signals.includes('offer'))
    await click(a, 'Decline')
    await b.getByRole('alert').filter({ hasText: /declined/i }).waitFor()
    assert(signals.includes('approval-declined'))
    assert(!signals.includes('offer'))
    signals.length = 0
    await a.reload()
    await b.reload()
    const standard = await send(a, false)
    await join(b, standard.toLowerCase())
    await a.locator('.approval-label').waitFor()
    if (process.env.JEND_PREVIEW_DIR)
      await a.screenshot({ path: path.join(process.env.JEND_PREVIEW_DIR, 'approve.png') })
    assert(!signals.includes('offer'))
    await click(a, 'Approve')
    await b.getByText('sample-note', { exact: true }).waitFor()
    assert(signals.includes('offer'))
  },
)
test(
  'CLI approval in both directions with website',
  { skip: !base || !cli, timeout: 55000 },
  async (t) => {
    const { a, b } = await setup(t)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jend-approval-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    function run(args) {
      const proc = spawn(cli, [...args, '--incognito', '--headless', '--timeout', '30s'], {
        cwd: dir,
        env: { ...process.env, HOME: dir, USERPROFILE: dir },
      })
      t.after(() => {
        if (proc.exitCode == null) proc.kill()
      })
      let log = ''
      for (const stream of [proc.stdout, proc.stderr]) stream.on('data', (d) => (log += d))
      const end = new Promise((r) => proc.on('exit', r))
      return {
        end,
        proc,
        async until(re) {
          for (let i = 0; i < 140; i++) {
            const m = log.match(re)
            if (m) return m[1]
            await new Promise((r) => setTimeout(r, 75))
          }
          throw Error('CLI did not reach ' + re + ' ' + log.replace(/Code:.*/g, '[hidden]'))
        },
      }
    }
    const src = run(['send', '--web', '--high-security', '--text', 'cli-note'])
    const code = await src.until(/Code: ([a-zA-Z0-9]{24})/)
    await join(b, code)
    const label = await src.until(/Compare label ([A-F0-9]{6})/)
    assert.equal(await b.locator('.approval-label').innerText(), label)
    src.proc.stdin.write('y\n')
    await b.getByText('cli-note', { exact: true }).waitFor()
    assert.equal(await src.end, 0)
    const token = await send(a, true)
    const dest = run(['receive', token])
    assert.equal(
      await dest.until(/sender: ([A-F0-9]{6})/),
      await a.locator('.approval-label').innerText(),
    )
    assert.equal((await fs.readdir(dir)).includes('jend-text.txt'), false)
    await click(a, 'Approve')
    await dest.until(/Saved: (jend-text.txt)/)
    assert.equal(await dest.end, 0)
    assert.equal(await fs.readFile(path.join(dir, 'jend-text.txt'), 'utf8'), 'sample-note')
    // Standard codes support either case in both directions. Verify whole
    // files, including a partial final chunk and a name collision on disk.
    await a.reload()
    await b.reload()
    const data = require('node:crypto').randomBytes(524311)
    await a.locator('input[type=file]:not([accept])').setInputFiles({
      name: 'sample.txt',
      mimeType: 'application/octet-stream',
      buffer: data,
    })
    await click(a, 'Get code')
    const standard = await a.locator('.pair strong').innerText()
    assert.match(standard, /^[A-Z2-9]{8}$/)
    await fs.writeFile(path.join(dir, 'sample.txt'), 'original')
    const recv = run(['receive', standard.toLowerCase()])
    await recv.until(/Saved: (sample)/)
    assert.equal(await recv.end, 0)
    assert.equal(await fs.readFile(path.join(dir, 'sample.txt'), 'utf8'), 'original')
    assert.deepEqual(await fs.readFile(path.join(dir, 'sample (1).txt')), data)
    const plain = run(['send', '--web', 'sample (1).txt'])
    const next = await plain.until(/Code: ([A-Z2-9]{8})[\r\n]/)
    await join(b, next.toLowerCase())
    const [download] = await Promise.all([b.waitForEvent('download'), click(b, 'Save file')])
    assert.deepEqual(await fs.readFile(await download.path()), data)
    assert.equal(await plain.end, 0)
  },
)
