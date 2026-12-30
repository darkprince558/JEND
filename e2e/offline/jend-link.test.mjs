import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { jendLink } from '../../web/src/lib/jendLink.ts'

const base = process.env.JEND_TEST_URL
const code = '1234567890abcdefabcd'
const invite = 'https://www.jend.app/tunnel#code=' + code

test('JEND cards keep the original link and show only a local route label', () => {
  for (const [href, title] of [
    [invite, 'Join a Tunnel'],
    ['https://jend.app/connect#code=' + code, 'Join a chat'],
    ['https://jend.app/phone#code=' + 'a'.repeat(32), 'Pair your phone'],
    ['https://www.jend.app/receive#code=AbC2XY', 'Receive a transfer'],
    ['https://www.jend.app/receive?code=red-fox-jump', 'Receive a transfer'],
    ['https://jend.app', 'Send files & text'],
    ['https://jend.app/console', 'Retro console'],
  ]) {
    assert.deepEqual(jendLink(href), { href, title, path: new URL(href).pathname })
  }
})

test('ambiguous and non-JEND link spellings stay plain text', () => {
  for (const text of [
    'javascript:alert(1)',
    'http://jend.app/receive',
    'https://other.example@jend.app/receive',
    'https://jend.app@other.example/receive',
    'https://jend.app.other.example',
    'https://jend.app:443/receive',
    'https://jend.app/abc/../tunnel',
    'https://jend.app/%2e%2e/tunnel',
    'https://jend.app/receive?code=test11&code=test22',
    'https://jend.app/tunnel?code=' + code,
    'https://jend.app/phone#code=' + code,
    'https://jend.app/console#code=sample',
    'https://jend.app/unknown',
    'https://jend.app/receive?redirect=https://other.example',
    invite + '&next=other.example',
    invite + '\u202E',
  ])
    assert.equal(jendLink(text), undefined, text)
})

test(
  'private link previews in rooms and transfer receipts do not contact the destination',
  {
    skip: !base,
    timeout: 60000,
  },
  async (t) => {
    const { chromium } = createRequire(import.meta.url)('playwright')
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const a = await browser.newPage()
    const b = await browser.newPage({ viewport: { width: 320, height: 640 } })
    const button = (p, name) => p.getByRole('button', { name, exact: true })
    const requests = []
    for (const p of [a, b]) {
      p.setDefaultTimeout(14000)
      await p.route('https://www.jend.app/**', (route) => {
        requests.push(route.request().url())
        return route.abort()
      })
    }
    await b.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (s) => {
            window.copied = s
          },
        },
      })
    })
    async function verify(container) {
      const card = container.getByRole('link', { name: /Join a Tunnel/ })
      await card.waitFor()
      assert.equal(await card.getAttribute('href'), invite)
      assert.equal(await card.getAttribute('target'), '_blank')
      assert.match(await card.getAttribute('rel'), /noreferrer/)
      assert.ok(!(await container.innerText()).includes(code))
      assert.ok(await container.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await button(container, 'Copy link').click()
      assert.equal(await b.evaluate(() => window.copied), invite)
      await b.evaluate(() => {
        window.copied = null
      })
      assert.deepEqual(requests, [])
    }

    await a.goto(base + '/connect')
    await button(a, 'Start chat').click()
    const room = await a.locator('.tn-invite strong').innerText()
    await b.goto(base + '/connect#code=' + room)
    await button(b, 'Join').click()
    await a.getByRole('button', { name: /^Approve Guest-/ }).click()
    await button(a, 'Everyone (1)').waitFor()
    const message = a.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill(invite)
    await message.press('Enter')
    await verify(b.getByRole('log', { name: 'Conversation' }))
    const fake = 'https://jend.app@other.example/tunnel'
    await message.fill(fake)
    await message.press('Enter')
    await b.getByText(fake, { exact: true }).waitFor()
    assert.equal(await b.locator('a[href*="other.example"]').count(), 0)

    await a.goto(base)
    await button(a, 'Text').click()
    await a.getByRole('textbox').fill(invite)
    await a.getByRole('button', { name: /Get code/i }).click()
    const transfer = await a.locator('.pair strong').innerText()
    await b.goto(base + '/receive#code=' + transfer)
    await button(b, 'Join transfer').click()
    await verify(b.locator('.received-basic'))
  },
)
