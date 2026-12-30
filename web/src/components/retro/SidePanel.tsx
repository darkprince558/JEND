import { CircleHelp, Github, House, Moon, Sun } from 'lucide-react'

export function SidePanel({
  dark,
  toggle,
  guide,
}: {
  dark: boolean
  toggle: () => void
  guide: () => void
}) {
  const label = dark ? 'Light mode' : 'Dark mode'
  return (
    <nav className="deck-side" aria-label="Console options">
      <a href="/" aria-label="Back to transfers" title="Back to transfers">
        <House />
      </a>
      <button aria-label={label} title={label} onClick={toggle}>
        {dark ? <Sun /> : <Moon />}
      </button>
      <button aria-label="Console guide" title="Console guide" onClick={guide}>
        <CircleHelp />
      </button>
      <a
        href="https://github.com/darkprince558/JEND"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="JEND on GitHub"
        title="JEND on GitHub"
      >
        <Github />
      </a>
    </nav>
  )
}
