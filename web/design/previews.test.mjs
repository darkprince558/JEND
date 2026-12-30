import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { cards } from './cards.mjs'

const dist = new URL('../dist/', import.meta.url)
const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)))
const assets = new Set()
const titles = new Set()

test('Every public entry point has a dedicated preview', () => {
  assert.deepEqual(
    rewrites.map((r) => r.source).sort(),
    Object.values(cards)
      .map((c) => c.path)
      .filter((path) => path !== '/')
      .sort(),
  )
})

for (const [key, { path, title }] of Object.entries(cards)) {
  test('Static link preview for ' + path, () => {
    const route = rewrites.find((r) => r.source === path)
    const html = readFileSync(
      new URL(route ? route.destination.slice(1) : 'index.html', dist),
      'utf8',
    )
    const tag = (name) => {
      const matches = [
        ...html.matchAll(new RegExp('(?:property|name)="' + name + '" content="([^"]+)"', 'g')),
      ]
      assert.equal(matches.length, 1, name)
      return matches[0][1]
    }
    assert.equal(tag('og:title'), title)
    assert.ok(!titles.has(title))
    titles.add(title)
    assert.equal(tag('twitter:card'), 'summary_large_image')
    for (const field of ['image', 'title', 'description', 'image:alt'])
      assert.equal(tag('og:' + field), tag('twitter:' + field))
    if (!path.includes(':token')) assert.equal(tag('og:url'), 'https://www.jend.app' + path)
    assert.doesNotMatch(html, /:token|[?#]code=|\/index\.html/)
    assert.match(html, /src="\/assets\/index-[^"]+\.js"/)
    const url = new URL(tag('og:image'))
    assert.equal(url.origin, 'https://www.jend.app')
    assert.match(url.pathname, new RegExp('^/share/' + key + '-[0-9a-f]{12}\\.png$'))
    const png = readFileSync(new URL(url.pathname.slice(1), dist))
    assert.ok(png.length < 400 * 1024)
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630])
    const digest = createHash('sha256').update(png).digest('hex')
    assert.equal(url.pathname, '/share/' + key + '-' + digest.slice(0, 12) + '.png')
    assert.ok(!assets.has(digest), 'Different routes must not reuse the same preview image')
    assets.add(digest)
  })
}
