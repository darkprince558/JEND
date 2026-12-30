import { NetworkCheck } from './NetworkCheck'
import { Wordmark } from './Wordmark'
import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from 'react'
import {
  Activity,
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
  Orbit,
  Sun,
  TerminalSquare,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Landscape } from './Landscape'
import './desk.css'
import './motion.css'

const pages = [
  { name: 'Transfer', path: '/', Icon: ArrowLeftRight },
  { name: 'Tunnel', path: '/tunnel', Icon: Orbit },
  { name: 'Chat', path: '/connect', Icon: MessageCircle },
  { name: 'Nearby', path: '/nearby', Icon: Radar },
]

const InsideFrame = createContext(false)

type ShellProps = {
  children: ReactNode
  embedded?: boolean
  direct?: boolean
}

export function Shell(props: ShellProps) {
  if (useContext(InsideFrame)) return props.children
  return <Frame {...props} />
}

export function Frame({
  children,
  embedded = false,
  direct = false,
  onNavigate,
}: ShellProps & { onNavigate?: MouseEventHandler<HTMLDivElement> }) {
  const [night, setNight] = useState(() => {
    try {
      return localStorage.getItem('jendNight') === 'yes'
    } catch {
      return false
    }
  })
  const [checking, setChecking] = useState(false)
  const navigation = useRef<HTMLElement>(null)
  const menu = useRef<HTMLDetailsElement>(null)
  const path = location.pathname === '/receive' ? '/' : location.pathname
  useLayoutEffect(() => {
    const nav = navigation.current
    const selected = nav?.querySelector<HTMLElement>('[aria-current]')
    if (!nav || !selected || !window.ResizeObserver) return
    const position = () => {
      nav.style.setProperty('--pill-x', selected.offsetLeft + 'px')
      nav.style.setProperty('--pill-width', selected.offsetWidth + 'px')
    }
    position()
    const observer = new ResizeObserver(position)
    for (const item of nav.children) observer.observe(item)
    return () => observer.disconnect()
  }, [path])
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
    <div
      onClick={onNavigate}
      className={'jend' + (night ? ' night' : '') + (embedded ? ' mini' : '')}
    >
      {!embedded && <Landscape night={night} />}
      {!embedded && !direct && (
        <>
          <header className="skybar">
            <a className="brand" href="/" aria-label="JEND home">
              <Wordmark dark={night} />
            </a>
            <nav ref={navigation} aria-label="Main">
              {pages.map(({ name, path: to, Icon }) => (
                <a
                  key={name}
                  href={to}
                  title={to === '/nearby' ? 'Requires the CLI on both computers' : undefined}
                  aria-current={path === to ? 'page' : undefined}
                >
                  <Icon />
                  {name}
                  {to === '/nearby' && <span className="cli-tag">CLI</span>}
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
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => {
                      if (menu.current) menu.current.open = false
                      menu.current?.querySelector('summary')?.focus()
                      setChecking(true)
                    }}
                  >
                    <Activity />
                    Check connection
                  </button>
                  <a href="/console">
                    <TerminalSquare />
                    Retro console
                  </a>
                </div>
              </details>
            </div>
          </header>
          {checking && <NetworkCheck onClose={() => setChecking(false)} />}
        </>
      )}
      {onNavigate ? (
        <InsideFrame.Provider value>{children}</InsideFrame.Provider>
      ) : (
        <main className="stage">
          {!embedded && direct && (
            <div className="direct-brand">
              <Wordmark dark={night} />
            </div>
          )}
          {children}
        </main>
      )}
    </div>
  )
}

export function CopyButton({
  value,
  label,
  link = false,
  compact = false,
  onCopied,
}: {
  value: string
  label: string
  link?: boolean
  compact?: boolean
  onCopied?: () => void
}) {
  const [status, set] = useState('')
  const text = status === 'Copied' ? 'Copied' : label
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
        aria-label={compact ? text : undefined}
        title={compact ? text : undefined}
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
        {status === 'Copied' ? <Check /> : link ? <Link2 /> : <Copy />}
        {!compact && text}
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
          <strong className={code.length===24 ? 'secure-code' : code.length===8 ? 'standard-code' : code.length>6 ? 'words':''}>{code}</strong>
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
