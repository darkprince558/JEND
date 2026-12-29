import assert from 'node:assert/strict'
import test from 'node:test'
import { downloadBlob } from '../src/downloadBlob.ts'

function responseOf(...chunks) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }))
}

test('preserves subarray offsets, chunk order, empty chunks and an uneven tail', async () => {
  const input = Uint8Array.from({ length: 2 ** 21 + 29 }, (_, i) => i % 251)
  const chunks = [new Uint8Array()]
  for (let i = 9; i < input.length; i += 65537) chunks.push(input.subarray(i, i + 65537))
  const response = responseOf(...chunks)
  const result = await downloadBlob(response, input.length - 9, () => {})
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), input.subarray(9))
  assert.equal(response.body.locked, false)
})

test('coalesces progress for fragmented transfers and reserves 100% for the caller', async () => {
  const progress = []
  const chunks = Array.from({ length: 1000 }, (_, i) => Uint8Array.of(i))
  const result = await downloadBlob(responseOf(...chunks), 1000, n => progress.push(n))
  assert.deepEqual(progress, Array.from({ length: 99 }, (_, i) => i + 1))
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), Uint8Array.from(chunks.flatMap(c => [...c])))
})

test('accepts empty files without emitting invalid progress', async () => {
  assert.equal((await downloadBlob(responseOf(), 0, assert.fail)).size, 0)
})

test('rejects HTTP errors, missing bodies, invalid sizes and truncated responses', async () => {
  await assert.rejects(downloadBlob(new Response(null, { status: 410 }), 0, assert.fail), /HTTP 410/)
  await assert.rejects(downloadBlob(new Response(null), 0, assert.fail), /No reader/)
  await assert.rejects(downloadBlob(responseOf(), -1, assert.fail), /Invalid/)
  await assert.rejects(downloadBlob(responseOf(Uint8Array.of(1)), 2, () => {}), /Incomplete/)
})

test('cancels an oversized response and releases the reader', async () => {
  let cancelled = false
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.of(1, 2)) },
    cancel() { cancelled = true },
  }))
  await assert.rejects(downloadBlob(response, 1, assert.fail), /exceeds/)
  assert.ok(cancelled)
  assert.equal(response.body.locked, false)
})

test('preserves stream errors even after a full batch', async () => {
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 ** 20)) },
    pull(controller) { controller.error(new Error('connection lost')) },
  }))
  await assert.rejects(downloadBlob(response, 2 ** 20, () => {}), /connection lost/)
  assert.equal(response.body.locked, false)
})
