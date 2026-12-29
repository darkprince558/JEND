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

// Sample the preview on a small grid. Prefer a contiguous sheet that stands
// out against the margin. Uncertain boundaries default to the entire photo.
export function detectPage({ data, width, height }: ImageData): Corners {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 320))
  const w = Math.ceil(width / step),
    h = Math.ceil(height / step)
  const gray = new Uint8Array(w * h)
  const border: number[] = []
  let light = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = 4 * step * (y * width + x)
      const value = (gray[y * w + x] = (data[k] * 3 + data[k + 1] * 6 + data[k + 2]) / 10)
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) border.push(value)
      light = Math.max(light, value)
    }
  border.sort((a, b) => a - b)
  const dark = border[Math.floor(border.length * 0.5)]
  if (light - dark < 35) return frame()
  const threshold = Math.max(76, dark + (light - dark) * 0.5)
  const queue = new Int32Array(w * h)
  const next = (n: number) => {
    if (gray[n] > threshold) {
      gray[n] = 0
      queue[count++] = n
    }
  }
  let count = 0,
    best = w * h * 0.15,
    area = frame()
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] <= threshold) continue
    count = 0
    next(i)
    const scores = [-Infinity, -Infinity, -Infinity, -Infinity]
    const edges = frame()
    for (let read = 0; read < count; read++) {
      const p = queue[read],
        x = p % w,
        y = Math.floor(p / w)
      if (x > 0) next(p - 1)
      if (x < w - 1) next(p + 1)
      if (y > 0) next(p - w)
      if (y < h - 1) next(p + w)
      const u = x / w,
        v = y / h
      const directions = [-u - v, u - v, u + v, -u + v]
      for (let j = 0; j < 4; j++)
        if (directions[j] > scores[j]) {
          edges[j] = { x: u, y: v }
          scores[j] = directions[j]
        }
    }
    if (count > best && validCrop(edges)) {
      area = edges
      best = count
    }
  }
  return area.map(({ x, y }, i) => ({
    x: i === 0 || i === 3 ? Math.max(0, x - 0.008) : Math.min(1, x + 0.012),
    y: i < 2 ? Math.max(0, y - 0.008) : Math.min(1, y + 0.012),
  })) as Corners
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
  append('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n')
  return new Blob(chunks, { type: 'application/pdf' })
}
