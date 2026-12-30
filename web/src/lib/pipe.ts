import { savePicker, validOffer } from './diskTransfer.ts'

export type Entry = {
  id: string
  private?: boolean
  peer: string
  who: string
  mine: boolean
  text?: string
  name?: string
  size?: number
  state?: string
  done?: number
  completed?: number
  url?: string
  accept?: () => void
  decline?: () => void
  release?: () => void
  cancel?: () => void
}
type Sink = {
  write: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>
  close: () => Promise<void>
  abort: () => Promise<void>
}
type Incoming = {
  activity: number
  wire: string
  row: Entry
  written: number
  received: number
  tail: Promise<void>
  sink?: Sink
  busy?: boolean
}
type Outgoing = {
  activity: number
  row: Entry
  file: File
  credit: number
  queued: number
  wake?: () => void
}
const block = 256 * 1024,
  frame = 16384,
  windowBytes = 8 * block
const safe = (name: string, size: number) =>
  typeof name === 'string' &&
  !/[:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) &&
  validOffer({ name, size: size === 0 ? 1 : size })
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const check = (ok: unknown) => {
  if (!ok) throw Error('Invalid tunnel frame')
}

// A link has independent sending and receiving lanes. Control frames and chat
// can pass between binary frames. Credit comes only from completed writes.
export class Pipe {
  dc: RTCDataChannel
  id: string
  name: string
  update: (entry: Entry) => void
  private incoming?: Incoming
  private outgoing?: Outgoing
  private queue: Outgoing[] = []
  private closed = false
  private ready = false
  // A receiver can run out of disk while the previous window is in flight.
  // Ignore only that bounded remainder until the next ordered offer.
  private discard = 0
  private watchdog: ReturnType<typeof setInterval>
  private pending = new Map<string, (received: boolean) => void>()
  private cleanups = new Set<() => void>()
  constructor(
    dc: RTCDataChannel,
    id: string,
    name: string,
    update: (entry: Entry) => void,
    online: (name: string) => void,
    ended: () => void,
  ) {
    this.dc = dc
    this.id = id
    this.name = id
    this.update = update
    dc.binaryType = 'arraybuffer'
    dc.onclose = dc.onerror = () => {
      this.close()
      ended()
    }
    dc.onmessage = ({ data }) => {
      try {
        if (typeof data !== 'string') return this.receive(data)
        check(data.length <= 32768)
        const m = JSON.parse(data)
        if (!this.ready) {
          check(
            m.type === 'hello' &&
              typeof m.name === 'string' &&
              m.name.trim() &&
              m.name.length <= 32 &&
              !/[\p{Cc}\p{Cf}]/u.test(m.name),
          )
          this.name = 'Guest-' + id.slice(0, 6)
          this.ready = true
          online(this.name)
          return
        }
        if (m.type === 'read') {
          this.pending.get(m.id)?.(true)
          return
        }
        if (m.type === 'text') {
          check(typeof m.id === 'string' && /^[a-f0-9]{24}$/.test(m.id))
          check(typeof m.text === 'string' && m.text.length <= 16384)
          this.update({ ...this.row(false), text: m.text, private: m.private === true })
          this.control({ type: 'read', id: m.id })
          return
        }
        if (m.type === 'offer') {
          check(
            !this.incoming &&
              typeof m.id === 'string' &&
              /^[0-9a-f]{24}$/.test(m.id) &&
              safe(m.name, m.size),
          )
          this.discard = 0
          const row = {
            ...this.row(false),
            private: m.private === true,
            name: m.name,
            size: m.size,
            state: 'Offered',
          } as Entry
          const rec: Incoming = {
            activity: Date.now(),
            wire: m.id,
            row,
            received: 0,
            written: 0,
            tail: Promise.resolve(),
          }
          this.incoming = rec
          row.accept = () => void this.accept(rec)
          row.decline = () => this.reject(rec, 'Declined')
          this.update(row)
          return
        }
        if (m.type === 'abort') {
          if (this.incoming?.wire === m.id && this.incoming)
            this.reject(this.incoming, 'Interrupted', false)
          return
        }
        const out = this.outgoing
        if (!out || out.row.id !== m.id) return
        switch (m.type) {
          case 'accept':
            check(out.credit === -1)
            out.activity = Date.now()
            out.credit = 0
            void this.pump(out)
            break
          case 'credit':
            check(
              out.credit >= 0 &&
                m.bytes === out.credit + block &&
                m.bytes <= out.queued &&
                m.bytes < out.file.size,
            )
            out.activity = Date.now()
            out.credit = m.bytes
            out.wake?.()
            this.progress(out.row, m.bytes)
            break
          case 'saved':
            check(out.credit >= 0 && out.queued === out.file.size && m.bytes === out.file.size)
            this.finish(out, 'Received')
            break
          case 'decline':
            this.finish(out, 'Declined')
            break
          default:
            throw Error()
        }
      } catch {
        this.close()
        ended()
      }
    }
    this.watchdog = setInterval(() => {
      const cutoff = Date.now() - 120000
      if (
        (this.incoming?.sink && this.incoming.activity < cutoff) ||
        (this.outgoing && this.outgoing.credit >= 0 && this.outgoing.activity < cutoff)
      ) {
        this.close()
        ended()
      }
    }, 10000)
    this.control({ type: 'hello', name })
  }
  private row(mine: boolean): Entry {
    return { id: uid(), peer: this.id, who: this.name, mine }
  }
  private control(message: object) {
    if (!this.closed && this.dc.readyState === 'open') this.dc.send(JSON.stringify(message))
  }
  text(text: string, direct: boolean, ack: (received: boolean) => void) {
    const id = uid(),
      message = { type: 'text', text, id, private: direct }
    if (
      !this.ready ||
      this.closed ||
      this.dc.readyState !== 'open' ||
      this.dc.bufferedAmount > 4 * 1024 * 1024 ||
      this.pending.size >= 128 ||
      text.length > 16384 ||
      new TextEncoder().encode(JSON.stringify(message)).length > 32768
    )
      return false
    try {
      this.control(message)
    } catch {
      return false
    }
    const timer = setTimeout(() => this.pending.get(id)?.(false), 30000)
    this.pending.set(id, (ok) => {
      clearTimeout(timer)
      this.pending.delete(id)
      ack(ok)
    })
    return true
  }
  offer(file: File, direct = false) {
    if (this.queue.length >= 1000 || this.closed || !this.ready || !safe(file.name, file.size))
      return false
    const row: Entry = {
      ...this.row(true),
      private: direct,
      name: file.name,
      size: file.size,
      state: 'Queued',
    }
    const out: Outgoing = { activity: Date.now(), file, row, credit: -1, queued: 0 }
    row.cancel = () => {
      if (this.outgoing === out) {
        this.control({ type: 'abort', id: row.id })
        this.finish(out, 'Canceled')
      } else if (this.queue.includes(out)) {
        this.queue = this.queue.filter((item) => item !== out)
        delete row.cancel
        row.state = 'Canceled'
        this.update(row)
      }
    }
    this.queue.push(out)
    this.update(row)
    this.next()
    return true
  }
  private next() {
    if (this.outgoing || this.closed) return
    const out = this.queue.shift()
    if (!out) return
    this.outgoing = out
    out.row.state = 'Waiting for approval'
    this.update(out.row)
    const { id, name, size } = out.row
    this.control({ type: 'offer', id, name, size, private: out.row.private })
  }
  private finish(out: Outgoing, state: string) {
    if (out !== this.outgoing) return
    this.outgoing = undefined
    out.wake?.()
    delete out.row.cancel
    out.row.state = state
    this.update(out.row)
    this.next()
  }
  private progress(row: Entry, n: number) {
    const pct = Math.floor((n * 100) / (row.size || 1))
    if (pct === row.done) return
    row.completed = n
    row.done = pct
    row.state = 'Transferring'
    this.update(row)
  }
  private async pump(out: Outgoing) {
    try {
      const { file } = out
      this.progress(out.row, 0)
      while (out.queued < file.size) {
        if (out.queued - out.credit >= windowBytes)
          await new Promise<void>((resolve) => {
            out.wake = resolve
          })
        if (this.outgoing !== out) return
        const end = Math.min(file.size, out.queued + block)
        const bytes = await file.slice(out.queued, end).arrayBuffer()
        if (this.outgoing !== out) return
        check(bytes.byteLength === end - out.queued)
        while (this.dc.bufferedAmount > 1024 * 1024) {
          await new Promise((r) => setTimeout(r, 10))
          if (this.outgoing !== out) return
        }
        for (let i = 0; i < bytes.byteLength; i += frame)
          this.dc.send(new Uint8Array(bytes, i, Math.min(frame, bytes.byteLength - i)))
        out.queued = end
      }
    } catch {
      if (this.outgoing === out) {
        this.control({ type: 'abort', id: out.row.id })
        this.finish(out, 'Interrupted')
      }
    }
  }
  private reject(rec: Incoming, state: string, notify = true) {
    if (this.incoming !== rec) return
    this.incoming = undefined
    this.buffer = undefined
    void rec.sink?.abort().catch(() => {})
    const row = rec.row
    row.state = state
    delete row.accept
    delete row.decline
    this.update(row)
    if (notify) this.control({ type: 'decline', id: rec.wire })
  }
  private async accept(rec: Incoming) {
    if (rec.busy || this.incoming !== rec) return
    rec.busy = true
    const row = rec.row
    try {
      const pick = savePicker()
      let sink: Sink
      if (pick) {
        const handle = await pick({ suggestedName: row.name! })
        if (this.incoming !== rec) return
        sink = await handle.createWritable()
      } else {
        // Store in the browser's private file system until the user downloads.
        // Never fall back to buffering an arbitrarily large attachment in RAM.
        const root = await navigator.storage.getDirectory()
        const key = 'jend-' + uid()
        const handle = await root.getFileHandle(key, { create: true })
        const remove = () => {
          this.cleanups.delete(remove)
          void root.removeEntry(key).catch(() => {})
        }
        this.cleanups.add(remove)
        const writer = await handle.createWritable().catch((err) => {
          remove()
          throw err
        })
        sink = {
          write: (bytes) => writer.write(bytes),
          abort: async () => {
            try {
              await writer.abort()
            } finally {
              remove()
            }
          },
          close: async () => {
            await writer.close()
            const file = await handle.getFile()
            if (this.incoming !== rec) {
              remove()
              return
            }
            const url = URL.createObjectURL(file)
            row.url = url
            const release = () => {
              URL.revokeObjectURL(url)
              remove()
              this.cleanups.delete(remove)
              this.cleanups.delete(release)
            }
            this.cleanups.add(release)
            row.release = () => {
              release()
              delete row.url
              delete row.release
              row.state = 'Removed'
              this.update(row)
            }
          },
        }
      }
      if (this.incoming !== rec) {
        await sink.abort()
        return
      }
      rec.activity = Date.now()
      rec.sink = sink
      delete row.accept
      delete row.decline
      this.progress(row, 0)
      this.control({ type: 'accept', id: rec.wire })
      if (!row.size) this.flush(rec, new Uint8Array())
    } catch (e) {
      this.reject(
        rec,
        e instanceof DOMException && e.name === 'AbortError'
          ? 'Canceled'
          : 'Could not save. Try desktop Chrome, Edge or the CLI.',
      )
    }
  }
  private receive(data: ArrayBuffer) {
    const rec = this.incoming
    if (
      !rec &&
      data instanceof ArrayBuffer &&
      data.byteLength > 0 &&
      data.byteLength <= frame &&
      this.discard >= data.byteLength
    ) {
      this.discard -= data.byteLength
      return
    }
    if (!rec?.sink || !(data instanceof ArrayBuffer)) throw Error()
    const remaining = rec.row.size! - rec.received
    check(
      remaining > 0 &&
        data.byteLength === Math.min(frame, remaining) &&
        rec.received + data.byteLength - rec.written <= windowBytes,
    )
    this.buffer ??= new Uint8Array(Math.min(block, remaining))
    this.buffer.set(new Uint8Array(data), rec.received % block)
    rec.activity = Date.now()
    rec.received += data.byteLength
    if (rec.received % block === 0 || rec.received === rec.row.size) {
      const bytes = this.buffer
      this.buffer = undefined
      this.flush(rec, bytes)
    }
  }
  private buffer?: Uint8Array<ArrayBuffer>
  private flush(rec: Incoming, bytes: Uint8Array<ArrayBuffer>) {
    rec.tail = rec.tail
      .then(async () => {
        if (this.incoming !== rec) return
        if (bytes.length) await rec.sink!.write(bytes)
        if (this.incoming !== rec) return
        rec.written += bytes.length
        const row = rec.row
        if (rec.written === row.size) {
          await rec.sink!.close()
          if (this.incoming !== rec) return
          this.incoming = undefined
          row.state = row.url ? 'Ready to download' : 'Saved'
          this.update(row)
          this.control({ type: 'saved', id: rec.wire, bytes: rec.written })
        } else {
          this.progress(row, rec.written)
          this.control({ type: 'credit', id: rec.wire, bytes: rec.written })
        }
      })
      .catch(() => {
        if (this.incoming !== rec) return
        this.discard = windowBytes
        this.reject(rec, 'Write failed')
      })
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.watchdog)
    for (const done of this.pending.values()) done(false)
    if (this.incoming) this.reject(this.incoming, 'Interrupted', false)
    if (this.outgoing) this.finish(this.outgoing, 'Interrupted')
    for (const out of this.queue) {
      delete out.row.cancel
      this.update({ ...out.row, state: 'Interrupted' })
    }
    this.queue = []
    this.dc.onclose = this.dc.onerror = this.dc.onmessage = null
    this.dc.close()
  }
  dispose() {
    this.close()
    for (const fn of this.cleanups) fn()
    this.cleanups.clear()
  }
}
