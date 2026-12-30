import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { cards } from './cards.mjs'

// Only the public site needs this artwork. Keep it out of the CLI's embedded build.
const base = 'https://www.jend.app'
const root = new URL('../dist/', import.meta.url)
const template = await readFile(new URL('index.html', root), 'utf8')
const escape = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
const marker = /<title>[^<]*<\/title>\s*<meta name="description"[^>]*>/
if (!marker.test(template)) throw Error('Missing JEND title or description in built HTML')
await mkdir(new URL('share/', root), { recursive: true })

for (const [key, card] of Object.entries(cards)) {
  const bytes = await readFile(new URL('./cards/' + key + '.png', import.meta.url))
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  const asset = 'share/' + key + '-' + version + '.png'
  await writeFile(new URL(asset, root), bytes)
  const title = escape(card.title)
  const description = escape(card.description)
  const alt = escape('JEND — ' + card.heading.join(' '))
  const image = base + '/' + asset
  // Local QR paths have no public canonical URL. Never interpolate the token.
  const local = card.path.includes(':token')
  const canonical = local
    ? []
    : [
        `<link rel="canonical" href="${base}${card.path}" />`,
        `<meta property="og:url" content="${base}${card.path}" />`,
      ]
  const tags = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    ...canonical,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="JEND" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:image" content="${image}" />`,
    '<meta property="og:image:type" content="image/png" />',
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${alt}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<meta name="twitter:image:alt" content="${alt}" />`,
  ]
  const page = key === 'home' ? 'index.html' : 'share/' + key + '.html'
  await writeFile(
    new URL(page, root),
    template.replace(marker, () => tags.join('\n    ')),
  )
}
