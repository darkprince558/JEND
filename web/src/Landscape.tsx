import { useEffect, useRef } from 'react'

// Draw once per size, at a deliberately small resolution. Anchor both shores
// to the edges so that even narrow screens get a complete scene.
function paint(canvas: HTMLCanvasElement, night: boolean) {
  const scale = Math.max(
    2,
    Math.round(canvas.clientWidth / 540),
    Math.round(canvas.clientHeight / 380),
  )
  const w = (canvas.width = Math.ceil(canvas.clientWidth / scale))
  const h = (canvas.height = Math.ceil(canvas.clientHeight / scale))
  const ctx = canvas.getContext('2d')!
  const pick = (d: string, n: string) => (night ? n : d)
  let seed = 47
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const rect = (x: number, y: number, width: number, height: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(width), Math.round(height))
  }
  const water = Math.round(h * 0.79)
  const sunX = Math.round(w * 0.834),
    sunY = Math.round(h * 0.536),
    radius = Math.round(Math.min(w * 0.055, h * 0.067))
  const sky = ctx.createLinearGradient(0, 0, 0, water)
  const colors = night
    ? ['#151437', '#382f74', '#784b98', '#c17aab', '#eb9fa9']
    : ['#aba9ff', '#d3c6ff', '#ffccdc', '#ffdbad', '#ffac92']
  colors.forEach((c, i) => sky.addColorStop([0, 0.38, 0.64, 0.82, 1][i], c))
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, w, water)
  const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, radius * 4)
  glow.addColorStop(0, pick('#fff2a9', '#d2cbff99'))
  glow.addColorStop(1, '#fffac100')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, w, water)
  for (let i = 0; i < w * (night ? 0.42 : 0.105); i++) {
    const x = rand() * w,
      y = rand() * h * 0.48
    rect(x, y, 1, 1, '#fff9e9af')
    if (i % 8 === 0) {
      rect(x - 1, y, 3, 1, '#fffdea')
      rect(x, y - 1, 1, 3, '#fffdea')
    }
  }
  for (let i = -radius; i <= radius; i++) {
    const dx = Math.round(Math.sqrt(radius * radius - i * i))
    rect(sunX - dx, sunY + i, dx * 2 + 1, 1, pick('#fffde1', '#fff5d0'))
  }
  function cloud(x: number, y: number, length: number) {
    const shade = pick('#ffdfec', '#875f9f'),
      light = pick('#fff4ec', '#c08db5')
    for (let i = 0; i < length; i += 2) {
      const rise = Math.sin((i / length) * Math.PI)
      const puff = (mid: number, r: number) =>
        Math.sqrt(Math.max(0, r * r - (i / length - mid) ** 2))
      const height = Math.round(
        length *
          (rise * 0.036 +
            0.53 * Math.max(puff(0.23, 0.16), puff(0.46, 0.22), puff(0.68, 0.15), puff(0.8, 0.11))),
      )
      rect(x + i, y - height, 2, height + 1, shade)
      rect(x + i, y - height, 2, Math.min(height + 1, Math.ceil(length * 0.05 * rise)), light)
    }
    rect(x - length * 0.12, y, length * 1.25, 1, light)
    rect(x + length * 0.48, y + 3, length * 0.37, 1, shade)
  }
  cloud(-9, 0.35 * h, w * 0.18)
  cloud(w * 0.152, 0.39 * h, w * 0.079)
  cloud(w * 0.883, 0.32 * h, w * 0.15)
  cloud(w * 0.699, 0.417 * h, w * 0.096)
  cloud(-w * 0.09, 0.52 * h, w * 0.204)
  for (let i = 0; i < 37; i++)
    rect(
      rand() * w,
      h * (0.48 + rand() * 0.15),
      rand() * w * 0.09,
      1,
      pick('#fff4e09c', '#ffbcb967'),
    )
  for (const [x, y] of [
    [0.12, 0.462],
    [0.152, 0.49],
    [0.18, 0.44],
    [0.744, 0.525],
    [0.77, 0.5],
  ]) {
    const c = pick('#775787', '#352755')
    rect(x * w - 3, y * h - 1, 2, 1, c)
    rect(x * w - 1, y * h, 3, 1, c)
    rect(x * w + 2, y * h - 1, 2, 1, c)
  }
  const lake = ctx.createLinearGradient(0, water, 0, h)
  lake.addColorStop(0, pick('#ffb298', '#ac6ba3'))
  lake.addColorStop(0.3, pick('#d389be', '#654f97'))
  lake.addColorStop(1, pick('#6e5eb0', '#2b2a63'))
  ctx.fillStyle = lake
  ctx.fillRect(0, water, w, h - water)
  for (let i = 0; i < w * 1.4; i++) {
    const y = rand(),
      x = rand() * w
    const shine = Math.abs(x - sunX) < radius * (1 + y * 2) * rand()
    rect(
      x,
      water + y * (h - water),
      1 + rand() * 10,
      1,
      shine ? pick('#fff3bd', '#ffe8b9') : i % 2 ? '#fff5ee32' : '#3f307422',
    )
  }
  function pine(x: number, y: number, size: number, c: string, accent?: string) {
    const tall = Math.round(size)
    rect(x, y - tall, 1, tall, c)
    for (let j = 2; j < tall * 0.92; j++) {
      const spread = (j * 0.19 + 1) * (0.48 + ((j % Math.ceil(tall / 7)) / tall) * 4.7)
      const a = Math.floor(spread * (rand() * 0.26 + 0.86)),
        b = Math.floor(spread * (rand() * 0.26 + 0.86))
      rect(x - a, y - tall + j, a + b + 1, 1, c)
      if (accent && rand() < 0.4) rect(x + b - 1, y - tall + j, 2, 1, accent)
    }
  }
  const ridges = night
    ? ['#98629a', '#70528f', '#4d427f', '#353165', '#211f4c', '#151435']
    : ['#e997ad', '#c48bc1', '#9581c4', '#6f63ae', '#493d86', '#2a2259']
  for (let i = 0; i < 4; i++) {
    let noise = 0
    for (let x = 0; x < w; x++) {
      noise = noise * 0.9 + rand() * 1.7 - 0.85
      const u = x / w
      const edge = Math.abs(u - 0.5) * 2
      const arc =
        Math.sin(20 * u + i * 4) * 0.032 +
        Math.cos(48 * u + i * 3) * 0.012 +
        Math.sin(109 * u + i) * 0.005
      const y = Math.round(water + h * (-0.116 + 0.047 * i - 0.145 * edge ** 3 + arc) + noise)
      rect(x, y, 1, Math.max(0, water - y), ridges[i])
      if (i >= 2 && y < water && rand() < 0.64) pine(x, y + 1, rand() * h * 0.036 + 2, ridges[i])
    }
  }
  // Forested headlands, with a broken reflection below the waterline.
  for (const side of [1, -1]) {
    const span = w * (side === 1 ? 0.36 : 0.22)
    for (let i = 0; i < span; i++) {
      const x = side === 1 ? i : w - 1 - i,
        f = 1 - i / span
      const y = water + Math.round((h - water) * (0.04 + f * 0.42))
      const top = water - h * (f ** 2 * 0.11 + rand() * 0.012)
      rect(x, top, 1, y - top, ridges[4])
      if (rand() < 0.6) pine(x, top + 3, 3 + (rand() * h * 0.12 + 4) * f, ridges[4])
      rect(x, y, 1, Math.floor(rand() * 3), ridges[4] + '90')
      if (rand() < 0.13) rect(x, y + rand() * h * 0.031, 6, 1, ridges[4] + 'a1')
    }
  }
  // Little lakeside cabin.
  const x = Math.round(w * (w < h ? 0.184 : 0.155)),
    y = water + Math.floor(h * 0.022)
  const dark = ridges[5]
  rect(x - 16, y - 13, 33, 14, dark)
  rect(x + 7, y - 13, 9, 13, '#87506d')
  rect(x - 11, y - 23, 3, 10, dark)
  for (let i = 0; i < 12; i++) {
    rect(x - 19 + i, y - 12 - i, 39 - 2 * i, 1, dark)
    rect(x - 18 + i, y - 13 - i, 17, 1, pick('#ab587b', '#5e3d72'))
    rect(x - 3 + i, y - 13 - i, 3, 1, pick('#ffad86', '#e17d92'))
  }
  for (const left of [-13, -6, 9, 12]) {
    rect(x + left, y - 9, left > 0 ? 2 : 4, 6, '#ffad60')
    rect(x + left, y - 9, 2, 4, '#fff4ae')
  }
  rect(x, y - 16, 3, 3, '#ffce77')
  for (let i = 0; i < 8; i++)
    rect(x - 10 - i + Math.sin(i * 1.2) * 3, y - 25 - i * 2, 3 + i * 0.5, 2, '#ffe6ec80')
  for (const side of [1, -1]) {
    for (let i = 0; i < w * 0.5; i++) {
      const f = 1 - i / (w * 0.5),
        xx = side === 1 ? i : w - 1 - i
      const yy = h - h * (0.022 + f ** 3 * (side === 1 ? 0.131 : 0.19) + rand() * 0.017)
      rect(xx, yy, 1, h - yy, dark)
      if (rand() < 0.29) rect(xx, yy - 1, 1, 2, pick('#ed98aa', '#c975af'))
    }
    for (const [offset, height] of [
      [0.116, 0.115],
      [0.092, 0.23],
      [0.056, 0.34],
      [0.025, 0.45],
      [0, 0.294],
    ]) {
      pine(
        side === 1 ? w * offset : w - w * offset - 1,
        h * (0.916 + offset * 0.78),
        height * h * (side === 1 ? 0.91 : 1.04),
        dark,
        ridges[4],
      )
    }
  }
}

export function Landscape({ night }: { night: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const observer = new ResizeObserver(() => paint(canvas, night))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [night])
  return <canvas aria-hidden="true" className="landscape" ref={ref} />
}
