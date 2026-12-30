import { useEffect, useEffectEvent, useState } from 'react'
import { fileSize } from './lib/diskTransfer'
import './transfer-meter.css'

type Props = {
  percent: number
  total?: number
  completed?: number
  label: string
  route?: string
}

type Sample = { at: number; bytes: number }
type Trend = { elapsed: number; rate: number; rates: number[] }

function duration(seconds: number) {
  if (seconds < 60) return Math.floor(seconds) + 's'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ' + Math.floor(seconds % 60) + 's'
  return Math.floor(seconds / 3600) + 'h ' + Math.floor((seconds / 60) % 60) + 'm'
}

function Sparkline({ rates }: { rates: number[] }) {
  const peak = Math.max(...rates)
  if (!peak || rates.length < 3) return null
  const points = rates
    .map((rate, i) => (i / (rates.length - 1)) * 200 + ',' + (28 - (rate / peak) * 26))
    .join(' ')
  return (
    <svg className="meter-trend" aria-hidden="true" viewBox="0 0 200 30" preserveAspectRatio="none">
      <polygon points={'0,30 ' + points + ' 200,30'} fill="currentColor" opacity=".1" />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

export function TransferMeter({ percent, total, completed, label, route }: Props) {
  const value = Math.min(100, Math.max(0, percent))
  const size = total && total > 0 ? total : 0
  const bytes = Math.min(size, Math.max(0, completed ?? Math.floor((value / 100) * size)))
  const [trend, setTrend] = useState<Trend>()
  const sample = useEffectEvent(() => ({ at: performance.now(), bytes }))

  useEffect(() => {
    // Sample at a fixed cadence, independent of how often a frame arrives.
    // A time window smooths chunky writes. Don't bridge a sleeping tab.
    let first = sample()
    let samples: Sample[] = [first]
    let rates: number[] = []
    const timer = setInterval(() => {
      const now = sample()
      const last = samples[samples.length - 1]
      if (now.bytes < last.bytes || now.at - last.at > 3500) {
        first = now
        samples = [now]
        rates = []
        setTrend(undefined)
        return
      }
      while (samples.length > 1 && now.at - samples[1].at >= 3000) samples.shift()
      const delta = now.at - samples[0].at
      if (delta <= 0) return
      const rate = (1000 * (now.bytes - samples[0].bytes)) / delta
      samples.push(now)
      rates = [...rates.slice(-31), rate]
      const elapsed = (now.at - first.at) / 1000
      if (elapsed >= 1.45) setTrend({ elapsed, rate, rates })
    }, 500)
    return () => clearInterval(timer)
  }, [size])

  const remaining = trend?.rate ? (size - bytes) / trend.rate : 0
  return (
    <div className="transfer-meter">
      <progress value={value} max={100} aria-label={label} />
      {trend && (
        <div className="meter-stats">
          {size > 0 && (
            <>
              <div className="meter-line">
                <span>
                  {completed === undefined && value > 0 ? '≈' : ''}
                  {fileSize(bytes)} / {fileSize(size)}
                </span>
                {trend.rate > 0 && value < 99 && (
                  <strong>≈{fileSize(Math.round(trend.rate))}/s</strong>
                )}
              </div>
              <Sparkline rates={trend.rates} />
            </>
          )}
          <div className="meter-line">
            <span>{duration(trend.elapsed)} elapsed</span>
            {route && <span>{route}</span>}
            {trend.elapsed >= 3 && value < 99 && remaining >= 2 && (
              <span>~{duration(Math.ceil(remaining))} left</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
