import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const html = read('public/qr/upload.html')

test('old hosted CLI download and upload URLs lead to the same migration page', () => {
  const { redirects } = JSON.parse(read('vercel.json'))
  const route = redirects.find(({ source }) => source === '/qr')
  assert.equal(route.destination, '/qr/upload.html')
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]), ['/', '/receive'])
})

test('opening the old QR page strips its code without external requests or credentials', () => {
  assert.doesNotMatch(html, /amazonaws|cognito|cloudfront|mqtt|\bsrc=|\burl\(|<form|<input/i)
  const paths = []
  const context = {
    history: { replaceState: (_, __, path) => paths.push(path) },
    location: { hash: '#Ab1234', search: '?code=test' },
  }
  for (const [, script] of html.matchAll(/<script>([^<]*)<\/script>/g)) vm.runInNewContext(script, context)
  assert.deepEqual(paths, ['/qr/upload.html'])
})

test('Help renders copyable browser and local TLS commands with working destinations', async (t) => {
  const { createServer } = await import('vite')
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    envFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    esbuild: { jsx: 'automatic' },
  })
  t.after(() => server.close())
  const location = globalThis.location
  globalThis.location = new URL('https://www.jend.app/help')
  t.after(() => {
    if (location) globalThis.location = location
    else delete globalThis.location
  })
  const { QuickStart } = await server.ssrLoadModule('/src/QuickStart.tsx')
  const help = renderToStaticMarkup(createElement(QuickStart))
  assert.doesNotMatch(help, /qr\/upload\.html|--qr-mode cloud/)
  const sections = help.match(/<details>.*?<\/details>/gs)
  for (const expected of [
    /^jend send --web \S+$/,
    /^jend receive --qr --qr-cert \S+ --qr-key \S+ --qr-host \S+$/,
  ]) {
    const section = sections.find((s) => expected.test(s.match(/<code>([^<]+)<\/code>/)?.[1]))
    assert.ok(section, String(expected))
    const command = section.match(/<code>([^<]+)<\/code>/)[1]
    assert.ok(section.includes('aria-label="Copy ' + command + '"'))
    assert.ok(section.includes('href="/receive"'))
  }
})
