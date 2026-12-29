import { lazy, Suspense } from 'react'
import { TransferDesk } from './TransferDesk'

const Nearby = lazy(() => import('./Nearby'))
const Chat = lazy(() => import('./components/screens/ConnectScreen').then(m => ({default:m.ConnectScreen})))
const Console = lazy(() => import('./components/retro/Device'))
const Phone = lazy(() => import('./components/mobile/CleanMobileApp').then(m => ({default: m.CleanMobileApp})))
const Guide = lazy(() => import('./QuickStart').then(m => ({default:m.QuickStart})))

export default function App() {
  const path = location.pathname
  return <Suspense fallback={<p role="status" className="p-6 font-sans">Opening JEND…</p>}>
    {path === '/nearby' ? <Nearby/> : path === '/qr-help' ? <Guide/> : /^\/(u|d|c)\//.test(path) ? <Phone/> :
      path === '/connect' ? <main className="chat-view"><a href="/">← Back to transfers</a><section><Chat/></section></main> :
      path === '/console' ? <Console/> : <TransferDesk/>}
  </Suspense>
}
