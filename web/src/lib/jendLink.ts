import { isWebCode } from './transferCode.ts'

// Match the raw spelling before URL normalization. Credentials, lookalike
// hosts, escaped separators, dot segments and unknown parameters stay text.
const pages = new Map([
  ['/', 'Send files & text'],
  ['/receive', 'Receive a transfer'],
  ['/connect', 'Open Chat'],
  ['/tunnel', 'Open Tunnel'],
  ['/nearby', 'Nearby devices'],
  ['/install', 'Install the CLI'],
  ['/console', 'Retro console'],
  ['/qr-help', 'QR guide'],
])

export function jendLink(input: string) {
  const href = input.trim()
  if (href.length > 128) return
  if (/^https:\/\/(?:www\.)?jend\.app\/receive#drop=[\w-]{22}\.[\w-]{43}$/.test(href))
    return { title: 'Private transfer', href, path: '/receive' }
  const match = /^https:\/\/(?:www\.)?jend\.app(\/[a-z-]*)?(?:([?#])code=([a-zA-Z0-9-]+))?$/.exec(
    href,
  )
  if (!match) return
  const [, path = '/', separator, code] = match
  let title: string | undefined
  if (!code) title = pages.get(path)
  else if (
    path === '/receive' &&
    (isWebCode(code) || /^[a-z]{1,24}-[a-z]{1,24}-[a-z]{1,24}$/i.test(code))
  ) {
    title = 'Receive a transfer'
  } else if (separator === '#') {
    if (path === '/phone' && /^[0-9a-f]{32}$/.test(code)) title = 'Pair your phone'
    if (path === '/connect' && /^[0-9a-f]{20}$/i.test(code)) title = 'Join a chat'
    if (path === '/tunnel' && /^[0-9a-f]{20}$/i.test(code)) title = 'Join a Tunnel'
  }
  if (title) return { title, href, path }
}
