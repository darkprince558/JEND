export type Point = { x: number; y: number }
export type Corners = [Point, Point, Point, Point]
export type Page = { jpeg: Blob; width: number; height: number }
export const frame = (): Corners => [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
]

export function validCrop(points: Corners) {
  return points.every((a, i) => {
    const b = points[(i + 1) % 4],
      c = points[(i + 2) % 4]
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 0.006
  })
}

// Keep just the outside of a connected contour. Rows are already ordered, so
// a monotone hull needs at most two points per row, even on a textured desk.
function outline(pixels: Int32Array, count: number, width: number, height: number) {
  const left = new Int16Array(height).fill(width)
  const right = new Int16Array(height).fill(-1)
  for (let i = 0; i < count; i++) {
    const x = pixels[i] % width,
      y = Math.floor(pixels[i] / width)
    left[y] = Math.min(left[y], x)
    right[y] = Math.max(right[y], x)
  }
  const cross = (a: Point, b: Point, c: Point) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  const hull: Point[] = []
  function add(x: number, y: number, start: number) {
    const p = { x: x + 0.5, y: y + 0.5 }
    while (hull.length > start + 1 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0)
      hull.pop()
    hull.push(p)
  }
  for (let y = 0; y < height; y++) if (right[y] >= 0) add(right[y], y, 0)
  const start = hull.length
  for (let y = height - 1; y >= 0; y--) if (right[y] >= 0) add(left[y], y, start)

  // Remove shallow bends first. Unlike diagonal extrema this still separates
  // four corners when the phone is held at 45 degrees to the page.
  while (hull.length > 4) {
    const n = hull.length
    let least = Infinity,
      index = 0
    for (let i = 0; i < n; i++) {
      const a = hull[(i + n - 1) % n],
        b = hull[(i + 1) % n]
      const distance = Math.abs(cross(a, hull[i], b)) / (Math.hypot(a.x - b.x, a.y - b.y) || 1)
      if (distance < least) {
        least = distance
        index = i
      }
    }
    hull.splice(index, 1)
  }
  return hull
}

// Require a continuous brightness step along *each* side. A circle, a bright
// spot, or three edges of a clipped page must not trigger the automatic shutter.
function pageArea(points: Point[], gray: Uint8Array, w: number, h: number) {
  if (points.length !== 4) return 0
  let area = 0
  for (let i = 0; i < 4; i++) {
    const a = points[i],
      b = points[(i + 1) % 4],
      c = points[(i + 2) % 4]
    if (a.x < 4 || a.y < 4 || a.x > w - 4 || a.y > h - 4) return 0
    const dx = b.x - a.x,
      dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    const sine = (dx * (c.y - b.y) - dy * (c.x - b.x)) / (length * Math.hypot(c.x - b.x, c.y - b.y))
    if (length < Math.min(w, h) * 0.2 || sine < 0.6) return 0
    area += a.x * b.y - a.y * b.x
    const nx = (-dy * 3) / length,
      ny = (dx * 3) / length
    let lighter = 0,
      darker = 0,
      paper = 0
    for (let j = 1; j <= 20; j++) {
      const x = a.x + (dx * j) / 21,
        y = a.y + (dy * j) / 21
      const inside = gray[Math.floor(y + ny) * w + Math.floor(x + nx)]
      const outside = gray[Math.floor(y - ny) * w + Math.floor(x - nx)]
      if (inside - outside > 12) lighter++
      if (outside - inside > 12) darker++
      paper += inside
    }
    if (Math.max(lighter, darker) < 15 || paper < 20 * 75) return 0
  }
  return area / 2
}

export function detectPage({ data, width, height }: ImageData): Corners {
  const scale = Math.min(1, 320 / Math.max(width, height))
  const w = Math.round(width * scale),
    h = Math.round(height * scale)
  if (Math.min(w, h) < 32) return frame()
  const gray = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = Math.floor(((y + 0.5) * height) / h) * width
    for (let x = 0; x < w; x++) {
      const k = (row + Math.floor(((x + 0.5) * width) / w)) * 4
      gray[y * w + x] = (data[k] * 3 + data[k + 1] * 6 + data[k + 2]) / 10
    }
  }

  // Opposing three-pixel strips smooth noise while measuring local contrast.
  // Start with strong edges to separate paper from wood grain, then retry
  // softer boundaries for light desks. No full-resolution working buffers.
  const strength = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let p = y * w + 1; p < (y + 1) * w - 1; p++) {
      const a = gray[p - w - 1],
        b = gray[p - w + 1],
        c = gray[p + w - 1],
        d = gray[p + w + 1]
      const dx = a + gray[p - 1] + c - b - gray[p + 1] - d
      const dy = a + gray[p - w] + b - c - gray[p + w] - d
      strength[p] = Math.max(Math.abs(dx), Math.abs(dy)) / 3
    }
  }
  const queue = new Int32Array(w * h)
  const seen = new Uint8Array(w * h)
  const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]
  for (const threshold of [38, 20, 10]) {
    seen.fill(0)
    let best = w * h * 0.15,
      page: Point[] | undefined
    for (let i = 0; i < strength.length; i++) {
      if (strength[i] < threshold || seen[i]) continue
      let count = 1
      queue[0] = i
      seen[i] = 1
      for (let read = 0; read < count; read++) {
        for (const offset of offsets) {
          const p = queue[read] + offset
          if (!seen[p] && strength[p] >= threshold) {
            seen[p] = 1
            queue[count++] = p
          }
        }
      }
      if (count < Math.min(w, h)) continue
      const points = outline(queue, count, w, h)
      const area = pageArea(points, gray, w, h)
      if (area > best) {
        page = points
        best = area
      }
    }
    if (page) {
      const first = page.reduce((a, b) => (a.x + a.y < b.x + b.y ? a : b))
      const start = page.indexOf(first)
      const corners = frame().map((_, i) => {
        const p = page[(i + start) % 4]
        return { x: p.x / w, y: p.y / h }
      }) as Corners
      if (validCrop(corners)) return corners
    }
  }
  return frame()
}

// Project a unit rectangle onto a photographed quadrilateral. A perspective
// transform keeps straight lines straight even when opposite edges diverge.
export function projection([a, b, c, d]: Corners) {
  const dx = b.x - c.x,
    dy = b.y - c.y,
    ex = d.x - c.x,
    ey = d.y - c.y
  const rx = a.x - b.x + c.x - d.x,
    ry = a.y - b.y + c.y - d.y
  const det = dx * ey - dy * ex
  const g = (rx * ey - ry * ex) / det,
    h = (dx * ry - dy * rx) / det
  return {
    a: b.x - a.x + g * b.x,
    b: d.x - a.x + h * d.x,
    c: a.x,
    d: b.y - a.y + g * b.y,
    e: d.y - a.y + h * d.y,
    f: a.y,
    g,
    h,
  }
}

export function straighten(source: ImageData, points: Corners, enhance: boolean) {
  const { width: w, height: h, data } = source
  const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h)
  const [tl, tr, br, bl] = points
  const width = Math.max(2, Math.round(Math.max(distance(tl, tr), distance(bl, br))))
  const height = Math.max(2, Math.round(Math.max(distance(tl, bl), distance(tr, br))))
  const result = new ImageData(width, height)
  const p = projection(points)
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width,
        k = p.g * u + p.h * v + 1
      const sx = Math.min(w - 1, Math.max(0, ((p.a * u + p.b * v + p.c) * w) / k - 0.5))
      const sy = Math.min(h - 1, Math.max(0, ((p.d * u + p.e * v + p.f) * h) / k - 0.5))
      const left = Math.floor(sx),
        top = Math.floor(sy)
      const fx = sx - left,
        fy = sy - top
      const right = left < w - 1 ? 4 : 0,
        below = top < h - 1 ? 4 * w : 0
      const target = (y * width + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        const i = 4 * (top * w + left) + channel
        const upper = data[i] * (1 - fx) + data[i + right] * fx
        const lower = data[i + below] * (1 - fx) + data[i + below + right] * fx
        const value = upper * (1 - fy) + lower * fy
        result.data[target + channel] = enhance ? (value - 27) * 1.28 : value
      }
      result.data[target + 3] = 255
    }
  }
  return result
}

// JPEG streams can be embedded as-is. Track byte offsets for the xref table
// without decoding earlier pages or retaining multiple full-size canvases.
export function scanPDF(pages: Page[]) {
  const chunks: BlobPart[] = [],
    offsets: number[] = [0]
  let length = 0
  function append(part: Blob | string) {
    chunks.push(part)
    length += typeof part === 'string' ? part.length : part.size
  }
  function object(body: string) {
    offsets.push(length)
    append(offsets.length - 1 + ' 0 obj\n' + body + '\nendobj\n')
  }
  append('%PDF-1.4\n')
  object('<< /Type /Catalog /Pages 2 0 R >>')
  const children = pages.map((_, i) => 3 + i * 3 + ' 0 R').join(' ')
  object('<< /Type /Pages /Kids [' + children + '] /Count ' + pages.length + ' >>')
  for (const { jpeg, width, height } of pages) {
    const id = offsets.length
    const scale = 792 / Math.max(width, height)
    const w = (width * scale).toFixed(2),
      h = (height * scale).toFixed(2)
    object(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
        w +
        ' ' +
        h +
        '] /Resources << /XObject << /Im ' +
        (id + 2) +
        ' 0 R >> >> /Contents ' +
        (id + 1) +
        ' 0 R >>',
    )
    const draw = 'q ' + w + ' 0 0 ' + h + ' 0 0 cm /Im Do Q\n'
    object('<< /Length ' + draw.length + ' >>\nstream\n' + draw + 'endstream')
    offsets.push(length)
    append(
      id +
        2 +
        ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' +
        width +
        ' /Height ' +
        height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
        jpeg.size +
        ' >>\nstream\n',
    )
    append(jpeg)
    append('\nendstream\nendobj\n')
  }
  const xref = length
  append('xref\n0 ' + offsets.length + '\n0000000000 65535 f\r\n')
  for (const offset of offsets.slice(1)) append(String(offset).padStart(10, '0') + ' 00000 n\r\n')
  append(
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n',
  )
  return new Blob(chunks, { type: 'application/pdf' })
}
