import {
  ArrowUpRight,
  BookOpen,
  Download,
  Gamepad2,
  MessagesSquare,
  Orbit,
  Radar,
  Smartphone,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react'
import { CopyButton } from './Shell'
import { jendLink } from './lib/jendLink'
import './jend-link.css'

type Preview = NonNullable<ReturnType<typeof jendLink>>

const icons: Record<string, LucideIcon> = {
  '/receive': Download,
  '/connect': MessagesSquare,
  '/tunnel': Orbit,
  '/phone': Smartphone,
  '/nearby': Radar,
  '/install': SquareTerminal,
  '/console': Gamepad2,
  '/qr-help': BookOpen,
}

// Only local artwork and known route labels. Opening a link must not tear
// down the current connection or pass its URL to the new tab.
export function JendLink({ link }: { link: Preview }) {
  const Icon = icons[link.path]
  return (
    <a className="jend-link" href={link.href} target="_blank" rel="noopener noreferrer" dir="ltr">
      <span className="jend-link-mark" data-route={link.path}>
        {Icon ? (
          <Icon aria-hidden="true" />
        ) : (
          <img src="./logo-arrow.png" alt="" width="27" height="18" />
        )}
      </span>
      <span className="jend-link-label">
        <strong>{link.title}</strong>
        <small>jend.app</small>
      </span>
      <ArrowUpRight aria-hidden="true" />
    </a>
  )
}

export function RoomMessage({ text = '' }: { text?: string }) {
  const link = jendLink(text)
  return link ? (
    <div className="jend-link-row">
      <JendLink link={link} />
      <CopyButton value={link.href} label="Copy link" compact />
    </div>
  ) : (
    <div className="tn-bubble" dir="auto">
      {text}
    </div>
  )
}
