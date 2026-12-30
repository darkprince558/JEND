import { memoryLimit, validOffer, type DiskOffer } from './diskTransfer.ts'
import { checkInput, type Policy } from './transferOptions.ts'
import type { JendWebRTC } from './webrtc'

export type Incoming = { name: string; blob: Blob; text?: string }

// Keep a single timer while bytes flow, independent of percentage redraws.
// After the final frame only a receipt can complete a send.
export function transferWatch(fail: (reason: string) => void) {
  const idle = 120000
  let deadline = Date.now() + idle
  let waiting = false
  let timer = setTimeout(check, idle)
  function check() {
    const left = deadline - Date.now()
    if (left > 0) timer = setTimeout(check, left)
    else
      fail(
        waiting
          ? 'No confirmation. Check the other device before retrying.'
          : 'Transfer stalled. Check both devices and try again.',
      )
  }
  return {
    activity() {
      if (!waiting) deadline = Date.now() + idle
    },
    awaitReceipt() {
      waiting = true
      deadline = Date.now() + idle
    },
    waiting: () => waiting,
    stop: () => clearTimeout(timer),
  }
}

// Web senders stream immediately after joining. Buffer one complete item in
// memory. Only the recipient's separate Save action may trigger a download.
export function receiveOne(
  rtc: Pick<JendWebRTC, 'onMessageReceived' | 'onDataChannelClose' | 'onError' | 'disconnect'>,
  progress: (name: string, percent: number, received: number, total: number) => void,
  ready: (item: Incoming) => void,
  failed: (message: string) => void,
  acknowledge?: (bytes: number) => void,
  session?: { remainingBytes: number; remainingItems: number },
  diskOffer?: (offer: DiskOffer) => void,
  activity?: () => void,
  policy?: Policy,
) {
  let meta: { name: string; size: number; totalChunks: number } | undefined
  let chunks: ArrayBuffer[] = []
  let received = 0
  let lastPercent = -1
  let ended = false
  const stop = () => {
    ended = true
    chunks = []
    rtc.onMessageReceived = rtc.onDataChannelClose = rtc.onError = undefined
    rtc.disconnect()
  }
  const fail = (reason: string) => {
    if (ended) return
    stop()
    failed(reason)
  }
  const finish = (item: Incoming) => {
    if (session) {
      if (item.blob.size > session.remainingBytes || !session.remainingItems)
        return fail('Inbox full. Save your files and pair again.')
      session.remainingBytes -= item.blob.size
      session.remainingItems--
      meta = undefined
      chunks = []
      received = 0
      lastPercent = -1
    }
    acknowledge?.(item.blob.size)
    if (!session) stop()
    ready(item)
  }
  rtc.onError = fail
  rtc.onDataChannelClose = () => fail('Peer disconnected before the transfer finished.')
  rtc.onMessageReceived = (data) => {
    if (ended) return
    try {
      if (typeof data === 'string') {
        const m = JSON.parse(data)
        if (!session && !meta && diskOffer && m.type === 'disk-offer') {
          if (!validOffer(m)) return fail('Invalid file details.')
          const reason = policy && checkInput(m.size, false, policy)
          if (reason) return fail(reason)
          diskOffer({ name: m.name, size: m.size })
          ended = true
          return
        }
        // Older native web senders precede text with an unused file header.
        if (m.type === 'text' && typeof m.payload === 'string' && !received) {
          if (session && (meta || m.payload.length > 48000 || new Blob([m.payload]).size > 48000))
            return fail('Unexpected text data.')
          const blob = new Blob([m.payload], { type: 'text/plain' })
          const reason = policy && checkInput(blob.size, true, policy)
          if (reason) return fail(reason)
          return finish({
            name: 'jend-text.txt',
            text: m.payload,
            blob,
          })
        }
        if (
          meta ||
          m.type !== 'file-meta' ||
          typeof m.name !== 'string' ||
          m.name.length > 255 ||
          // In-memory transfers also support empty files.
          !validOffer({ name: m.name, size: m.size === 0 ? 1 : m.size }) ||
          m.size > memoryLimit ||
          m.totalChunks !== Math.ceil(m.size / 16384)
        )
          return fail('Invalid file details.')
        if (session && (m.size > session.remainingBytes || !session.remainingItems))
          return fail('Inbox full. Save your files and pair again.')
        // A legacy native text header can precede the actual text frame.
        // Decide the kind at the first payload, before buffering any bytes.
        const pendingText = policy?.accept === 'text' && m.size > 0 && m.size <= 48000
        const reason = policy && checkInput(m.size, pendingText, policy)
        if (reason) return fail(reason)
        meta = m
      } else {
        if (
          !meta ||
          !(data instanceof ArrayBuffer) ||
          data.byteLength !== Math.min(16384, meta.size - received)
        ) {
          return fail('Unexpected file data.')
        }
        if (policy?.accept === 'text') return fail('File blocked. Receive is set to text only.')
        chunks.push(data)
        received += data.byteLength
      }
      if (!meta) return
      if (received === meta.size) return finish({ name: meta.name, blob: new Blob(chunks) })
      activity?.()
      const percent = Math.floor((100 * received) / meta.size)
      if (percent !== lastPercent) {
        lastPercent = percent
        progress(meta.name, percent, received, meta.size)
      }
    } catch {
      fail('Could not read this transfer.')
    }
  }
  return stop
}

export function saveIncoming(item: Incoming) {
  const url = URL.createObjectURL(item.blob)
  const link = document.createElement('a')
  link.href = url
  link.download = item.name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
