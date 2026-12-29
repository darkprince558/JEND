import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectPage, frame, validCrop, projection, scanPDF } from '../src/capture/document.ts'

test('page detection finds the bright sheet and leaves low contrast images intact', () => {
  const page = { width: 240, height: 180, data: new Uint8ClampedArray(240 * 180 * 4).fill(52) }
  assert.deepEqual(detectPage(page), frame())
  for (let y = 30; y < 155; y++) page.data.fill(232, (y * 240 + 40) * 4, (y * 240 + 205) * 4)
  page.data.fill(255, 1000, 1100)
  const corners = detectPage(page)
  assert.ok(validCrop(corners))
  for (const [i, [x, y]] of [
    [40, 30],
    [205, 30],
    [205, 155],
    [40, 155],
  ].entries()) {
    assert.ok(Math.abs(corners[i].x * 240 - x) < 4)
    assert.ok(Math.abs(corners[i].y * 180 - y) < 4)
  }
})

test('perspective transform maps all four corners, including a rotated page, without accepting folds', () => {
  const corners = [
    { x: 0.17, y: 0.1 },
    { x: 0.92, y: 0.05 },
    { x: 0.88, y: 0.91 },
    { x: 0.1, y: 0.78 },
  ]
  assert.equal(validCrop([corners[0], corners[1], corners[3], corners[2]]), false)
  for (let j = 0; j < 4; j++) {
    const p = projection(corners)
    assert.ok(validCrop(corners))
    for (const [i, { x, y }] of frame().entries()) {
      const denominator = p.g * x + p.h * y + 1
      assert.ok(Math.abs((p.a * x + p.b * y + p.c) / denominator - corners[i].x) < 1e-6)
      assert.ok(Math.abs((p.d * x + p.e * y + p.f) / denominator - corners[i].y) < 1e-6)
    }
    corners.push(corners.shift())
  }
})

test('PDF preserves binary JPEG data and its xref addresses every object', async () => {
  const jpeg = new Blob([Uint8Array.from([255, 216, 0, 15, 255, 217])])
  const pdf = scanPDF([
    { jpeg, width: 600, height: 800 },
    { jpeg, width: 800, height: 600 },
  ])
  assert.equal(pdf.type, 'application/pdf')
  const bytes = Buffer.from(await pdf.arrayBuffer())
  const raw = bytes.toString('latin1')
  assert.match(raw, /\/Kids \[3 0 R 6 0 R\] \/Count 2/)
  assert.equal(raw.split(Buffer.from(await jpeg.arrayBuffer()).toString('latin1')).length, 3)
  assert.equal(raw.indexOf('xref'), Number(raw.match(/startxref\n(\d+)/)[1]))
  const entries = [...raw.matchAll(/(\d{10}) 00000 n\r\n/g)]
  assert.equal(entries.length, 8)
  for (const [i, match] of entries.entries()) {
    assert.ok(raw.startsWith(i + 1 + ' 0 obj\n', Number(match[1])))
  }
})
