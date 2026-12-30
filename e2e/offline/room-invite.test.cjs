// Same loopback signaling and TURN fixture as room-reload.test.cjs.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL
const button = (page, name) => page.getByRole('button', { name, exact: true })

test(
  'guests cannot share a stale invite during host recovery and keep exchanging messages',
  { skip: !base, timeout: 85000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const host = await browser.newPage()
    const first = await browser.newPage()
    const second = await browser.newPage()
    const pages = [host, first, second]
    for (const p of pages) p.setDefaultTimeout(24000)
    await host.goto(base + '/connect')
    await button(host, 'Start chat').click()
    const code = await host.locator('.tn-invite strong').innerText()
    for (const guest of [first, second]) {
      await guest.goto(base + '/connect#code=' + code)
      await button(guest, 'Join').click()
      await guest.getByText('Waiting for host approval…').waitFor()
      assert.equal(await button(guest, 'Invite').count(), 0)
      await host.getByRole('button', { name: /^Approve Guest-/ }).click()
    }
    await Promise.all(pages.map((p) => button(p, 'Everyone (2)').waitFor()))
    await button(first, 'Invite').click()
    await first.locator('.tn-invite strong').waitFor()

    // Hold only the reloading host while the two guest data channels continue.
    let release
    const paused = new Promise((resolve) => {
      release = resolve
    })
    await host.route(/\/(?:turn-auth|api\/turn)$/, async (route) => {
      await paused
      await route.continue()
    })
    const reloading = host.reload()
    try {
      for (const p of [first, second]) {
        await p.getByText('Invites closed · Host offline').waitFor()
        assert.equal(await button(p, 'Invite').count(), 0)
        assert.equal(await p.locator('.tn-invite').count(), 0)
      }
      const message = first.getByRole('textbox', { name: 'Message' })
      await message.fill('Guests still connected')
      await message.press('Enter')
      await second.getByText('Guests still connected', { exact: true }).waitFor()
    } finally {
      release()
      await reloading
    }
    await Promise.all(pages.map((p) => button(p, 'Everyone (2)').waitFor()))
    await button(second, 'Invite').waitFor()
    assert.equal(await first.locator('.tn-invite strong').innerText(), code)
  },
)
