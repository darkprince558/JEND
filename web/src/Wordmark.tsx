import lightBadge from './assets/FullLogoLight.png'
import darkBadge from './assets/FullLogoDark.png'
import './wordmark.css'

// The original PNGs include extra transparent space below the badge.
// Frame the artwork in CSS without altering either source file.
export function Wordmark({ dark = false }: { dark?: boolean }) {
  return (
    <span className="jend-wordmark">
      <img src={dark ? darkBadge : lightBadge} alt="JEND" draggable={false} decoding="async" />
    </span>
  )
}
