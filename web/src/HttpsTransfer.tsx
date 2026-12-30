import { useEffect, useRef, useState } from 'react'
import { Check, Link2, LockKeyhole, Share } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CopyButton } from './Shell'
import { TransferMeter } from './TransferMeter'
import { SaveCopy } from './SaveCopy'
import { checkInput, checkOutput, type Policy } from './lib/transferOptions'
import { fileSize } from './lib/diskTransfer'
import { claimDrop, sendDrop, DropError, type DropInvite } from './lib/httpsDrop'
import type { Incoming } from './lib/incomingTransfer'

type Outgoing = Awaited<ReturnType<typeof sendDrop>>
type Props = {
  invite?: DropInvite
  prepare: (signal: AbortSignal) => Promise<File>
  textMode: boolean
  policy: Policy
  close: (finished: boolean) => void
}

export function HttpsTransfer({ invite, prepare, textMode, policy, close }: Props) {
  const task = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({ completed: 0, total: 0 })
  const [out, setOut] = useState<Outgoing>()
  const [received, setReceived] = useState<Incoming>()
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [claimed, setClaimed] = useState(false)
  const [delivered, setDelivered] = useState(false)
  const [remaining, setRemaining] = useState(300)
  const [cancelError, setCancelError] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [shareError, setShareError] = useState(false)

  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => {
    if (!(received && !saved) && !busy && !out) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [received, saved, busy, out])

  useEffect(() => {
    if (!out || revoking) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const tick = setInterval(() => {
      setRemaining(Math.max(0, Math.ceil((out.expiresAt - Date.now()) / 1000)))
    }, 1000)
    async function poll(link: Outgoing) {
      try {
        const state = await link.status()
        if (stopped) return
        setError('')
        if (state === 'received') {
          setDelivered(true)
          setOut(undefined)
          return
        }
        setClaimed(state === 'claimed')
      } catch (e) {
        if (stopped) return
        if (e instanceof DropError && !e.transient) {
          setError(e.message)
          setOut(undefined)
          return
        }
        setError('Confirmation unavailable. Retrying…')
      }
      if (Date.now() >= link.expiresAt) {
        setOut(undefined)
        setError('Link expired. Delivery was not confirmed.')
        return
      }
      timer = setTimeout(() => void poll(link), document.hidden ? 8000 : 2500)
    }
    timer = setTimeout(() => void poll(out), 1800)
    return () => {
      stopped = true
      clearInterval(tick)
      clearTimeout(timer)
    }
  }, [out, revoking])

  async function start() {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    const { signal } = controller
    setBusy(true)
    setError('')
    setProgress({ completed: 0, total: 0 })
    const track = (total: number) => (completed: number) => {
      if (!signal.aborted) setProgress({ completed, total })
    }
    try {
      if (invite) {
        const incoming = await claimDrop(invite, signal)
        const blocked = checkInput(incoming.size, incoming.kind === 'text', policy)
        if (blocked) throw Error(blocked)
        const file = await incoming.receive(track(incoming.size))
        const text = incoming.kind === 'text' ? await file.text() : undefined
        if (!signal.aborted) setReceived({ name: file.name, blob: file, text })
      } else {
        const file = await prepare(signal)
        if (signal.aborted) return
        checkOutput(file.size, policy)
        const link = await sendDrop(file, textMode ? 'text' : 'file', signal, track(file.size))
        if (signal.aborted) return
        setRemaining(Math.max(0, Math.ceil((link.expiresAt - Date.now()) / 1000)))
        setClaimed(false)
        setOut(link)
      }
    } catch (e) {
      if (!signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not complete the transfer.')
    } finally {
      if (!signal.aborted) setBusy(false)
      task.current = null
    }
  }

  async function cancel() {
    if (out) {
      setRevoking(true)
      try {
        await out.cancel()
      } catch {
        setCancelError(true)
        setRevoking(false)
        return
      }
    }
    task.current?.abort()
    close(false)
  }

  return (
    <div className="stack center https-transfer">
      {received ? (
        <>
          <h1 role="status">{received.text !== undefined ? 'Text received' : 'Ready to save'}</h1>
          <SaveCopy item={received} preview={policy.preview} onSaved={() => setSaved(true)} />
          <button className="plain" onClick={() => close(true)}>
            Done
          </button>
        </>
      ) : delivered ? (
        <>
          <Check className="success" />
          <h1 role="status">Received on the other device</h1>
          <button className="primary" onClick={() => close(true)}>
            Send another
          </button>
        </>
      ) : out ? (
        <>
          <h1 role="status">{claimed ? 'Confirming receipt…' : 'Scan or share privately'}</h1>
          {!claimed && (
            <>
              <QRCodeSVG
                value={out.url}
                size={192}
                marginSize={4}
                fgColor="#22163b"
                title="Private transfer QR code"
              />
              <div className="actions">
                <CopyButton value={out.url} label="Copy link" link />
                {navigator.share && (
                  <button
                    className="secondary"
                    onClick={() => {
                      void navigator.share({ url: out.url }).catch((e) => {
                        if (e.name !== 'AbortError') setShareError(true)
                      })
                    }}
                  >
                    <Share /> Share
                  </button>
                )}
              </div>
              {shareError && <small>Copy the link to share it manually.</small>}
            </>
          )}
          <small>
            {claimed ? 'One receiver connected' : 'One use'} · Expires in{' '}
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
          </small>
        </>
      ) : busy ? (
        <>
          <h1 role="status">{invite ? 'Receiving securely…' : 'Creating private link…'}</h1>
          <TransferMeter
            label="Transfer progress"
            route="HTTPS"
            {...progress}
            percent={progress.total ? Math.floor((100 * progress.completed) / progress.total) : 0}
          />
          {progress.total > 0 && <small>{fileSize(progress.total)}</small>}
        </>
      ) : (
        <>
          <LockKeyhole aria-hidden className="https-lock" />
          <h1>{invite ? 'Private transfer' : 'Send over HTTPS'}</h1>
          <p>
            {invite
              ? 'Only one device can open this link. Receive up to 8 MiB from a sender you trust.'
              : 'Only the first person with the link can open it. JEND keeps the encrypted copy for up to 5 minutes.'}
          </p>
          {!invite && <small>Up to 8 MiB · No WebRTC required</small>}
          <button className="primary" onClick={() => void start()}>
            {invite ? (
              'Receive securely'
            ) : (
              <>
                <Link2 /> Create private link
              </>
            )}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {cancelError && out && (
        <>
          <p role="alert">Could not cancel. The link may still work until it expires.</p>
          <button className="plain" onClick={() => close(false)}>
            Leave link active
          </button>
        </>
      )}
      {!received && !delivered && (
        <button className="plain" disabled={revoking} onClick={() => void cancel()}>
          {revoking ? 'Cancelling…' : out || busy ? 'Cancel transfer' : 'Back'}
        </button>
      )}
    </div>
  )
}
