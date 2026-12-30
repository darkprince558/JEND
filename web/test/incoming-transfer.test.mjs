import { test } from 'node:test'
import assert from 'node:assert/strict'
import { receiveOne, transferWatch } from '../src/lib/incomingTransfer.ts'

function fixture() {
  const rtc = { disconnect() {} }
  const result = { items: [], errors: [], rtc }
  result.stop = receiveOne(
    rtc,
    () => {},
    (item) => result.items.push(item),
    (err) => result.errors.push(err),
  )
  result.message = rtc.onMessageReceived
  result.start = (size, totalChunks = Math.ceil(size / 16384)) =>
    result.message(JSON.stringify({ type: 'file-meta', name: 'résumé.txt', size, totalChunks }))
  return result
}
test('one exact item, no DOM, no clipboard, no automatic save', async () => {
  const f = fixture()
  f.start(16385)
  f.message(new ArrayBuffer(16384))
  assert.equal(f.items.length, 0)
  f.message(Uint8Array.of(42).buffer)
  f.message(new ArrayBuffer(1))
  assert.equal(f.items.length, 1)
  assert.equal(f.items[0].name, 'résumé.txt')
  assert.equal(f.items[0].blob.size, 16385)
  assert.equal(await f.items[0].blob.slice(-1).text(), '*')
})
test('empty files and CLI text are distinct', async () => {
  const empty = fixture()
  empty.start(0)
  assert.equal(empty.items[0].blob.size, 0)
  const text = fixture()
  text.start(2)
  text.message(JSON.stringify({ type: 'text', payload: 'é' }))
  assert.equal(await text.items[0].blob.text(), 'é')
})
test('abort, invalid headers, unexpected chunks and early disconnect never offer a file', () => {
  for (const run of [
    (f) => f.start(4, 0),
    (f) => f.message(new ArrayBuffer(2)),
    (f) => {
      f.start(2)
      f.message(new ArrayBuffer(3))
    },
    (f) => {
      f.start(2)
      f.rtc.onDataChannelClose()
    },
  ]) {
    const f = fixture()
    run(f)
    assert.equal(f.items.length, 0)
    assert.equal(f.errors.length, 1)
  }
  const f = fixture()
  f.start(1)
  f.stop()
  f.message(new ArrayBuffer(1))
  assert.equal(f.items.length, 0)
})

test('phone sessions reset chunk state and stop before accepting excess items', () => {
  const rtc = { disconnect() {} }
  const items = [],
    errors = [],
    acks = []
  receiveOne(
    rtc,
    () => {},
    (item) => items.push(item),
    (error) => errors.push(error),
    (size) => acks.push(size),
    { remainingBytes: 4, remainingItems: 2 },
  )
  rtc.onMessageReceived(
    JSON.stringify({ type: 'file-meta', name: 'test.jpg', size: 2, totalChunks: 1 }),
  )
  rtc.onMessageReceived(new ArrayBuffer(2))
  rtc.onMessageReceived(JSON.stringify({ type: 'text', payload: 'hi' }))
  rtc.onMessageReceived(JSON.stringify({ type: 'text', payload: 'overflow' }))
  assert.deepEqual(acks, [2, 2])
  assert.equal(items.length, 2)
  assert.equal(items[1].text, 'hi')
  assert.equal(errors.length, 1)
  assert.equal(rtc.onMessageReceived, undefined)
})

test('progress changes once per percent, activity still tracks individual frames across items', () => {
  const rtc = { disconnect() {} }
  const updates = []
  let beats = 0
  const size = 4096 * 16384
  const stop = receiveOne(
    rtc,
    (_, percent) => updates.push(percent),
    () => {},
    assert.fail,
    undefined,
    { remainingBytes: size * 2, remainingItems: 2 },
    undefined,
    () => beats++,
  )
  const frame = new ArrayBuffer(16384)
  rtc.onMessageReceived(JSON.stringify({ type: 'file-meta', name: 'data', size, totalChunks: 4096 }))
  for (let i = 0; i < 4096; i++) rtc.onMessageReceived(frame)
  assert.equal(beats, 4096)
  assert.deepEqual(updates, Array.from({ length: 100 }, (_, i) => i))
  rtc.onMessageReceived(JSON.stringify({ type: 'file-meta', name: 'next', size: 1, totalChunks: 1 }))
  assert.equal(updates.at(-1), 0)
  rtc.onMessageReceived(new ArrayBuffer(1))
  stop()
})

test('slow active transfers outlive ten minutes, then receipt has a fixed deadline', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const errors = []
  const watch = transferWatch((e) => errors.push(e))
  assert.equal(watch.waiting(), false)
  for (let i = 0; i < 15; i++) {
    t.mock.timers.tick(90000)
    watch.activity()
  }
  watch.awaitReceipt()
  assert.equal(watch.waiting(), true)
  t.mock.timers.tick(90000)
  watch.activity()
  t.mock.timers.tick(29999)
  assert.deepEqual(errors, [])
  t.mock.timers.tick(1)
  assert.match(errors[0], /No confirmation/)
})

test('stalled transfers expire, cancellation and delivery clear the timer', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const errors = []
  transferWatch(assert.fail).stop()
  const saved = transferWatch(assert.fail)
  saved.awaitReceipt()
  saved.stop()
  transferWatch((err) => errors.push(err))
  t.mock.timers.tick(120000)
  assert.match(errors[0], /stalled/)
})

test('ambiguous filenames are rejected before any receipt', () => {
  for (const name of ['..', '.', 'file\u202eexe', 'a'.repeat(256), '   ']) {
    const f = fixture()
    f.message(JSON.stringify({ type: 'file-meta', name, size: 0, totalChunks: 0 }))
    assert.deepEqual(f.items, [])
    assert.deepEqual(f.errors, ['Invalid file details.'])
  }
})
