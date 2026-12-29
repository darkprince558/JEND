import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeftRight,
  Download,
  Check,
  CircleHelp,
  Clipboard,
  Copy,
  Ellipsis,
  Link2,
  MessageCircle,
  Moon,
  Radar,
  Sun,
  TerminalSquare,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Landscape } from './Landscape'
import './desk.css'
import './motion.css'

const pages = [
  { name: 'Transfer', path: '/', Icon: ArrowLeftRight },
  { name: 'Chat', path: '/connect', Icon: MessageCircle },
  { name: 'Nearby', path: '/nearby', Icon: Radar },
]

export function Shell({
  children,
  embedded = false,
  direct = false,
}: {
  children: ReactNode
  embedded?: boolean
  direct?: boolean
}) {
  const [night, setNight] = useState(() => {
    try {
      return localStorage.getItem('jendNight') === 'yes'
    } catch {
      return false
    }
  })
  const menu = useRef<HTMLDetailsElement>(null)
  const path = location.pathname === '/receive' ? '/' : location.pathname
  useEffect(() => {
    const dismiss = (e: Event) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && menu.current?.open) {
        menu.current.open = false
        menu.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  return (
    <div className={'jend' + (night ? ' night' : '') + (embedded ? ' mini' : '')}>
      {!embedded && <Landscape night={night} />}
      {!embedded && !direct && (
        <>
          <header className="skybar">
            <a className="brand" href="/" aria-label="JEND home">
              JEND
              <svg aria-hidden="true" viewBox="0 0 22 22">
                <path
                  fill="currentColor"
                  d="M4 1h17v17h-4v-9h-2v3h-3v3H9v3H6v3H1v-5h3v-3h3v-3h3V7h3V5H4z"
                />
              </svg>
            </a>
            <nav aria-label="Main">
              {pages.map(({ name, path: to, Icon }) => (
                <a
                  key={name}
                  href={to}
                  title={to === '/nearby' ? 'Requires preview CLI on both computers' : undefined}
                  aria-current={path === to ? 'page' : undefined}
                >
                  <Icon />
                  {name}
                  {to === '/nearby' && (
                    <span className="cli-tag" title="Requires preview CLI on both computers">
                      <span>Preview </span>CLI
                    </span>
                  )}
                </a>
              ))}
            </nav>
            <div className="utilities">
              <a
                href="/install"
                className="get"
                aria-current={path === '/install' ? 'page' : undefined}
              >
                <Download />
                Get CLI
              </a>
              <a href="/qr-help" aria-label="Help" title="Help">
                <CircleHelp />
              </a>
              <details ref={menu}>
                <summary aria-label="More options">
                  <Ellipsis />
                </summary>
                <div>
                  {' '}
                  <button
                    aria-label={night ? 'Day theme' : 'Night theme'}
                    title={night ? 'Day theme' : 'Night theme'}
                    onClick={() => {
                      setNight(!night)
                      try {
                        localStorage.setItem('jendNight', night ? 'no' : 'yes')
                      } catch {
                        /* Private browsing */
                      }
                    }}
                  >
                    {night ? <Sun /> : <Moon />}
                    {night ? 'Day theme' : 'Night theme'}
                  </button>
                  <a href="/console">
                    <TerminalSquare />
                    Retro console
                  </a>
                </div>
              </details>
            </div>
          </header>
        </>
      )}
      <main className="stage">{children}</main>
    </div>
  )
}

export function CopyButton({
  value,
  label,
  link = false,
  onCopied,
}: {
  value: string
  label: string
  link?: boolean
  onCopied?: () => void
}) {
  const [status, set] = useState('')
  useEffect(() => {
    if (status !== 'Copied') return
    const t = setTimeout(() => set(''), 3500)
    return () => clearTimeout(t)
  }, [status])
  return (
    <div className="copy-action">
      <button
        type="button"
        className="secondary"
        aria-live="polite"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            set('Copied')
            onCopied?.()
          } catch {
            set('manual')
          }
        }}
      >
        {status === 'Copied' ? (
          <>
            <Check />
            Copied
          </>
        ) : (
          <>
            {link ? <Link2 /> : <Copy />}
            {label}
          </>
        )}
      </button>
      {status === 'manual' && (
        <input
          aria-label="Copy manually"
          readOnly
          autoFocus
          onFocus={(e) => e.target.select()}
          value={value}
        />
      )}
    </div>
  )
}

export function Pair({
  code,
  chat = false,
  children,
}: {
  code: string
  chat?: boolean
  children?: ReactNode
}) {
  const url =
    location.origin + (chat ? '/connect' : '/receive') + '#code=' + encodeURIComponent(code)
  return (
    <>
      <div className="pair">
        <QRCodeSVG
          value={url}
          size={155}
          marginSize={4}
          bgColor="#ffffff"
          fgColor="#22163b"
          title={chat ? 'Chat QR code' : 'Transfer QR code'}
        />
        <div>
          <strong className={code.length > 6 ? 'words' : ''}>{code}</strong>
          {children}
        </div>
      </div>
      <div className="actions">
        <CopyButton value={code} label="Copy code" />
        <CopyButton value={url} label="Copy link" link />
      </div>
    </>
  )
}

export function CodeField({
  label,
  value,
  onChange,
  invalid,
}: {
  label: string
  value: string
  onChange: (s: string) => void
  invalid?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [denied, setDenied] = useState(false)
  return (
    <div>
      <div className="codefield">
        <input
          ref={input}
          aria-label={label}
          aria-invalid={invalid}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
          placeholder="Code or link"
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            setDenied(false)
          }}
        />
        <button
          type="button"
          aria-label="Paste"
          title="Paste"
          onClick={async () => {
            try {
              onChange(await navigator.clipboard.readText())
              setDenied(false)
            } catch {
              setDenied(true)
            }
            input.current?.focus()
          }}
        >
          <Clipboard />
        </button>
      </div>
      {denied && <p role="status">Paste directly into the code field using your keyboard.</p>}
    </div>
  )
}
