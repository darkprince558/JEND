import type { JendWebRTC } from './webrtc'

export const memoryLimit = 512 * 1024 * 1024
export const blockBytes = 512 * 1024
export const windowBytes = 8 * blockBytes
const frameBytes = 16384
export const directHelp =
  'Large files need a direct connection. Try the same network or use the JEND CLI.'
export const diskHelp =
  'To save this large file, open the link in desktop Chrome or Edge, or use the JEND CLI.'

export function fileSize(n: number) {
  if (n < 1024) return n + ' B'
  const power = Math.min(5, Math.floor(Math.log2(n) / 10))
  return (
    (n / 1024 ** power).toFixed(power > 2 ? 2 : 1) +
    ' ' +
    ['', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'][power]
  )
}

type Peer = Pick<JendWebRTC, 'sendData' | 'sendFile' | 'isDirect' | 'onMessageReceived'>
type Failure = (reason: string) => void
type Activity = (written: number, total: number) => void
type Writer = Pick<FileSystemWritableFileStream, 'write' | 'close' | 'abort'>
export type DiskOffer = { name: string; size: number }
export type SaveTarget = { name: string; createWritable: () => Promise<Writer> }
export type SavePicker = (options: { suggestedName: string }) => Promise<SaveTarget>

export function savePicker() {
  const browser = window as Window & { showSaveFilePicker?: SavePicker }
  return browser.showSaveFilePicker?.bind(browser)
}

export function validOffer(offer: DiskOffer) {
  return (
    typeof offer.name === 'string' &&
    !!offer.name.trim() &&
    !/[\\/]/.test(offer.name) &&
    offer.name !== '.' &&
    offer.name !== '..' &&
    !Array.from(offer.name).some(
      (c) => c.charCodeAt(0) < 32 || /[\u202a-\u202e\u2066-\u2069]/.test(c),
    ) &&
    new TextEncoder().encode(offer.name).length <= 255 &&
    Number.isSafeInteger(offer.size) &&
    offer.size > 0
  )
}

// Only grant another block after the corresponding disk write. RTC's own
// bufferedAmount alone cannot tell us when the other device's disk is slow.
export function sendToDisk(
  peer: Peer,
  file: File,
  activity: Activity,
  saved: () => void,
  fail: Failure,
) {
  let written = -1,
    queued = 0,
    stopped = false,
    offered = false
  let waiting: (() => void) | undefined
  const stop = () => {
    stopped = true
    waiting?.()
  }
  function failed(reason: string) {
    if (stopped) return
    stop()
    fail(reason)
  }
  const flow = {
    async permit(end: number) {
      if (end - written > windowBytes)
        await new Promise<void>((resolve) => {
          waiting = resolve
        })
      if (stopped) throw Error('Cancelled')
    },
    queued(end: number) {
      queued = end
    },
  }
  peer.onMessageReceived = (data) => {
    if (stopped) return
    try {
      if (!offered || typeof data !== 'string') throw Error()
      const message = JSON.parse(data)
      if (message.type === 'disk-declined')
        return failed('The receiver could not save the file. Try the JEND CLI.')
      if (
        message.type === 'disk-saved' &&
        queued === file.size &&
        message.size === file.size &&
        written >= 0 &&
        file.size - written <= blockBytes
      ) {
        stop()
        saved()
        return
      }
      const next = written < 0 ? 0 : written + blockBytes
      if (
        message.type !== 'disk-credit' ||
        message.bytes !== next ||
        next > queued ||
        next >= file.size
      )
        throw Error()
      written = next
      activity(written, file.size)
      if (written === 0) {
        void peer
          .sendFile(file, () => {}, flow)
          .catch(() => failed('Sending stopped. Check the original file and try again.'))
      } else {
        waiting?.()
        waiting = undefined
      }
    } catch {
      failed('Invalid transfer receipt.')
    }
  }
  void peer
    .isDirect()
    .then((direct) => {
      if (stopped) return
      if (!direct) return failed(directHelp)
      offered = true
      peer.sendData(JSON.stringify({ type: 'disk-offer', name: file.name, size: file.size }))
    })
    .catch(() => failed(directHelp))
  return stop
}

export function receiveOnDisk(
  peer: Peer,
  offer: DiskOffer,
  activity: Activity,
  saved: (name: string) => void,
  fail: Failure,
) {
  let received = 0,
    written = 0,
    started = false,
    stopped = false
  let block: Uint8Array<ArrayBuffer> | undefined
  let writer: Writer | undefined
  let tail = Promise.resolve()
  const stop = () => {
    stopped = true
    block = undefined
    if (writer) void writer.abort().catch(() => {})
    writer = undefined
  }
  function failed(reason: string) {
    if (stopped) return
    stop()
    peer.sendData(JSON.stringify({ type: 'disk-declined' }))
    fail(reason)
  }
  const invalid = () => failed('Unexpected file data. Nothing was saved.')
  peer.onMessageReceived = (data) => {
    if (stopped) return
    const sink = writer
    if (
      !sink ||
      !(data instanceof ArrayBuffer) ||
      received >= offer.size ||
      data.byteLength !== Math.min(frameBytes, offer.size - received) ||
      received + data.byteLength - written > windowBytes
    )
      return invalid()
    block ??= new Uint8Array(Math.min(blockBytes, offer.size - received))
    block.set(new Uint8Array(data), received % blockBytes)
    received += data.byteLength
    if (received % blockBytes && received !== offer.size) return
    const chunk = block
    block = undefined
    tail = tail
      .then(async () => {
        if (stopped) return
        await sink.write(chunk)
        if (stopped) return
        written += chunk.length
        activity(written, offer.size)
        if (written === offer.size) {
          await sink.close()
          if (stopped) return
          writer = undefined
          stopped = true
          peer.sendData(JSON.stringify({ type: 'disk-saved', size: written }))
          saved(destination)
        } else {
          peer.sendData(JSON.stringify({ type: 'disk-credit', bytes: written }))
        }
      })
      .catch(() => failed('Could not save the file. Check free space and try again.'))
  }
  let destination = offer.name
  async function choose(pick: SavePicker) {
    if (started || stopped) return
    started = true
    try {
      // Must run before the first await to preserve the button's user gesture.
      const handle = await pick({ suggestedName: offer.name })
      if (stopped) return
      const sink = await handle.createWritable()
      if (stopped) return void sink.abort().catch(() => {})
      destination = handle.name
      writer = sink
      activity(0, offer.size)
      peer.sendData(JSON.stringify({ type: 'disk-credit', bytes: 0 }))
    } catch (error) {
      failed(
        error instanceof DOMException && error.name === 'AbortError'
          ? 'Save canceled. Ask for a new code to try again.'
          : 'Could not open the destination. Try another folder or use the JEND CLI.',
      )
    }
  }
  if (!validOffer(offer)) invalid()
  return { choose, stop }
}
