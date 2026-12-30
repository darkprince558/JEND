import { ArrowRight, ArrowDownLeft, ArrowUpRight, MessageSquare, QrCode, Terminal } from 'lucide-react'
import { labels, type Tab } from '../retro/tabs'

const actions = [
  ['SEND', ArrowUpRight, 'Select files or type a note. Share the code and keep JEND open.'],
  ['RECV', ArrowDownLeft, 'Paste the code or link, then select Join transfer.'],
  ['QR', QrCode, 'Scan once to send photos, scans or notes here.'],
  ['CONNECT', MessageSquare, 'Start a chat and share its invite, or join with a chat code.'],
  ['INSTALL', Terminal, 'Install the CLI on both computers for Nearby or resumable transfers.'],
] as const

export function TutorialScreen({ onNavigate }: { onNavigate: (tab: Tab) => void }) {
  return (
    <section className="h-full overflow-y-auto text-jend-fg font-pixel px-3 sm:px-5 py-2">
      {actions.map(([tab, Icon, hint]) => (
        <button
          key={tab}
          type="button"
          onClick={() => onNavigate(tab)}
          className="grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 border-b border-jend-fg/30 text-left px-2 py-2 hover:bg-jend-fg/10 focus-visible:outline-2 focus-visible:-outline-offset-2"
        >
          <Icon size={20} aria-hidden />
          <span>
            <span className="block text-xl leading-tight text-glow">{labels[tab]}</span>
            <span className="block text-base leading-tight opacity-90">{hint}</span>
          </span>
          <ArrowRight size={18} aria-hidden />
        </button>
      ))}
      <p className="mt-3 px-2 text-base">
        Transfer codes work once and expire after four minutes. Share them privately.
      </p>
    </section>
  )
}
