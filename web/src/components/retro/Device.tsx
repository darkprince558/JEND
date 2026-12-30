import { useCallback, useEffect, useState } from 'react'
import {
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Terminal,
  MessageSquare,
  QrCode,
  BookOpen,
  Download,
} from 'lucide-react'
import { phoneReload } from '../../capture/usePhoneLink'
import { readRoom } from '../../roomReload'
import { ScreenTabBar } from './ScreenTabBar'
import { labels, tabs, type Tab } from './tabs'
import { RetroRays } from './RetroRays'
import { SidePanel } from './SidePanel'
import TerminalScreen from '../screens/TerminalScreen'
import { Wordmark } from '../../Wordmark'
import './console.css'
import { SendScreen } from '../screens/SendScreen'
import { ReceiveScreen } from '../screens/ReceiveScreen'
import { QRScreen } from '../screens/QRScreen'
import { ConnectScreen } from '../screens/ConnectScreen'
import { InstallScreen } from '../screens/InstallScreen'
import { TutorialScreen } from '../screens/TutorialScreen'
import { InternalsScreen } from '../screens/InternalsScreen'

const controls = [
  ['QR', QrCode],
  ['CONNECT', MessageSquare],
  ['INSTALL', Download],
  ['GUIDE', BookOpen],
] as const

function Hardware({ current, navigate }: { current: Tab; navigate: (tab: Tab) => void }) {
  const move = (step: number) =>
    navigate(tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length])
  return (
    <div className="deck-hardware">
      <div aria-hidden="true" className="led-strip deck-leds">
        {Array.from({ length: 12 }, (_, i) => (
          <span key={i} className="led-pixel" style={{ animationDelay: (i - 12) * 0.25 + 's' }} />
        ))}
      </div>
      <div className="recessed-hole deck-pad">
        {(
          [
            ['Up', ChevronUp, -4],
            ['Left', ChevronLeft, -1],
            ['Terminal', Terminal, 0],
            ['Right', ChevronRight, 1],
            ['Down', ChevronDown, 4],
          ] as const
        ).map(([name, Icon, step]) => {
          const title = step
            ? name + ' · ' + labels[tabs[(tabs.indexOf(current) + step + 8) % 8]]
            : 'Return to terminal'
          return (
            <button
              key={name}
              className="btn-3d etched-text"
              aria-label={title}
              title={title}
              onClick={() => (step ? move(step) : navigate('TERMINAL'))}
            >
              <Icon size={20} strokeWidth={2.8} />
            </button>
          )
        })}
      </div>
      <div className="recessed-hole deck-quick">
        {controls.map(([tab, Icon]) => (
          <button
            key={tab}
            className="btn-3d etched-text"
            aria-label={'Open ' + labels[tab]}
            title={labels[tab]}
            onClick={() => navigate(tab)}
          >
            <Icon size={18} />
          </button>
        ))}
      </div>
      <div className="recessed-hole deck-buttons">
        {(['SEND', 'RECV'] as const).map((tab, i) => (
          <div key={tab}>
            <button
              className="btn-3d etched-text"
              aria-label={i ? 'B · Receive' : 'A · Send'}
              title={labels[tab]}
              onClick={() => navigate(tab)}
            >
              {i ? 'B' : 'A'}
            </button>
            <span aria-hidden="true" className="etched-text">
              {tab}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export default function Device() {
  const [current, setCurrent] = useState<Tab>(() =>
    readRoom(true) ? 'CONNECT' : phoneReload(true) ? 'QR' : 'TERMINAL',
  )
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([current]))
  const [code, setCode] = useState<string>()
  const [focused, setFocused] = useState(false)
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('console-theme') !== 'light'
    } catch {
      return true
    }
  })
  const navigate = useCallback((tab: Tab, invite?: string) => {
    setVisited((previous) => (previous.has(tab) ? previous : new Set(previous).add(tab)))
    setCurrent(tab)
    setCode(invite)
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('light-mode', !dark)
    try {
      localStorage.setItem('console-theme', dark ? 'dark' : 'light')
    } catch {
      /* private mode */
    }
    return () => document.documentElement.classList.remove('light-mode')
  }, [dark])
  return (
    <div
      className={'deck' + (focused ? ' deck-focus' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && focused) setFocused(false)
      }}
    >
      <RetroRays rayCount={4} angle={-45} className="opacity-30" />
      <div className="deck-case plastic-casing">
        {/* PCB Background */}
        <div className="absolute inset-3 sm:inset-5 rounded-[20px] sm:rounded-[30px] pcb-pattern pointer-events-none z-0 overflow-hidden">
          {/* Internal Electronic Components */}
          {/* Top Edge (Visible above screen) */}
          <div className="absolute top-4 left-1/4 w-12 h-12 ic-chip" />
          <div className="absolute top-6 left-12 w-4 h-2 smd-resistor" />
          <div className="absolute top-10 left-12 w-4 h-2 smd-cap" />
          <div className="absolute top-8 left-16 w-4 h-2 smd-cap" />
          <div className="absolute top-4 right-1/4 w-8 h-8 ic-chip" />
          <div className="absolute top-6 right-1/3 w-4 h-2 smd-resistor" />
          <div className="absolute top-12 right-1/4 w-4 h-2 smd-cap" />
          <div className="absolute top-4 right-[30%] w-6 h-6 ic-chip" />

          {/* Left Edge (Moved down to be visible beside/below screen) */}
          <div className="absolute bottom-[40%] left-4 w-6 h-16 ic-chip" />
          <div className="absolute bottom-[45%] left-6 w-4 h-2 smd-resistor rotate-90" />
          <div className="absolute bottom-[50%] left-6 w-4 h-2 smd-cap rotate-90" />
          <div className="absolute bottom-[35%] left-4 w-8 h-8 ic-chip" />

          {/* Right Edge (Moved down) */}
          <div className="absolute bottom-[40%] right-4 w-10 h-10 ic-chip" />
          <div className="absolute bottom-[45%] right-6 w-12 h-12 battery-cell" />
          <div className="absolute bottom-[55%] right-4 w-4 h-2 smd-cap rotate-90" />
          <div className="absolute bottom-[35%] right-4 w-6 h-12 ic-chip" />

          {/* Bottom Left (Around D-Pad) */}
          <div className="absolute bottom-[160px] sm:bottom-[120px] left-6 sm:left-12 w-10 h-10 ic-chip" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] left-10 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] left-14 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[100px] sm:bottom-[60px] left-32 sm:left-48 w-6 h-6 capacitor" />
          <div className="absolute bottom-[80px] sm:bottom-[40px] left-36 sm:left-52 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[100px] sm:bottom-[60px] left-4 w-8 h-8 ic-chip" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] left-32 sm:left-44 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[130px] sm:bottom-[90px] left-32 sm:left-44 w-4 h-2 smd-resistor" />

          {/* Bottom Right (Around Action Buttons) */}
          <div className="absolute bottom-[160px] sm:bottom-[120px] right-28 sm:right-40 w-12 h-12 ic-chip" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] right-40 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[130px] sm:bottom-[90px] right-40 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[80px] sm:bottom-[40px] right-32 sm:right-48 w-8 h-8 ic-chip rotate-45" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] right-8 w-6 h-6 capacitor" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] right-20 sm:right-32 w-6 h-6 ic-chip" />
          <div className="absolute bottom-[120px] sm:bottom-[80px] right-20 sm:right-32 w-4 h-2 smd-resistor" />

          {/* Bottom Center (Under Media Controls) */}
          <div className="absolute bottom-[60px] sm:bottom-[30px] left-1/2 -translate-x-1/2 w-20 h-10 ic-chip" />
          <div className="absolute bottom-[40px] sm:bottom-[10px] left-[45%] w-4 h-2 smd-cap" />
          <div className="absolute bottom-[40px] sm:bottom-[10px] left-[55%] w-4 h-2 smd-cap" />
          <div className="absolute bottom-[100px] sm:bottom-[70px] left-[48%] w-5 h-5 capacitor" />
          <div className="absolute bottom-[120px] sm:bottom-[90px] left-[52%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[120px] sm:bottom-[90px] left-[44%] w-4 h-2 smd-resistor" />

          {/* LED Strip Controller */}
          <div className="absolute bottom-[210px] sm:bottom-[174px] left-1/2 -translate-x-1/2 w-40 sm:w-56 h-8 ic-chip" />
          <div className="absolute bottom-[222px] sm:bottom-[186px] left-[42%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[222px] sm:bottom-[186px] left-[58%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[206px] sm:bottom-[170px] left-[35%] w-6 h-6 ic-chip" />
          <div className="absolute bottom-[206px] sm:bottom-[170px] right-[35%] w-6 h-6 ic-chip" />

          {/* Speaker Box */}
          <div className="absolute top-6 right-8 sm:right-12 w-32 h-12 metal-box" />

          {/* D-Pad Contacts */}
          <div className="absolute bottom-20 sm:bottom-3 left-3 sm:left-9 w-24 sm:w-32 h-24 sm:h-32 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-16 sm:w-20 h-16 sm:h-20 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-2 h-20 sm:h-28 bg-[#b8860b]" />
            <div className="absolute w-20 sm:w-28 h-2 bg-[#b8860b]" />
          </div>

          {/* Action Button Contacts */}
          {/* Button A */}
          <div className="absolute bottom-[116px] sm:bottom-[60px] right-[68px] sm:right-[116px] w-12 sm:w-16 h-12 sm:h-16 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-8 sm:w-10 h-8 sm:h-10 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-1 h-10 sm:h-12 bg-[#b8860b] rotate-45" />
            <div className="absolute w-10 sm:w-12 h-1 bg-[#b8860b] rotate-45" />
          </div>
          {/* Button B */}
          <div className="absolute bottom-[92px] sm:bottom-7 right-3 sm:right-9 w-12 sm:w-16 h-12 sm:h-16 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-8 sm:w-10 h-8 sm:h-10 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-1 h-10 sm:h-12 bg-[#b8860b] rotate-45" />
            <div className="absolute w-10 sm:w-12 h-1 bg-[#b8860b] rotate-45" />
          </div>
        </div>

        {/* Screws */}
        <div className="absolute top-4 left-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center rotate-45">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute top-4 right-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center -rotate-45">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute bottom-4 left-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center -rotate-12">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute bottom-4 right-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center rotate-90">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>

        <div className="deck-face font-pixel">
          <header className="deck-header">
            <div className="power-led" aria-hidden="true" />
            <a href="/" aria-label="JEND home" title="JEND home">
              <Wordmark dark={dark} />
            </a>
            <div className="deck-speaker" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span className="speaker-grill" key={i} />
              ))}
            </div>
            <SidePanel
              dark={dark}
              toggle={() => setDark((v) => !v)}
              guide={() => navigate('GUIDE')}
            />
          </header>
          <div className="screen-bezel deck-bezel">
            <div className="screen-inner deck-screen">
              <ScreenTabBar
                current={current}
                navigate={navigate}
                focused={focused}
                toggle={() => setFocused((v) => !v)}
              />
              {tabs.map((tab) => (
                <section
                  role="tabpanel"
                  className="deck-panel screen-scroll"
                  key={tab}
                  id={'panel-' + tab}
                  aria-labelledby={'tab-' + tab}
                  hidden={current !== tab}
                  tabIndex={0}
                >
                  {visited.has(tab) && (
                    <>
                      {tab === 'TERMINAL' && <TerminalScreen onNavigate={navigate} />}
                      {tab === 'SEND' && <SendScreen />}
                      {tab === 'RECV' && (
                        <ReceiveScreen initialCode={current === tab ? code : undefined} />
                      )}
                      {tab === 'QR' && <QRScreen active={current === tab} onNavigate={navigate} />}
                      {tab === 'CONNECT' && (
                        <ConnectScreen initialCode={current === tab ? code : undefined} />
                      )}
                      {tab === 'INSTALL' && <InstallScreen />}
                      {tab === 'GUIDE' && <TutorialScreen onNavigate={navigate} />}
                      {tab === 'SYSTEM' && <InternalsScreen />}
                    </>
                  )}
                </section>
              ))}
            </div>
          </div>
          {!focused && <Hardware current={current} navigate={navigate} />}
        </div>
      </div>
    </div>
  )
}
