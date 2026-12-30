import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { Pipe } from '../src/lib/pipe.ts'

async function until(fn) {
  for (let i = 0; i < 500; i++) {
    if (fn()) return
    await pause(5)
  }
  assert.fail('Timed out waiting for transfer')
}
function pair(t, save) {
  const old = globalThis.window
  globalThis.window = {
    showSaveFilePicker: async ({ suggestedName: name }) => ({
      name,
      createWritable: () => save(name),
    }),
  }
  const channel = () => ({
    readyState: 'open',
    bufferedAmount: 0,
    close() {
      this.readyState = 'closed'
    },
  })
  const a = channel(),
    b = channel()
  let bytes = 0
  function wire(dc, other) {
    dc.send = (data) => {
      const binary = typeof data !== 'string'
      if (binary) bytes += data.byteLength
      const frame = binary ? data.slice().buffer : data
      queueMicrotask(() => other.onmessage?.({ data: frame }))
    }
  }
  wire(a, b)
  wire(b, a)
  const left = new Map(),
    right = new Map()
  const connect = (dc, id, rows) =>
    new Pipe(
      dc,
      id,
      'Fake username',
      (e) => rows.set(e.id, { ...e }),
      () => {},
      () => {},
    )
  const x = connect(a, '123abc', left),
    y = connect(b, '456def', right)
  t.after(() => {
    x.dispose()
    y.dispose()
    globalThis.window = old
  })
  return { x, y, left, right, bytes: () => bytes }
}
test('two-way streaming, independent text receipt, disk backpressure and approval', async (t) => {
  const sizes = new Map()
  let resume
  const hold = new Promise((resolve) => {
    resume = resolve
  })
  const { x, y, left, right, bytes } = pair(t, (name) => ({
    async write(chunk) {
      await hold
      sizes.set(name, (sizes.get(name) || 0) + chunk.length)
    },
    async close() {},
    async abort() {},
  }))
  await pause(0)
  assert.equal(x.name, 'Guest-123abc')
  assert.equal(y.name, 'Guest-456def')
  const size = 65 * 1024 * 1024 + 11
  assert.ok(x.offer(new File([new Uint8Array(size)], 'large')))
  assert.ok(y.offer(new File(['ok'], 'small')))
  await pause(0)
  assert.equal(bytes(), 0)
  for (const row of [...left.values(), ...right.values()]) row.accept?.()
  await until(() => bytes() >= 2 * 1024 * 1024 + 2)
  let received
  assert.ok(
    x.text('still here', true, (v) => {
      received = v
    }),
  )
  await until(() => received)
  assert.ok(
    [...right.values()].some(
      (e) => e.private && e.text === 'still here' && e.who === 'Guest-456def',
    ),
  )
  assert.equal(bytes(), 2 * 1024 * 1024 + 2)
  resume()
  await until(
    () => [...left.values(), ...right.values()].filter((e) => e.state === 'Received').length === 2,
  )
  assert.equal(sizes.get('large'), size)
  assert.equal(sizes.get('small'), 2)
})
test('reject, cancel queued offer, save empty file, and send again on the same link', async (t) => {
  const saved = []
  const { x, left, right } = pair(t, (name) => ({
    async write() {},
    async close() {
      saved.push(name)
    },
    async abort() {},
  }))
  await pause(0)
  assert.equal(x.offer(new File([], '../bad')), false)
  for (const name of ['one', 'two', 'empty', 'after']) assert.ok(x.offer(new File([], name)))
  await pause(0)
  ;[...left.values()].find((e) => e.name === 'two').cancel()
  ;[...right.values()][0].decline()
  for (const name of ['empty', 'after']) {
    await until(() => [...right.values()].some((e) => e.name === name))
    ;[...right.values()].find((e) => e.name === name).accept()
  }
  await until(() => saved.length === 2)
  assert.deepEqual(saved, ['empty', 'after'])
  assert.deepEqual(
    [...left.values()].map((e) => e.state),
    ['Declined', 'Canceled', 'Received', 'Received'],
  )
})
test('aborted disk save never reports success, disconnect fails pending delivery', async (t) => {
  const { x, y, left, right } = pair(t, () => {
    throw Error('no space')
  })
  await pause(0)
  x.offer(new File(['a'], 'a.txt'))
  await pause(0)
  ;[...right.values()][0].accept()
  await until(() => [...left.values()][0].state === 'Declined')
  assert.equal([...right.values()][0].state.startsWith('Could not save'), true)
  let delivered
  x.text('pending', false, (ok) => {
    delivered = ok
  })
  y.close()
  x.close()
  assert.equal(delivered, false)
})
