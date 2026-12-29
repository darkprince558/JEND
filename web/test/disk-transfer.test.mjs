import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { JendWebRTC } from '../src/lib/webrtc.ts'
import { bundle, validateSelection } from '../src/lib/bundle.ts'
import {
  blockBytes,
  windowBytes,
  receiveOnDisk,
  sendToDisk,
  fileSize,
  validOffer,
} from '../src/lib/diskTransfer.ts'

const noop = () => {}
const huge = { name: 'disk.img', size: 2 ** 40 + 17 }
const offered = (size) => ({ name: 'test.bin', size })
test('single files above one TiB are not buffered or archived and do not relax other limits', async () => {
  assert.equal(validOffer(huge), true)
  assert.equal(fileSize(huge.size), '1.00 TiB')
  assert.equal(await bundle([huge], {}, undefined, true), huge)
  assert.throws(() => validateSelection([huge]), /512/)
  assert.throws(() => validateSelection([huge, huge], true), /128/)
  for (const name of ['../file', '\\file', '.', '', 'evil\u202etxt'])
    assert.equal(validOffer({ name, size: huge.size }), false)
  for (const size of [0, -1, 2 ** 53, 1.5, Infinity]) assert.equal(validOffer(offered(size)), false)
})

test('a >1 TiB offer waits for consent and pauses after the four MiB write window', async () => {
  const channel = new EventTarget()
  const headers = []
  let sent = 0,
    reads = 0
  Object.assign(channel, {
    bufferedAmount: 0,
    readyState: 'open',
    send(data) {
      if (typeof data === 'string') headers.push(JSON.parse(data))
      else sent += data.byteLength
    },
  })
  const peer = Object.assign(Object.create(JendWebRTC.prototype), {
    dataChannel: channel,
    isDirect: async () => true,
  })
  const block = new ArrayBuffer(blockBytes)
  const file = {
    ...huge,
    slice(start, end) {
      assert.equal(start, reads)
      reads = end
      return { arrayBuffer: async () => block }
    },
  }
  const failures = []
  const stop = sendToDisk(
    peer,
    file,
    noop,
    () => assert.fail('false receipt'),
    (message) => failures.push(message),
  )
  await tick()
  assert.deepEqual(headers, [{ type: 'disk-offer', ...huge }])
  assert.equal(reads, 0)
  const credit = (bytes) => peer.onMessageReceived(JSON.stringify({ type: 'disk-credit', bytes }))
  credit(0)
  await tick()
  assert.equal(reads, windowBytes)
  assert.equal(sent, windowBytes)
  credit(blockBytes)
  await tick()
  assert.equal(sent, windowBytes + blockBytes)
  stop()
  credit(2 * blockBytes)
  await tick()
  assert.equal(reads, windowBytes + blockBytes)
  assert.deepEqual(failures, [])
})

test('large sender rejects indirect routes, unsolicited credits and premature completion', async () => {
  for (const direct of [false, true]) {
    let offers = 0
    const errors = []
    const peer = {
      sendData: () => offers++,
      isDirect: async () => direct,
      sendFile() {
        assert.fail('no bytes before consent')
      },
    }
    sendToDisk(
      peer,
      huge,
      noop,
      () => assert.fail('false receipt'),
      (m) => errors.push(m),
    )
    await tick()
    if (direct) peer.onMessageReceived(JSON.stringify({ type: 'disk-saved', size: huge.size }))
    assert.equal(offers, direct ? 1 : 0)
    assert.equal(errors.length, 1)
  }
})

function fixture(offer, writer) {
  const frames = [],
    errors = [],
    saved = []
  const peer = { sendData: (s) => frames.push(JSON.parse(s)) }
  const receiver = receiveOnDisk(
    peer,
    offer,
    noop,
    (n) => saved.push(n),
    (m) => errors.push(m),
  )
  const choose = () =>
    receiver.choose(async () => ({ name: 'chosen.bin', createWritable: async () => writer }))
  const send = (data) => peer.onMessageReceived(data)
  return { send, receiver, choose, frames, errors, saved }
}

test('disk receiver waits for close and commits the exact tail before acknowledging', async () => {
  const writes = []
  const gate = Promise.withResolvers()
  const f = fixture(offered(blockBytes + 3), {
    write: async (data) => writes.push(data),
    close: () => gate.promise,
    abort: async () => assert.fail('unexpected abort'),
  })
  await f.choose()
  for (let n = 0; n < blockBytes / 16384; n++) f.send(new Uint8Array(16384).fill(n).buffer)
  f.send(new Uint8Array([7, 8, 9]).buffer)
  await tick()
  assert.deepEqual(f.frames, [
    { type: 'disk-credit', bytes: 0 },
    { type: 'disk-credit', bytes: blockBytes },
  ])
  assert.equal(writes.length, 2)
  assert.ok(writes[0].every((v, i) => v === Math.floor(i / 16384)))
  assert.deepEqual([...writes[1]], [7, 8, 9])
  assert.deepEqual(f.saved, [])
  gate.resolve()
  await tick()
  assert.deepEqual(f.saved, ['chosen.bin'])
  assert.deepEqual(f.frames.at(-1), { type: 'disk-saved', size: blockBytes + 3 })
  assert.deepEqual(f.errors, [])
})

test('a slow disk, cancellation, malformed input and failed commits never produce a receipt', async () => {
  for (const mode of ['overrun', 'abort', 'malformed', 'close', 'write']) {
    let aborted = 0
    const f = fixture(mode === 'overrun' ? huge : offered(1), {
      write: async () => {
        if (mode === 'write') throw Error('full')
      },
      close: async () => {
        if (mode === 'close') throw Error('failed')
      },
      abort: async () => aborted++,
    })
    await f.choose()
    if (mode === 'overrun') {
      for (let i = 0; i <= windowBytes / 16384; i++) f.send(new ArrayBuffer(16384))
    } else {
      f.send(new ArrayBuffer(mode === 'malformed' ? 2 : 1))
      if (mode === 'abort') f.receiver.stop()
    }
    await tick()
    assert.equal(aborted, 1)
    assert.equal(f.errors.length, mode === 'abort' ? 0 : 1)
    assert.deepEqual(f.saved, [])
    assert.equal(
      f.frames.some((m) => m.type === 'disk-saved'),
      false,
    )
  }
})

test('offset acknowledgments stay exact over one TiB without allocating a huge file', async () => {
  let last = 0,
    saved = 0
  const errors = []
  const peer = {
    isDirect: async () => true,
    sendData: noop,
    async sendFile(file, progress, flow) {
      // Model the write ledger, skipping actual reads, sends and writes.
      for (let end = blockBytes; end < file.size; end += blockBytes) {
        flow.queued(end)
        this.onMessageReceived('{"type":"disk-credit","bytes":' + end + '}')
      }
      flow.queued(file.size)
      this.onMessageReceived(JSON.stringify({ type: 'disk-saved', size: file.size }))
    },
  }
  sendToDisk(
    peer,
    huge,
    (n) => {
      last = n
    },
    () => saved++,
    (m) => errors.push(m),
  )
  await tick()
  peer.onMessageReceived('{"type":"disk-credit","bytes":0}')
  await tick()
  assert.equal(last, 2 ** 40)
  assert.equal(saved, 1)
  assert.deepEqual(errors, [])
})

test('the direct route guard stops on route change and detaches on cancellation', async () => {
  const iceTransport = new EventTarget()
  let changes = 0
  const peer = Object.assign(Object.create(JendWebRTC.prototype), {
    peerConnection: { sctp: { transport: { iceTransport } } },
    isDirect: async () => false,
  })
  const off = peer.watchDirectRoute(() => changes++)
  iceTransport.dispatchEvent(new Event('selectedcandidatepairchange'))
  await tick()
  assert.equal(changes, 1)
  off()
  iceTransport.dispatchEvent(new Event('selectedcandidatepairchange'))
  await tick()
  assert.equal(changes, 1)
})
