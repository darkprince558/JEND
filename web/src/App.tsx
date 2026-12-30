import {
  lazy,
  memo,
  startTransition,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react'
import { transferPath } from './navigation'
import { Frame } from './Shell'
import { PhoneSender } from './capture/PhoneLink'
import { TransferDesk } from './TransferDesk'

const Nearby = lazy(() => import('./Nearby'))
const Tunnel = lazy(() => import('./Tunnel'))
const Chat = lazy(() => import('./Chat'))
const Install = lazy(() => import('./Install'))
const Console = lazy(() => import('./components/retro/Device'))
const Phone = lazy(() =>
  import('./components/mobile/CleanMobileApp').then((m) => ({ default: m.CleanMobileApp })),
)
const Guide = lazy(() => import('./QuickStart').then((m) => ({ default: m.QuickStart })))

const opening = (
  <div role="status" className="jend-opening">
    <img alt="Opening JEND…" src="./logo-arrow.png" width="72" />
  </div>
)

const panels = {
  '/': TransferDesk,
  '/connect': Chat,
  '/tunnel': Tunnel,
  '/nearby': Nearby,
  '/install': Install,
  '/qr-help': Guide,
}
type Page = keyof typeof panels
function page(path: string): Page {
  return Object.hasOwn(panels, path) ? (path as Page) : '/'
}

// Only mount a workspace on first visit. Keep its peer connection and unsaved
// content in memory. Reload recovery stores only short-lived connection metadata.
const Panel = memo(function Panel({ name }: { name: Page }) {
  const Component = panels[name]
  return <Component />
})

function Workspace() {
  const [current, setCurrent] = useState(() => page(location.pathname))
  const [visited, setVisited] = useState<Page[]>([current])
  const scroll = useRef<Partial<Record<Page, number>>>({})

  const show = useCallback(
    (next: Page) => {
      scroll.current[current] = window.scrollY
      // Reveal a lazy panel as soon as it loads, without a loading screen
      // flashing between the old and new workspaces.
      startTransition(() => {
        setVisited((seen) => (seen.includes(next) ? seen : [...seen, next]))
        setCurrent(next)
      })
    },
    [current],
  )
  useLayoutEffect(() => {
    const previous = history.scrollRestoration
    history.scrollRestoration = 'manual'
    function back() {
      const next = page(location.pathname)
      if (next === '/' && location.pathname !== transferPath)
        history.replaceState(null, '', transferPath)
      show(next)
    }
    window.addEventListener('popstate', back)
    window.scrollTo(0, scroll.current[current] ?? 0)
    return () => {
      history.scrollRestoration = previous
      window.removeEventListener('popstate', back)
    }
  }, [current, show])

  function navigate(e: MouseEvent<HTMLDivElement>) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const a = e.target instanceof Element && e.target.closest('a')
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin || a.hash)
      return
    if (!Object.hasOwn(panels, a.pathname) || (a.search && a.search !== '?for=nearby')) return
    e.preventDefault()
    const next = page(a.pathname)
    if (page(location.pathname) === next) return
    // Once consumed by the form, an invite must not reappear on Back.
    if (
      (current === '/' || current === '/connect' || current === '/tunnel') &&
      (new URLSearchParams(location.search).has('code') ||
        new URLSearchParams(location.hash.slice(1)).has('code'))
    )
      history.replaceState(null, '', location.pathname)
    history.pushState(null, '', next === '/' ? transferPath : a.pathname + a.search)
    show(next)
  }

  return (
    <Frame onNavigate={navigate}>
      {visited.map((name) => (
        <main
          key={name}
          className="stage"
          data-jend-page={name}
          hidden={name !== current}
          style={name !== current ? { display: 'none' } : undefined}
        >
          {(name === current || name === '/' || name === '/connect' || name === '/tunnel') && (
            <Panel name={name} />
          )}
        </main>
      ))}
    </Frame>
  )
}

export default function App() {
  const path = location.pathname
  return (
    <Suspense fallback={opening}>
      {path === '/phone' ? (
        <PhoneSender />
      ) : path === '/nearby' && location.hostname === '127.0.0.1' && location.hash ? (
        <Nearby />
      ) : /^\/(u|d|c)\//.test(path) ? (
        <Phone />
      ) : path === '/console' ? (
        <Console />
      ) : (
        <Workspace />
      )}
    </Suspense>
  )
}
