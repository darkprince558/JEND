import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const html = read('public/qr/upload.html')

test('old hosted CLI download and upload URLs lead to the same migration page', () => {
  const { redirects } = JSON.parse(read('vercel.json'))
  const route = redirects.find(({ source }) => source === '/qr')
  assert.equal(route.destination, '/qr/upload.html')
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]), ['/', '/receive'])
  assert.match(html, /Start a new transfer/)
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

test('help directs users to supported modes with local TLS or hosted web signaling', () => {
  const help = read('src/QuickStart.tsx')
  assert.doesNotMatch(help, /qr\/upload\.html|--qr-mode cloud/)
  assert.match(help, /jend send --web report.pdf/)
  assert.match(help, /jend receive --qr --qr-cert .* --qr-key .* --qr-host /)
})
