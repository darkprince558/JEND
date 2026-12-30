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

function photo(luma, width = 320, height = 240) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = 4 * (y * width + x)
      data[k] = data[k + 1] = data[k + 2] = luma((x * 320) / width, (y * 240) / height)
    }
  return { width, height, data }
}
const sheet = [
  [88, 28],
  [246, 46],
  [275, 202],
  [42, 214],
]
function onPaper(x, y) {
  return sheet.every(([u, v], i) => {
    const [a, b] = sheet[(i + 1) % 4]
    return (x - u) * (b - v) <= (y - v) * (a - u)
  })
}

function checkSheet(image) {
  const corners = detectPage(image)
  for (const [i, [x, y]] of sheet.entries()) {
    assert.ok(Math.abs(corners[i].x * 320 - x) < 4)
    assert.ok(Math.abs(corners[i].y * 240 - y) < 4)
  }
}

test('follows a skewed page through uneven lighting and ignores print and small highlights', () => {
  for (const scale of [1, 4]) {
    const image = photo(
      (x, y) => {
        if (!onPaper(x, y)) return x < 25 && y < 26 ? 255 : 74 + 6 * Math.sin(x / 5)
        if (x > 90 && x < 240 && y > 65 && y < 180 && y % 12 < 3) return 28
        return 235 - x * 0.38
      },
      320 * scale,
      240 * scale,
    )
    checkSheet(image)
  }
})

test('separates paper from a light desk with a small local brightness difference', () => {
  const image = photo((x, y) => (onPaper(x, y) ? 238 : 216) + 2 * Math.sin(x * y))
  checkSheet(image)
})

test('ambiguous live frames leave the shutter idle and keep the entire image', () => {
  let seed = 4321
  for (const luma of [
    () => 242,
    () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24,
    (x, y) => (Math.hypot(x - 160, y - 120) < 94 ? 242 : 50),
    (x, y) => (x < 290 && y > 25 && y < 216 ? 242 : 50),
    (x, y) => (x > 131 && x < 196 && y > 90 && y < 162 ? 242 : 50),
    (x, y) => (onPaper(x, y) ? 204 : 201),
  ])
    assert.deepEqual(detectPage(photo(luma)), frame())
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
