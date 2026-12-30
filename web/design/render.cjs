// Regenerate only when changing the card artwork. Uses the offline suite's Playwright.
const { chromium } = require('playwright')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
async function render() {
  const { cards } = await import('./cards.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
    await page.goto(pathToFileURL(path.join(__dirname, 'social-preview.html')).href)
    for (const [name, data] of Object.entries(cards)) {
      await page.evaluate(
        async ([key, card]) => {
          window.draw(key, card)
          await document.fonts.ready
          await document.querySelector('header img').decode()
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )
          if (document.querySelector('h1').getBoundingClientRect().right > 680) throw Error(key)
        },
        [name, data],
      )
      await page.screenshot({ path: path.join(__dirname, 'cards', name + '.png') })
    }
  } finally {
    await browser.close()
  }
}
render().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
