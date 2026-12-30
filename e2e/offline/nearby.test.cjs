// Runs three isolated, loopback-only CLI profiles. No clipboard or LAN access.
const { test } = require('node:test')
const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const bin = process.env.JEND_TEST_BIN

test(
  'private dashboard, favorites, batch delivery and clipboard consent',
  { skip: !bin, timeout: 70000 },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jend-near-'))
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
    const errors = []
    const services = []
    t.after(async () => {
      await browser.close()
      for (const child of services) if (child.exitCode === null) child.kill()
      await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
    })
    async function device(name) {
      const dir = path.join(root, name)
      const child = spawn(bin, [
        'nearby',
        '--local-only',
        '--name',
        name,
        '--profile',
        dir + '-profile',
        '--dir',
        dir,
      ])
      services.push(child)
      let out = ''
      child.stdout.on('data', (b) => (out += b))
      child.stderr.on('data', (b) => (out += b))
      for (let n = 0; n < 100 && !out.includes('/nearby#'); n++)
        await new Promise((r) => setTimeout(r, 70))
      assert.ok(out.includes('/nearby#'), 'nearby did not start')
      const url = out.match(/http:\/\/\S+/)[0]
      const p = await browser.newPage({
        viewport: name === 'Birch' ? { width: 390, height: 844 } : { width: 1260, height: 840 },
      })
      p.setDefaultTimeout(10000)
      p.on('pageerror', (e) => errors.push(e.message))
      await p.addInitScript(() => {
        window.clipboardCalls = []
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async readText() {
              window.clipboardCalls.push('read')
              return 'Permission first'
            },
            async writeText(text) {
              window.clipboardCalls.push(['write', text])
            },
          },
        })
      })
      await p.goto(url)
      await p.getByText('This device', { exact: true }).waitFor()
      assert.equal(await p.evaluate(() => location.hash), '')
      return { name, p, dir, id: out.match(/Fingerprint: (\w+)/)[1], addr: out.match(/Peer: (\S+)/)[1] }
    }
    const a = await device('Aster'),
      b = await device('Birch'),
      c = await device('Clover')
    const btn = (p, name) => p.getByRole('button', { name, exact: true })
    async function add({ p }, peer) {
      const form = p.locator('details').filter({ hasText: 'Add by address' })
      await form.locator('summary').click()
      for (const [input, v] of [
        ['name', peer.name],
        ['id', peer.id],
        ['address', peer.addr],
      ])
        await form.locator('input[name=' + input + ']').fill(v)
      await btn(p, 'Add device').click()
      await form.locator('summary').click()
      const row = p.locator('.device').filter({ hasText: peer.name })
      await row.locator('summary').click()
      await row.locator('button').filter({ hasText: 'Add favorite' }).click()
      await row.getByText('Forget device').waitFor()
      await row.locator('summary').click()
      return row
    }
    const ab = await add(a, b),
      ac = await add(a, c)
    const ca = await add(c, a)
    await ca.locator('summary').click()
    await ca.getByRole('checkbox').click()
    await ca.locator('input:checked').waitFor()
    await ca.getByText('Forget device').waitFor()
    await ab.locator('.pick').click()
    await ac.locator('.pick').click()
    const batch = [
      { name: '東京.txt', mimeType: 'text/plain', buffer: Buffer.from('proof') },
      { name: 'two.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
    ]
    await a.p.locator('input[type=file]').setInputFiles(batch)
    await a.p.locator('.drop').getByText('JEND-files.zip').waitFor()
    if (process.env.JEND_SHOTS)
      await a.p.screenshot({ path: process.env.JEND_SHOTS + '/nearby.png', fullPage: true })
    await btn(a.p, 'Send to 2 devices').click()
    await btn(b.p, 'Accept').waitFor()
    assert.ok(await b.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (process.env.JEND_SHOTS)
      await b.p.screenshot({ path: process.env.JEND_SHOTS + '/invite.png', fullPage: true })
    await btn(b.p, 'Accept').click()
    await btn(b.p, 'Accept').waitFor({ state: 'hidden' })
    await a.p.getByText(/Birch received.*Clover received/).waitFor()
    const zip = await fs.readFile(path.join(b.dir, 'JEND-files.zip'))
    assert.deepEqual(zip, await fs.readFile(path.join(c.dir, 'JEND-files.zip')))
    const { unzipSync } = require('../../web/node_modules/fflate')
    const entries = unzipSync(zip)
    assert.deepEqual(Object.keys(entries).sort(), batch.map(({ name }) => name).sort())
    for (const file of batch) assert.deepEqual(Buffer.from(entries[file.name]), file.buffer)
    await ac.locator('.pick').click()
    await btn(a.p, 'Text').click()
    const clipboard = (peer) => peer.p.evaluate(() => window.clipboardCalls)
    assert.deepEqual(await clipboard(a), [])
    await btn(a.p, 'Paste').click()
    assert.deepEqual(await clipboard(a), ['read'])
    assert.equal(await a.p.locator('textarea').inputValue(), 'Permission first')
    await btn(a.p, 'Send to 1 device').click()
    await btn(b.p, 'Decline').click()
    await a.p.getByText(/declined or expired/).waitFor()
    assert.equal(await b.p.locator('pre').count(), 0)
    assert.equal(await a.p.locator('textarea').inputValue(), 'Permission first')
    await b.p.locator('summary').filter({ hasText: 'Receiver PIN' }).click()
    await b.p.getByLabel('New receiver PIN').fill('719208')
    await btn(b.p, 'Set PIN').click()
    await b.p.getByText('Receiver PIN · On').waitFor()
    await a.p.locator('textarea').fill('PIN required')
    await btn(a.p, 'Send to 1 device').click()
    await a.p.getByText(/PIN needed/).waitFor()
    await a.p.getByLabel('Receiver PIN', { exact: true }).fill('719208')
    await a.p.locator('textarea').fill('Hello, 世界')
    await btn(a.p, 'Send to 1 device').click()
    await btn(b.p, 'Accept').click()
    await btn(b.p, 'Accept').waitFor({ state: 'hidden' })
    await b.p.locator('pre').getByText('Hello, 世界').waitFor()
    assert.deepEqual(await clipboard(b), [])
    await btn(b.p, 'Dismiss').click()
    await b.p.locator('pre').waitFor({ state: 'hidden' })
    assert.deepEqual(await clipboard(b), [])
    assert.deepEqual(errors, [])
  },
)
