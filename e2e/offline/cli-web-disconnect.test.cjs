// Use JEND_TEST_URL and JEND_TEST_BIN with the standard local TURN and
// signaling fixtures. Set JEND_TEST_SIGNAL_URL and JEND_TEST_TURN_AUTH_URL
// when running the fixture on nonstandard ports.
const { test } = require('node:test')
const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const bin = process.env.JEND_TEST_BIN
const base = process.env.JEND_TEST_URL
const signal = process.env.JEND_TEST_SIGNAL_URL || 'ws://127.0.0.1:18748/api/ws'
const turn = process.env.JEND_TEST_TURN_AUTH_URL || 'http://127.0.0.1:18747/turn-auth'
const local =
  base &&
  [base, signal, turn].every((s) => ['127.0.0.1', 'localhost'].includes(new URL(s).hostname))

for (const lost of ['signaling', 'data']) {
  test(
    'CLI sender ' +
      (lost === 'data'
        ? 'fails when the channel closes without a receipt'
        : 'survives signaling loss after connection'),
    { skip: !bin || !local, timeout: 35000 },
    async (t) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jend-cli-web-'))
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      const page = await browser.newPage()
      page.setDefaultTimeout(15000)
      await page.addInitScript((lost) => {
        let socket
        window.WebSocket = class extends window.WebSocket {
          constructor(...args) {
            super(...args)
            if (this.url.includes('/api/ws')) socket = this
          }
        }
        window.RTCPeerConnection = class extends window.RTCPeerConnection {
          constructor(...args) {
            super(...args)
            this.addEventListener('datachannel', ({ channel }) => {
              channel.addEventListener(
                'message',
                () => {
                  socket.close()
                  if (lost === 'data') channel.close()
                  window.closedAfterMetadata = { socket, channel }
                },
                { once: true },
              )
            })
          }
        }
      }, lost)
      const data = Buffer.alloc(256 * 1024 + 73, 81)
      const file = path.join(dir, 'sample.bin')
      await fs.writeFile(file, data)
      const child = spawn(
        bin,
        ['send', '--web', '--incognito', '--headless', '--timeout', '22s', file],
        {
          env: {
            ...process.env,
            HOME: dir,
            JEND_SIGNAL_URL: signal,
            JEND_RELAY_ONLY: 'true',
            JEND_TURN_AUTH_URL: turn,
          },
        },
      )
      const exit = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', resolve)
      })
      t.after(async () => {
        if (child.exitCode === null) child.kill()
        await browser.close()
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 })
      })
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (out += d))
      for (let i = 0; i < 100 && !out.includes('Code: ') && child.exitCode === null; i++)
        await sleep(50)
      const code = out.match(/Code: (\w+)/)?.[1]
      assert.ok(code)
      await page.goto(base + '/receive#code=' + code)
      await page.getByRole('button', { name: 'Join transfer' }).click()
      await page.waitForFunction(
        (lost) => {
          const state = window.closedAfterMetadata
          return state?.socket.readyState === WebSocket.CLOSED &&
            (lost !== 'data' || state.channel.readyState === 'closed')
        },
        lost,
      )
      if (lost === 'data') {
        assert.equal(await exit, 1)
        assert.match(out, /closed before receipt|data channel.*closed/i)
        assert.doesNotMatch(out, /confirmed receipt|deadline exceeded/)
        return
      }
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Save file' }).click(),
      ])
      assert.deepEqual(await fs.readFile(await download.path()), data)
      assert.equal(await exit, 0)
      assert.match(out, /confirmed receipt/)
    },
  )
}
