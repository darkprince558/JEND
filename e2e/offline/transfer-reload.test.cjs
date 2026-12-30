const assert = require('node:assert/strict')
const { test } = require('node:test')
const { chromium } = require('playwright')
const base = process.env.JEND_TEST_URL

test(
  'reloads interrupt one-off sends safely and a fresh code works on the same tabs',
  { skip: !base, timeout: 60000 },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    t.after(() => browser.close())
    const sender = await browser.newPage()
    const receiver = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors = []
    for (const p of [sender, receiver]) {
      p.setDefaultTimeout(12000)
      p.on('dialog', (d) => d.accept())
      p.on('pageerror', (e) => errors.push(e.message))
    }
    const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
    const code = async () => {
      await click(sender, 'Get code')
      return sender.locator('.pair strong').innerText()
    }
    const note = 'private text to keep out of storage'
    const field = receiver.getByLabel('Transfer code')
    const contents = sender.getByLabel('Text to send')
    await sender.goto(base)
    await sender.locator('input[type=file]:not([accept])').setInputFiles({
      name: 'private-item.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(note),
    })
    const abandoned = await code()
    await sender.reload()
    assert.match(await sender.getByRole('alert').innerText(), /Choose your files again/)
    assert.equal(await sender.locator('.queue li').count(), 0)
    await click(sender, 'Text')
    await contents.fill(note)
    const first = await code()
    assert.notEqual(first, abandoned)

    // Keep an actual connected data channel in-flight until the receiving browser reloads.
    const pauseSend = () =>
      sender.evaluate(() => {
        const send = RTCDataChannel.prototype.send
        RTCDataChannel.prototype.send = function (message) {
          if (typeof message === 'string' && JSON.parse(message).type === 'text') {
            RTCDataChannel.prototype.send = send
            return
          }
          return send.call(this, message)
        }
      })
    await pauseSend()
    await receiver.goto(base + '/receive#code=' + first)
    await click(receiver, 'Join transfer')
    await sender.getByText('Confirming receipt…').waitFor()
    assert.equal(receiver.url(), base + '/receive')
    await receiver.reload()
    assert.match(await receiver.getByRole('alert').innerText(), /Ask the sender for a new code/)
    assert.equal(await field.inputValue(), '')
    assert.match(await sender.getByRole('alert').innerText(), /new code/)
    assert.equal(await contents.inputValue(), note)

    const second = await code()
    assert.notEqual(second, first)
    await field.fill(second)
    await click(receiver, 'Join transfer')
    assert.equal(await receiver.locator('pre').innerText(), note)
    await sender.getByText('Received in the other browser').waitFor()
    await receiver.reload()
    assert.match(await receiver.getByRole('alert').innerText(), /unsaved item/)
    assert.equal(await field.inputValue(), '')
    await receiver.reload()
    await field.waitFor()
    assert.equal(await receiver.getByRole('alert').count(), 0)

    await click(sender, 'Send another')
    await click(sender, 'Text')
    await contents.fill(note)
    const third = await code()
    await pauseSend()
    await receiver.goto(base + '/receive?code=' + third)
    await click(receiver, 'Join transfer')
    await sender.getByText('Confirming receipt…').waitFor()
    assert.equal(receiver.url(), base + '/receive')
    await sender.reload()
    assert.match(await receiver.getByRole('alert').innerText(), /Ask the sender for a new code/)
    assert.equal(await field.inputValue(), '')
    assert.match(await sender.getByRole('alert').innerText(), /Paste your text again/)
    assert.equal(await contents.inputValue(), '')
    for (const page of [sender, receiver]) {
      const storage = await page.evaluate(() =>
        JSON.stringify([sessionStorage, localStorage, history.state]),
      )
      for (const value of [note, 'private-item.txt', abandoned, first, second, third])
        assert.ok(!storage.includes(value))
    }
    assert.deepEqual(errors, [])
  },
)
