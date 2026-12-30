// Legacy and high security codes are case-sensitive. Never change a partial token
// or silently join a different room by truncating malformed pasted input.
export function isWebCode(value: string) {
  return /^(?:[a-zA-Z0-9]{6}|[a-zA-Z0-9]{8}|[a-zA-Z0-9]{24})$/.test(value)
}

export function webCodeFromLink(path: string, search: string): string {
  if (path !== '/receive') return ''
  const codes = new URLSearchParams(search).getAll('code')
  return codes.length === 1 && isWebCode(codes[0]) ? codes[0] : ''
}

// Use rejection sampling for the mixed-case alphabet. Keep input untouched
// while typing, since eight characters might be the start of a longer invite.
export function makeWebCode(highSecurity = false): string {
  const alphabet =
    'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' + (highSecurity ? 'abcdefghjkmnpqrstuvwxyz' : '')
  const length = highSecurity ? 24 : 8
  const limit = 256 - (256 % alphabet.length)
  for (;;) {
    let code = ''
    while (code.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
        if (byte < limit) code += alphabet[byte % alphabet.length]
        if (code.length === length) break
      }
    }
    if (!highSecurity || (/[a-z]/.test(code) && /[A-Z]/.test(code))) return code
  }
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
    if (/^[a-z]{1,24}-[a-z]{1,24}-[a-z]{1,24}$/i.test(code)) return code.toLowerCase()
  } catch {
    /* Incomplete input */
  }
  return ''
}
