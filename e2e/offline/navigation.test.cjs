const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'switch workspaces without reloading, leaking codes or losing drafts',
  { skip: !base, timeout: 45000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
    p.setDefaultTimeout(5000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const link = (name) => p.getByRole('navigation').getByRole('link', { name })
    const button = (name) => p.getByRole('button', { name, exact: true })
    const textbox = (name) => p.getByRole('textbox', { name })
    await p.goto(base)
    await p.getByLabel('More options').click()
    await button('Night theme').click()
    await button('Text').click()
    await textbox('Text to send').fill('stay here')
    await p.evaluate(() => {
      window.originalHeader = document.querySelector('header')
    })
    await link('Chat').click()
    await textbox('Chat code').fill('d3e67890123456789abc')
    await p.evaluate(() => {
      const data = new DataTransfer()
      data.setData('text/plain', 'private')
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true }),
      )
    })
    await link('Nearby').click()
    await p.getByRole('heading', { name: 'Nearby devices' }).waitFor()
    await p.goBack()
    assert.equal(await textbox('Chat code').inputValue(), 'd3e67890123456789abc')
    await p.goForward()
    await p.getByRole('heading', { name: 'Nearby devices' }).waitFor()
    await link('Transfer').click()
    assert.equal(await textbox('Text to send').inputValue(), 'stay here')
    await button('Receive').click()
    await textbox('Transfer code').fill('DE3456')
    await link('Chat').click()
    await link('Transfer').click()
    assert.equal(p.url(), base + '/receive')
    assert.equal(await textbox('Transfer code').inputValue(), 'DE3456')
    assert.equal(
      await p.evaluate(() => window.originalHeader === document.querySelector('header')),
      true,
    )
    assert.equal(await p.locator('.jend.night canvas.landscape').count(), 1)
    assert.equal(await p.getByRole('main').count(), 1)
    await p.goto(base + '/connect#code=d3e67890123456789abc')
    assert.equal(await textbox('Chat code').inputValue(), 'd3e67890123456789abc')
    await link('Transfer').click()
    assert.equal(p.url(), base + '/')
    await p.goBack()
    assert.equal(p.url(), base + '/connect')
    assert.equal(await textbox('Chat code').inputValue(), 'd3e67890123456789abc')
    assert.deepEqual(errors, [])
  },
)

test(
  'connect and receive while a different workspace is open',
  { skip: !base, timeout: 65000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const p = await browser.newPage()
    const peer = await browser.newPage()
    const receiver = await browser.newPage()
    for (const tab of [p, peer, receiver]) tab.setDefaultTimeout(12000)
    const switchTo = (name) => p.getByRole('navigation').getByRole('link', { name }).click()
    await p.goto(base + '/connect')
    await p.getByRole('button', { name: 'Start chat' }).click()
    const code = await p.locator('.tn-invite strong').innerText()
    assert.match(code, /^[0-9a-f]{20}$/)
    await switchTo('Transfer')
    await p.getByRole('button', { name: 'Text', exact: true }).click()
    await p.getByRole('textbox', { name: 'Text to send' }).fill('document')
    await p.getByRole('button', { name: /Get code/ }).click()
    const transfer = await p.locator('.pair strong:visible').innerText()
    await switchTo('Nearby')
    await peer.goto(base + '/connect#code=' + code)
    await peer.getByRole('button', { name: /^Join/ }).click()
    await peer.getByText('Waiting for host approval…').waitFor()
    await switchTo('Chat')
    await p.getByRole('button', { name: /^Approve Guest-/ }).click()
    await switchTo('Nearby')
    await peer.getByRole('textbox', { name: 'Message' }).fill('hello')
    await peer.getByRole('button', { name: 'Send message' }).click()
    await peer.getByRole('log').getByText('Delivered').waitFor()
    await receiver.goto(base + '/receive#code=' + transfer)
    await receiver.getByRole('button', { name: 'Join transfer' }).click()
    assert.equal(await receiver.locator('pre').innerText(), 'document')
    await switchTo('Chat')
    await p.getByRole('log').getByText('hello').waitFor()
    await switchTo('Transfer')
    await p.getByText('Received in the other browser').waitFor()
  },
)
