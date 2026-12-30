import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { JendWebRTC } from '../src/lib/webrtc.ts'

const KiB = 1024
const frameSize = 16 * KiB
const blockSize = 512 * KiB
const highWater = 2 * blockSize

function fixture(size) {
  const channel = new EventTarget()
  const frames = [], reads = [], progress = []
  const source = Uint8Array.from({ length: size }, (_, i) => i % 251)
  const file = new File([source], 'test.bin')
  const peer = Object.assign(Object.create(JendWebRTC.prototype), { dataChannel: channel })
  Object.assign(channel, {
    readyState: 'open', bufferedAmountLowThreshold: 777, bufferedAmount: 0,
    send(data) {
      if (typeof data === 'string') this.header = JSON.parse(data)
      else frames.push(new Uint8Array(data))
    },
  })
  const input = {
    name: file.name, size,
    slice(start, end) {
      reads.push(end - start)
      return file.slice(start, end)
    },
  }
  const send = () => peer.sendFile(input, n => progress.push(n))
  return { source, channel, frames, reads, progress, send, input, peer }
}

function assertClean(channel) {
  for (const name of ['bufferedamountlow', 'close', 'error'])
    assert.equal(getEventListeners(channel, name).length, 0)
  assert.equal(channel.bufferedAmountLowThreshold, 777)
}

test('bounded reads preserve wire framing, exact bytes and progress through uneven tails', async () => {
  for (const size of [0, 1, frameSize, blockSize, 2 * blockSize + frameSize + 5]) {
    const { source, channel, frames, reads, progress, send } = fixture(size)
    await send()
    const totalChunks = Math.ceil(size / frameSize)
    assert.deepEqual(channel.header, { type: 'file-meta', name: 'test.bin', size, totalChunks })
    assert.equal(reads.length, Math.ceil(size / blockSize))
    assert.ok(reads.every(length => length <= blockSize))
    assert.equal(frames.length, totalChunks)
    for (const [i, frame] of frames.entries())
      assert.deepEqual(frame, source.subarray(i * frameSize, (i + 1) * frameSize))
    assert.equal(progress.at(-1), size ? 99 : undefined)
    assert.ok(progress.every((n, i) => n > (progress[i - 1] || 0)))
  }
})

test('backpressure pauses at 1 MiB and resumes on drain without leaving listeners', async () => {
  const { channel, frames, send } = fixture(blockSize)
  channel.bufferedAmount = highWater - frameSize
  const write = channel.send
  channel.send = function (data) {
    write.call(this, data)
    if (typeof data !== 'string') this.bufferedAmount += data.byteLength
  }
  const done = send()
  // Wait for the first File read to complete.
  for (let i = 0; !frames.length && i < 1000; i++) await tick()
  assert.equal(frames.length, 1)
  assert.equal(channel.bufferedAmount, highWater)
  channel.bufferedAmount = blockSize
  channel.dispatchEvent(new Event('bufferedamountlow'))
  await done
  assert.equal(frames.length, 32)
  assertClean(channel)
})

test('close or error while stalled stops before the next read', async () => {
  for (const event of ['close', 'error']) {
    const { channel, reads, send } = fixture(frameSize)
    channel.bufferedAmount = highWater
    const done = send()
    channel.dispatchEvent(new Event(event))
    await assert.rejects(done, /disconnected/)
    assert.equal(reads.length, 0)
    assertClean(channel)
  }
})

test('late and truncated reads cannot enqueue a frame', async () => {
  for (const cancel of [true, false]) {
    const { input, peer, send, frames } = fixture(frameSize)
    input.slice = () => ({ arrayBuffer: async () => {
      if (cancel) peer.closed = true
      return new ArrayBuffer(cancel ? frameSize : frameSize - 1)
    } })
    await assert.rejects(send(), cancel ? /disconnected/ : /changed/)
    assert.equal(frames.length, 0)
  }
})

test('sender reports activity at block boundaries independently of UI progress', async () => {
  const { peer, input, progress } = fixture(blockSize * 2 + 1)
  let blocks = 0
  await peer.sendFile(input, (n) => progress.push(n), undefined, () => blocks++)
  assert.equal(blocks, 3)
  assert.equal(progress.at(-1), 99)
})
