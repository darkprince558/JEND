// Room names are case-sensitive on the Go signaler. Never change a CLI token
// or silently join a different room by truncating malformed pasted input.
export function isWebCode(value: string) {
  return /^[a-zA-Z0-9]{6}$/.test(value)
}

export function webCodeFromLink(path: string, search: string): string {
  if (path !== '/receive') return ''
  const codes = new URLSearchParams(search).getAll('code')
  return codes.length === 1 && isWebCode(codes[0]) ? codes[0] : ''
}

export function makeWebCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return Array.from(bytes, (n) => alphabet[n & 31]).join('')
}

export function receiveArgument(line: string) {
  const value = line.trim().replace(/^jend\s+receive\s+/i, '')
  if (isWebCode(value)) return value
  return /^[a-z]+-[a-z]+-[a-z]+$/i.test(value) ? value.toLowerCase() : ''
}

// Three pronounceable groups for web rooms only. Each syllable pair
// contributes twelve random bits, with no dependency on the native word list.
export function makeWordRoom(): string {
  const letters = 'bcdfghjklmnprstv'
  const vowels = 'aeio'
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  const syllable = (n: number) => letters[n & 15] + vowels[(n >>> 4) & 3]
  return [0, 2, 4].map((n) => syllable(bytes[n]) + syllable(bytes[n + 1])).join('-')
}

// Accept links to the current app only. Keep chat and transfer rooms separate.
export function roomInput(input: string, path: '/receive' | '/connect', origin: string) {
  if (path === '/connect' && /^[0-9a-f]{20}$/i.test(input.trim())) return input.trim().toLowerCase()
  const plain = receiveArgument(input)
  if (plain) return plain
  try {
    const url = new URL(input.trim())
    if (url.origin !== origin || url.pathname !== path) return ''
    const values = [
      ...url.searchParams.getAll('code'),
      ...new URLSearchParams(url.hash.slice(1)).getAll('code'),
    ]
    if (values.length !== 1) return ''
    const code = values[0]
    if (path === '/connect' && /^[0-9a-f]{20}$/i.test(code)) return code.toLowerCase()
    if (isWebCode(code)) return code
    if (path === '/connect' && /^[a-z]+-[a-z]+-[a-z]+$/i.test(code)) return code.toLowerCase()
  } catch {
    /* Incomplete input */
  }
  return ''
}
