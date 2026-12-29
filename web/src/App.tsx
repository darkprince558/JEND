import { lazy, Suspense } from 'react'
import { PhoneSender } from './capture/PhoneLink'
import { TransferDesk } from './TransferDesk'

const Nearby = lazy(() => import('./Nearby'))
const Chat = lazy(() => import('./Chat'))
const Install = lazy(() => import('./Install'))
const Console = lazy(() => import('./components/retro/Device'))
const Phone = lazy(() =>
  import('./components/mobile/CleanMobileApp').then((m) => ({ default: m.CleanMobileApp })),
)
const Guide = lazy(() => import('./QuickStart').then((m) => ({ default: m.QuickStart })))

export default function App() {
  const path = location.pathname
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6 font-sans">
          Opening JEND…
        </p>
      }
    >
      {path === '/phone' ? (
        <PhoneSender />
      ) : path === '/nearby' ? (
        <Nearby />
      ) : path === '/qr-help' ? (
        <Guide />
      ) : /^\/(u|d|c)\//.test(path) ? (
        <Phone />
      ) : path === '/connect' ? (
        <Chat />
      ) : path === '/install' ? (
        <Install />
      ) : path === '/console' ? (
        <Console />
      ) : (
        <TransferDesk />
      )}
    </Suspense>
  )
}
