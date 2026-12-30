import { validOffer } from './diskTransfer.ts'

export type DropInvite = { id: string; key: string }
type Kind = 'file' | 'text'
type Progress = (bytes: number) => void
type Metadata = { name: string; kind: Kind; size: number; mime: string; sha256: string }
type State = 'ready' | 'claimed' | 'received'

export const dropLimit = 8 * 1024 * 1024
const chunkSize = 256 * 1024
const text = new TextEncoder()
const invalid = 'Could not verify this transfer. Ask for a new link.'

export class DropError extends Error {
  transient: boolean
  status: number
  constructor(message: string, status = 0, transient = false) {
    super(message)
    this.status = status
    this.transient = transient
  }
}

function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function decode(value: string) {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function token(value: unknown, length: number): value is string {
  return (
    typeof value === 'string' &&
    value.length === length &&
    /^[A-Za-z0-9_-]+$/.test(value) &&
    encode(decode(value)) === value
  )
}

function safeOrigin(origin: string) {
  return (
    origin === 'https://www.jend.app' ||
    origin === 'https://jend.app' ||
    (/^https:\/\//.test(origin) && origin === globalThis.location?.origin) ||
    /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(origin)
  )
}

// Only the current site's API receives requests. Never use the pasted URL
// as an API endpoint or move the decryption key into query parameters.
export function parseDropLink(input: string): DropInvite | null {
  const match = /^(https?:\/\/[a-zA-Z0-9.:[\]-]+)\/receive#drop=([\w-]{22})\.([\w-]{43})$/.exec(
    input.trim(),
  )
  if (!match) return null
  const [, origin, id, key] = match
  return safeOrigin(origin) && token(id, 22) && token(key, 43) ? { id, key } : null
}

function checkBrowser() {
  if (!safeOrigin(location.origin) || !globalThis.crypto?.subtle)
    throw new DropError('Open JEND over HTTPS to use encrypted links.')
}

function problem(status: number) {
  switch (status) {
    case 404:
    case 410:
      return 'Link expired or unavailable. Ask for a new link.'
    case 409:
      return 'This link is already in use. Ask for a new link.'
    case 403:
      return 'Access denied. Check the link or network.'
    case 413:
      return 'This network refused the upload size.'
    case 429:
      return 'HTTPS transfer limit reached. Try again later.'
    default:
      return 'HTTPS transfer unavailable. Check your connection and try again.'
  }
}

async function request(
  op: string,
  id: string,
  fields: object,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  // A retry reuses the original encrypted body, claim and nonce exactly.
  const body = JSON.stringify({ op, id, ...fields })
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, op === 'put' || op === 'get' ? 15000 : 5000)
    try {
      const response = await fetch('/api/drop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        body,
        signal: controller.signal,
        keepalive: op === 'cancel',
      })
      const status = response.status
      if (status !== 200)
        throw new DropError(problem(status), status, status === 408 || status >= 500)
      const result = await response.json()
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new DropError(invalid)
      signal.throwIfAborted()
      return result
    } catch (error) {
      signal.throwIfAborted()
      const failure = error instanceof DropError ? error : new DropError(problem(0), 0, true)
      if (!failure.transient || op === 'status' || attempt === 2) throw failure
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    await new Promise((done) => setTimeout(done, 250 * (attempt + 1)))
  }
}

function random(size: number) {
  return encode(crypto.getRandomValues(new Uint8Array(size)))
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

async function cipher({ id, key }: DropInvite) {
  const aes = await crypto.subtle.importKey('raw', decode(key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const mac = await crypto.subtle.importKey(
    'raw',
    decode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  const params = (index: number, iv: Uint8Array<ArrayBuffer>) => ({
    name: 'AES-GCM',
    iv,
    additionalData: text.encode('jend-drop-v1:' + id + ':' + index),
  })
  const receipt = (hash: string) => text.encode('jend-drop-received-v1:' + id + ':' + hash)
  return {
    async encrypt(index: number, data: Uint8Array<ArrayBuffer>) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encrypted = await crypto.subtle.encrypt(params(index, iv), aes, data)
      const output = new Uint8Array(12 + encrypted.byteLength)
      output.set(iv)
      output.set(new Uint8Array(encrypted), 12)
      return encode(output)
    },
    async decrypt(index: number, body: unknown, limit: number) {
      try {
        if (
          typeof body !== 'string' ||
          body.length > Math.ceil(((limit + 28) * 4) / 3) ||
          !/^[A-Za-z0-9_-]+$/.test(body)
        )
          throw new Error()
        const input = decode(body)
        if (input.length < 28 || (index && input.length !== limit + 28)) throw new Error()
        const plain = await crypto.subtle.decrypt(
          params(index, input.subarray(0, 12)),
          aes,
          input.subarray(12),
        )
        return new Uint8Array(plain)
      } catch {
        throw new DropError(invalid)
      }
    },
    async sign(hash: string) {
      return encode(new Uint8Array(await crypto.subtle.sign('HMAC', mac, receipt(hash))))
    },
    verify(hash: string, value: string) {
      return crypto.subtle.verify('HMAC', mac, decode(value), receipt(hash))
    },
  }
}

// Bound memory and request concurrency even when a slow network is retrying.
async function chunks(
  size: number,
  progress: Progress,
  signal: AbortSignal,
  transfer: (index: number, offset: number, length: number, signal: AbortSignal) => Promise<void>,
) {
  const pool = new AbortController()
  const stop = () => pool.abort()
  let next = 0
  let completed = 0
  async function worker() {
    while (next < size) {
      const offset = next
      next += chunkSize
      const length = Math.min(chunkSize, size - offset)
      await transfer(1 + offset / chunkSize, offset, length, pool.signal)
      pool.signal.throwIfAborted()
      completed += length
      progress(completed)
    }
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await Promise.all([worker(), worker(), worker()])
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
  }
}

function safeName(name: string) {
  return validOffer({ name, size: 1 }) && !/[:\u007f-\u009f]|[. ]$/.test(name)
}

export async function sendDrop(file: File, kind: Kind, signal: AbortSignal, progress: Progress) {
  checkBrowser()
  signal.throwIfAborted()
  if (file.size > dropLimit) throw new DropError('HTTPS links support up to 8 MiB.')
  const name = kind === 'text' ? 'message.txt' : file.name
  if (!safeName(name)) throw new DropError('Rename this file before sending.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const id = random(16),
    key = random(32),
    owner = random(32)
  const cryptoBox = await cipher({ id, key })
  const sha256 = await digest(bytes)
  const metadata: Metadata = {
    name,
    size: file.size,
    kind,
    sha256,
    mime: kind === 'text' ? 'text/plain' : file.type || 'application/octet-stream',
  }
  const header = text.encode(JSON.stringify(metadata))
  if (header.length > 4096) throw new DropError('File details are too long.')
  signal.throwIfAborted()
  const cancel = async () => {
    try {
      await request('cancel', id, { owner }, new AbortController().signal)
    } catch (error) {
      if (!(error instanceof DropError && [404, 410].includes(error.status))) throw error
    }
  }
  const expiresAt = Date.now() + 300000
  try {
    await request('create', id, { owner, size: file.size }, signal)
    await request('put', id, { owner, index: 0, body: await cryptoBox.encrypt(0, header) }, signal)
    await chunks(file.size, progress, signal, async (index, start, length, active) => {
      const body = await cryptoBox.encrypt(index, bytes.subarray(start, start + length))
      await request('put', id, { owner, index, body }, active)
    })
    await request('seal', id, { owner }, signal)
    signal.throwIfAborted()
  } catch (error) {
    void cancel().catch(() => {})
    throw error
  }
  return {
    url: location.origin + '/receive#drop=' + id + '.' + key,
    expiresAt,
    cancel,
    async status(): Promise<State> {
      const { state, receipt } = await request('status', id, { owner }, signal)
      if (state === 'ready' || state === 'claimed') return state
      if (state === 'received' && token(receipt, 43) && (await cryptoBox.verify(sha256, receipt)))
        return state
      throw new DropError('Delivery could not be verified. Check with the recipient.')
    },
  }
}

// Retain only the claim capability across a reload. Locked-down browsers
// which disable session storage can still retry in the current document.
const claims = new Map<string, string>()
function getClaim(id: string) {
  const name = 'jend-drop-claim:' + id
  let claim = claims.get(id)
  if (claim) return claim
  try {
    const saved = sessionStorage.getItem(name)
    if (token(saved, 43)) return saved
  } catch {
    /* storage unavailable */
  }
  claim = random(32)
  claims.set(id, claim)
  try {
    sessionStorage.setItem(name, claim)
  } catch {
    /* storage unavailable */
  }
  return claim
}

function parseMetadata(bytes: Uint8Array, size: unknown): Metadata {
  try {
    const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (
      typeof size === 'number' &&
      Number.isSafeInteger(size) &&
      size >= 0 &&
      size <= dropLimit &&
      metadata.size === size &&
      safeName(metadata.name) &&
      token(metadata.sha256, 43) &&
      typeof metadata.mime === 'string' &&
      (metadata.kind === 'file' || metadata.kind === 'text')
    )
      return metadata
  } catch {
    /* invalid or truncated metadata */
  }
  throw new DropError(invalid)
}

export async function claimDrop(invite: DropInvite, signal: AbortSignal) {
  checkBrowser()
  signal.throwIfAborted()
  const { id, key } = invite
  if (!token(id, 22) || !token(key, 43)) throw new DropError('Check the HTTPS link.')
  const cryptoBox = await cipher(invite)
  const claim = getClaim(id)
  const response = await request('claim', id, { claim }, signal)
  const { name, size, kind, sha256 } = parseMetadata(
    await cryptoBox.decrypt(0, response.body, 4096),
    response.size,
  )
  return {
    name,
    size,
    kind,
    async receive(progress: Progress) {
      signal.throwIfAborted()
      const bytes = new Uint8Array(size)
      await chunks(size, progress, signal, async (index, start, length, active) => {
        const { body } = await request('get', id, { claim, index }, active)
        bytes.set(await cryptoBox.decrypt(index, body, length), start)
      })
      if ((await digest(bytes)) !== sha256) throw new DropError(invalid)
      if (kind === 'text') {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          throw new DropError(invalid)
        }
      }
      // Untrusted MIME types must never turn received HTML into an active page.
      const file = new File([bytes], name, {
        type: kind === 'text' ? 'text/plain' : 'application/octet-stream',
      })
      const receipt = await cryptoBox.sign(sha256)
      signal.throwIfAborted()
      // The final response can be lost after the server consumed the link.
      // Keep verified bytes available even if confirmation cannot be delivered.
      await request('ack', id, { claim, receipt }, signal).catch(() => {})
      signal.throwIfAborted()
      claims.delete(id)
      try {
        sessionStorage.removeItem('jend-drop-claim:' + id)
      } catch {
        /* storage unavailable */
      }
      return file
    },
  }
}
