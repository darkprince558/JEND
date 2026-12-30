// Run with the same loopback signaling and TURN/TCP fixture as console.test.cjs.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL
const button = (page, name) => page.getByRole('button', { name, exact: true })
const message = (page) => page.getByRole('textbox', { name: 'Message' })
const connected = (page) => button(page, 'Everyone (1)').waitFor()

for (const [path, create] of [
  ['/connect', 'Start chat'],
  ['/tunnel', 'Create tunnel'],
]) {
  test(
    create + ' reattaches after either participant reloads and forgets on Leave',
    { skip: !base, timeout: 85000 },
    async (t) => {
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      t.after(() => browser.close())
      const host = await browser.newPage()
      const guest = await browser.newPage()
      for (const p of [host, guest]) p.setDefaultTimeout(20000)
      await host.goto(base + path)
      await button(host, create).click()
      const code = await host.locator('.tn-invite strong').innerText()
      await guest.goto(base + path + '#code=' + code)
      await button(guest, 'Join').click()
      const approve = () => host.getByRole('button', { name: /^Approve Guest-/ }).click()
      await guest.getByText('Waiting for host approval…').waitFor()
      assert.equal(await button(guest, 'Everyone (1)').count(), 0)
      await approve()
      await Promise.all([host, guest].map(connected))
      for (const [page, other, text] of [
        [host, guest, 'first message'],
        [guest, host, 'second message'],
      ]) {
        await message(page).fill(text)
        await message(page).press('Enter')
        await other.getByText(text, { exact: true }).waitFor()
        await message(page).fill('unsent draft')
        await page.reload()
        if (page === guest) await approve()
        await Promise.all([page, other].map(connected))
        assert.equal(page.url(), base + path)
        assert.equal(await message(page).inputValue(), '')
        assert.equal(await page.getByText(text, { exact: true }).count(), 0)
        assert.ok(
          await page.evaluate(
            () =>
              !sessionStorage.getItem('jend.room-reload') &&
              !JSON.stringify(localStorage).includes('unsent draft'),
          ),
        )
        if (path === '/connect') await page.getByText('Relay only', { exact: true }).waitFor()
      }
      await message(guest).fill('still connected')
      await message(guest).press('Enter')
      await host.getByText('still connected', { exact: true }).waitFor()
      await button(guest, 'Leave').click()
      await button(guest, create).waitFor()
      await guest.reload()
      await button(guest, create).waitFor()
      assert.equal(await guest.locator('.tn-room').count(), 0)
    },
  )
}

test(
  'a stale reload or a room with entirely different peers never starts a WebRTC link',
  { skip: !base, timeout: 40000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const host = await browser.newPage()
    const guest = await browser.newPage()
    await host.goto(base + '/tunnel')
    await button(host, 'Create tunnel').click()
    const code = await host.locator('.tn-invite strong').innerText()
    await guest.addInitScript(() => {
      window.peerCount = 0
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(config) {
          super(config)
          window.peerCount++
        }
      }
    })
    await guest.goto(base + '/tunnel')
    await button(guest, 'Create tunnel').waitFor()
    for (const ttl of [-1000, 20000]) {
      await guest.evaluate(
        ({ code, ttl }) => {
          sessionStorage.setItem(
            'jend.room-reload',
            JSON.stringify({
              code,
              chat: false,
              path: '/tunnel',
              until: Date.now() + ttl,
              peers: [crypto.randomUUID()],
            }),
          )
        },
        { code, ttl },
      )
      await guest.reload()
      if (ttl < 0) await button(guest, 'Create tunnel').waitFor()
      else {
        await host.getByRole('button', { name: /^Approve Guest-/ }).click()
        await guest.getByRole('alert').waitFor()
      }
      assert.equal(await guest.evaluate(() => window.peerCount), 0)
      assert.equal(await guest.evaluate(() => sessionStorage.getItem('jend.room-reload')), null)
    }
  },
)
