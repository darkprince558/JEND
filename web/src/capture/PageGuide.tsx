import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { detectPage, type Corners } from './document'

type Lock = { points: Corners; start: number; last: number }
type Props = {
  video: RefObject<HTMLVideoElement | null>
  aspect: number
  mirror: boolean
  auto: boolean
  capture: (points: Corners) => void
}

// Sample the actual video (not its CSS box). The SVG's default xMidYMid meet
// maps exactly to object-fit:contain, including letterboxing and rotation.
export function PageGuide({ video, aspect, mirror, auto, capture }: Props) {
  const [points, setPoints] = useState<Corners>()
  const [steady, setSteady] = useState(false)
  const shoot = useEffectEvent(capture)
  useEffect(() => {
    const player = video.current!
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })
    if (!ctx) return
    let lock: Lock | undefined
    let lastTime = -1
    function reset() {
      lock = undefined
      setPoints(undefined)
      setSteady(false)
    }
    function sample() {
      if (
        document.hidden ||
        player.paused ||
        player.readyState < 2 ||
        !player.videoWidth ||
        player.closest('[hidden], [inert]')
      )
        return reset()
      if (player.currentTime === lastTime) return
      lastTime = player.currentTime
      const scale = Math.min(1, 320 / Math.max(player.videoWidth, player.videoHeight))
      const w = Math.round(player.videoWidth * scale)
      const h = Math.round(player.videoHeight * scale)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        reset()
      }
      let next: Corners
      try {
        ctx!.drawImage(player, 0, 0, w, h)
        next = detectPage(ctx!.getImageData(0, 0, w, h))
      } catch {
        // A camera which cannot be sampled can still use the shutter or gallery.
        clearInterval(timer)
        return reset()
      }
      if (next.some(({ x, y }) => Math.min(x, y, 1 - x, 1 - y) < 0.005)) return reset()
      const now = performance.now()
      // Compare against the original position to reject slow pans, not just
      // shake between successive frames. Pauses reset the exposure window.
      const anchor = lock?.points
      if (
        !lock ||
        !anchor ||
        now - lock.last > 420 ||
        next.some((p, i) => Math.hypot(p.x - anchor[i].x, p.y - anchor[i].y) > 0.023)
      ) {
        lock = { points: next, start: now, last: now }
        setPoints(next)
        setSteady(false)
        return
      }
      lock.last = now
      setSteady(now - lock.start >= 250)
      if (auto && now - lock.start >= 1050) {
        lock = undefined
        shoot(next)
      }
    }
    const timer = setInterval(sample, 140)
    document.addEventListener('visibilitychange', reset)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reset)
      canvas.width = 0
    }
  }, [video, auto, aspect, mirror])
  return (
    <>
      <svg className="camera-corners" aria-hidden="true" viewBox={`0 0 ${aspect * 100} 100`}>
        {points ? (
          <polygon
            className={steady ? 'steady' : ''}
            vectorEffect="non-scaling-stroke"
            points={points
              .map(({ x, y }) => [(mirror ? 1 - x : x) * aspect * 100, y * 100].join(','))
              .join(' ')}
          />
        ) : (
          [0, 1].flatMap((x) =>
            [0, 1].map((y) => (
              <path
                key={x + '-' + y}
                d="M0 6V0H6"
                vectorEffect="non-scaling-stroke"
                transform={`translate(${(x ? 0.94 : 0.06) * aspect * 100} ${y ? 94 : 6}) scale(${x ? -1 : 1} ${y ? -1 : 1})`}
              />
            )),
          )
        )}
      </svg>
      <span className="scan-hint" aria-live="polite">
        {!points ? 'Fit the page in view' : auto ? 'Hold still' : 'Page detected'}
      </span>
    </>
  )
}
