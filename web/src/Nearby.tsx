import { useEffect, useRef, useState } from 'react'
import {
  Bell,
  Check,
  ChevronDown,
  Clipboard,
  FileUp,
  Folder,
  Laptop,
  LockKeyhole,
  Star,
  X,
} from 'lucide-react'
import { bundle, chooseFolder } from './lib/bundle'
import './nearby.css'

type Peer = { ID: string; Name: string; Online: boolean; Favorite: boolean; Auto: boolean }
type Offer = { Name: string; Size: number; ID: string; Sender: string; From: string; Clip: boolean }
type State = {
  name: string
  id: string
  inbox: string
  notice: string
  pin: boolean
  clip: string
  clipID: string
  local: boolean
  devices: Peer[]
  pending: Offer[]
  queue: { ID: string; Target: string; File: Offer; Expires: number; Tried: boolean }[]
  history: { When: number; Action: string; Device: string; Name: string }[] | null
}
const token = location.hash.slice(1)
const local = location.hostname === '127.0.0.1' && /^[A-Z2-7]{52}$/.test(token)
if (local) history.replaceState(null, '', '/nearby')
const format = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
async function post(
  path: string,
  body?: BodyInit,
  headers?: Record<string, string>,
  signal?: AbortSignal,
) {
  const r = await fetch('/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, ...headers },
    body,
    signal,
    redirect: 'error',
  })
  if (!r.ok) throw Error((await r.text()).trim() || 'Reopen the private link printed by JEND.')
  return r.json()
}
export default function Nearby() {
  const [data, setData] = useState<State>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [selected, pick] = useState<string[]>([])
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [pin, setPin] = useState('')
  const [note, setNote] = useState('')
  const [textMode, mode] = useState(false)
  const [notify, setNotify] = useState(false)
  const [offline, queue] = useState(false)
  const [status, setStatus] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController | null>(null)
  const previous = useRef(new Set<string>())
  const lastSaved = useRef(0)
  useEffect(() => {
    if (!local) return
    let live = true,
      timer: number
    async function poll() {
      try {
        const next: State = await post('state')
        if (!live) return
        setData(next)
        setStatus('')
        const saved = next.history?.find((h) => h.Action === 'Saved')
        if (notify && Notification.permission === 'granted') {
          for (const q of next.pending)
            if (!previous.current.has(q.ID))
              new Notification('JEND', { body: 'Open Nearby to review a request.' })
          if (saved && saved.When > lastSaved.current)
            new Notification('JEND', { body: 'File saved to your inbox.' })
        }
        lastSaved.current = saved?.When || lastSaved.current
        previous.current = new Set(next.pending.map((p) => p.ID))
      } catch {
        if (live) {
          setStatus('Inbox unavailable. Check that jend nearby is running and reopen its private link.')
          setData(undefined)
        }
      } finally {
        if (live) timer = window.setTimeout(poll, 850)
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [notify])
  async function change(Action: string, ID = '', Allow = false, extra: Record<string, string> = {}) {
    setError('')
    try {
      await post('change', JSON.stringify({ Action, ID, Allow, ...extra }))
      return true
    } catch (e) {
      setError(String(e))
      return false
    }
  }
  async function load(files: FileList | null) {
    if (!files?.length || busy) return
    setBusy(true)
    setError('')
    setFile(undefined)
    setMessage('Preparing files…')
    try {
      setFile(await bundle(Array.from(files)))
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      setMessage('')
    }
  }
  const peers = [...(data?.devices || [])].sort(
    (a, b) =>
      Number(b.Favorite) - Number(a.Favorite) ||
      a.Name.localeCompare(b.Name) ||
      a.ID.localeCompare(b.ID),
  )
  const targets = peers.filter((p) => selected.includes(p.ID))
  const hasOffline = targets.some((p) => !p.Online)
  async function send() {
    if (busy || !targets.length) return
    const body = textMode ? new File([note], 'Clipboard.txt', { type: 'text/plain' }) : file
    if (!body) return
    setBusy(true)
    setError('')
    const stop = new AbortController()
    controller.current = stop
    const results: string[] = []
    for (const p of targets) {
      if (stop.signal.aborted) break
      setMessage('Waiting for ' + p.Name + '…')
      try {
        await post(
          'send',
          body,
          {
            'X-Jend-Name': encodeURIComponent(body.name),
            'X-Jend-To': p.ID,
            'X-Jend-Pin': pin,
            'X-Jend-Clip': textMode ? '1' : '0',
            'X-Jend-Queue': offline ? '1' : '0',
          },
          stop.signal,
        )
        results.push(p.Name + (p.Online ? ' received' : ' queued'))
      } catch (e) {
        results.push(
          p.Name +
            ' · ' +
            (stop.signal.aborted ? 'Stopped. Check receipt before retrying.' : String(e)),
        )
      }
    }
    setMessage(results.join(' • '))
    setBusy(false)
    setPin('')
    queue(false)
    controller.current = null
    if (textMode) setNote('')
  }
  async function clipboard(read: boolean) {
    try {
      if (read) setNote(await navigator.clipboard.readText())
      else {
        await navigator.clipboard.writeText(data!.clip)
        await change('dismiss', data!.clipID)
        setMessage('Copied to this device.')
      }
    } catch {
      setError('Clipboard permission unavailable. Select or paste text manually.')
    }
  }
  return (
    <main className="desk nearby">
      <header>
        <div className="wordmark">
          JEND<span>↗</span>
        </div>
        {data && (
          <div className="identity">
            <span className="dot" />
            {data.name}
            <button
              title="Enable notifications for this tab"
              aria-label="Notifications"
              aria-pressed={notify}
              onClick={async () => {
                if (!('Notification' in window)) {
                  setError('Notifications are unavailable in this browser.')
                  return
                }
                if (notify) setNotify(false)
                else if ((await Notification.requestPermission()) === 'granted') setNotify(true)
                else setError('Notifications are blocked by your browser.')
              }}
            >
              <Bell />
            </button>
          </div>
        )}
      </header>
      <div className="nearbody">
        <h1>
          Nearby<span>.</span>
        </h1>
        {!data ? (
          <section className="sheet setup">
            {local ? (
              <p role="status">{status || 'Opening your inbox…'}</p>
            ) : (
              <>
                <h2>Find devices on your network</h2>
                <p>
                  Nearby needs the preview CLI with the nearby command. Run it in a terminal on each
                  computer. Open the private link printed on each one. Keep the terminals running while
                  you share.
                </p>
                <code>jend nearby --name "My laptop"</code>
                <p>
                  Use the name you want others on the network to see. Only save a favorite after
                  matching the full device fingerprint.
                </p>
                <a href="/">← Back to transfers</a>
              </>
            )}
          </section>
        ) : (
          <>
            <p className="subtitle">
              {data.local ? 'Local test · Discovery off' : 'Discovering devices on your network'} ·{' '}
              <LockKeyhole /> Encrypted transfers
            </p>
            {data.notice && <p role="alert">{data.notice}</p>}
            {error && (
              <p className="problem" role="alert">
                {error}
              </p>
            )}
            {data.pending.map((q) => (
              <section className="sheet invite" key={q.ID}>
                <h2>
                  {q.From} wants to send {q.Clip ? 'text' : q.Name}
                </h2>
                <p>{format(q.Size)} · Verify sender fingerprint</p>
                <code>{q.Sender}</code>
                <div className="tools">
                  <button className="solid" onClick={() => change('answer', q.ID, true)}>
                    Accept
                  </button>
                  <button onClick={() => change('answer', q.ID)}>Decline</button>
                </div>
              </section>
            ))}
            {data.clipID && (
              <section className="sheet invite">
                <h2>Received text</h2>
                <pre>{data.clip}</pre>
                <div className="tools">
                  <button onClick={() => clipboard(false)}>Copy to clipboard</button>
                  <button onClick={() => change('dismiss', data.clipID)}>Dismiss</button>
                </div>
              </section>
            )}
            <div className="columns">
              <div>
                <section className="sheet">
                  <h2>
                    Devices <span>{peers.length}</span>
                  </h2>
                  {!peers.length && (
                    <p className="empty">
                      Waiting for another device. Open JEND Nearby on the same Wi-Fi or add a device
                      below.
                    </p>
                  )}
                  {peers.map((p) => (
                    <div className="device" key={p.ID}>
                      <button
                        className="pick"
                        disabled={busy}
                        aria-pressed={selected.includes(p.ID)}
                        onClick={() => {
                          pick((sel) =>
                            sel.includes(p.ID) ? sel.filter((id) => id !== p.ID) : [...sel, p.ID],
                          )
                          setPin('')
                          queue(false)
                          setMessage('')
                        }}
                      >
                        <Laptop />
                        <span>
                          {p.Name}
                          {p.Favorite && <Star size={16} fill="currentColor" />}
                          <small>
                            {p.Online ? 'Online' : 'Offline'} · {p.ID.slice(0, 12)}
                          </small>
                        </span>
                        {selected.includes(p.ID) && <Check />}
                      </button>
                      <details>
                        <summary>
                          Device trust <ChevronDown />
                        </summary>
                        <code>{p.ID}</code>
                        {p.Favorite ? (
                          <>
                            <label>
                              <input
                                type="checkbox"
                                checked={p.Auto}
                                onChange={(e) => {
                                  const Auto = e.target.checked
                                  setData({
                                    ...data,
                                    devices: data.devices.map((d) =>
                                      d.ID === p.ID ? { ...d, Auto } : d,
                                    ),
                                  })
                                  void change('auto', p.ID, Auto)
                                }}
                              />
                              Auto-save files from this device
                            </label>
                            <button
                              onClick={() => {
                                if (confirm('Forget this device and discard any queued files for it?'))
                                  void change('forget', p.ID)
                              }}
                            >
                              Forget device
                            </button>
                          </>
                        ) : (
                          <>
                            <p>Compare this fingerprint with the other screen before saving.</p>
                            <button onClick={() => change('favorite', p.ID)}>
                              <Star />
                              Fingerprints match · Add favorite
                            </button>
                          </>
                        )}
                      </details>
                    </div>
                  ))}
                  <details>
                    <summary>
                      Add by address <ChevronDown />
                    </summary>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const form = e.currentTarget,
                          v = new FormData(form)
                        if (
                          await change('add', String(v.get('id')), false, {
                            Address: String(v.get('address')),
                            Name: String(v.get('name')),
                          })
                        )
                          form.reset()
                      }}
                    >
                      <input
                        required
                        name="name"
                        placeholder="Device label"
                        aria-label="Device label"
                      />
                      <input
                        required
                        name="id"
                        placeholder="Full fingerprint"
                        aria-label="Full fingerprint"
                      />
                      <input
                        required
                        name="address"
                        placeholder="Private IP:port"
                        aria-label="Private IP and port"
                      />
                      <button>Add device</button>
                    </form>
                  </details>
                </section>
                <section className="sheet">
                  <h2>This device</h2>
                  <p>{data.name} · Fingerprint</p>
                  <code>{data.id}</code>
                  <p>Inbox · {data.inbox}</p>
                  <details>
                    <summary>
                      Receiver PIN · {data.pin ? 'On' : 'Off'} <ChevronDown />
                    </summary>
                    <p>Applies to all senders until JEND stops. Use a separate PIN for each device.</p>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const form = e.currentTarget
                        if (
                          await change('pin', '', false, { Pin: String(new FormData(form).get('pin')) })
                        )
                          form.reset()
                      }}
                    >
                      <input
                        name="pin"
                        required
                        type="password"
                        pattern="[0-9]{6,12}"
                        placeholder="6–12 digits"
                        aria-label="New receiver PIN"
                      />
                      <button>Set PIN</button>
                    </form>
                    {data.pin && <button onClick={() => change('pin')}>Remove PIN</button>}
                  </details>
                </section>
              </div>
              <div>
                <section className="sheet">
                  <div className="tools">
                    <button aria-pressed={!textMode} disabled={busy} onClick={() => mode(false)}>
                      Files
                    </button>
                    <button aria-pressed={textMode} disabled={busy} onClick={() => mode(true)}>
                      Text
                    </button>
                  </div>
                  {textMode ? (
                    <>
                      <textarea
                        placeholder="Type a note or paste text"
                        value={note}
                        disabled={busy}
                        onChange={(e) => setNote(e.target.value)}
                      />
                      <button disabled={busy} onClick={() => clipboard(true)}>
                        <Clipboard />
                        Read clipboard once
                      </button>
                      <p>
                        Check the text before sending. Copying on the receiving side needs approval.
                      </p>
                    </>
                  ) : (
                    <>
                      <input
                        type="file"
                        hidden
                        multiple
                        ref={picker}
                        onChange={(e) => {
                          void load(e.target.files)
                          e.target.value = ''
                        }}
                      />
                      <button
                        className="drop"
                        disabled={busy}
                        onClick={() => picker.current?.click()}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault()
                          void load(e.dataTransfer.files)
                        }}
                      >
                        <FileUp />
                        <strong>{file ? file.name : 'Drop files here'}</strong>
                        <span>{file ? format(file.size) : 'or browse this computer'}</span>
                      </button>
                      <div className="tools">
                        <button disabled={busy} onClick={() => chooseFolder(load)}>
                          <Folder />
                          Choose folder
                        </button>
                        {file && (
                          <button disabled={busy} onClick={() => setFile(undefined)}>
                            <X />
                            Clear
                          </button>
                        )}
                      </div>
                      <p>
                        Single file up to 512 MiB. Multiple files and folders arrive as one ZIP, up to
                        128 MiB.
                      </p>
                    </>
                  )}
                  {targets.length === 1 && !hasOffline && (
                    <input
                      type="password"
                      placeholder="Receiver PIN, if requested"
                      aria-label="Receiver PIN"
                      disabled={busy}
                      inputMode="numeric"
                      value={pin}
                      onChange={(e) => setPin(e.target.value)}
                    />
                  )}
                  {hasOffline && (
                    <label>
                      <input
                        type="checkbox"
                        checked={offline}
                        disabled={busy}
                        onChange={(e) => queue(e.target.checked)}
                      />
                      Keep an encrypted copy on this computer for up to 24 hours. Send once when the
                      favorite returns.
                    </label>
                  )}
                  <button
                    className="solid send"
                    disabled={
                      busy ||
                      !targets.length ||
                      targets.length !== selected.length ||
                      (hasOffline && (!offline || textMode || !!pin)) ||
                      (textMode ? !note || new Blob([note]).size > 48000 : !file)
                    }
                    onClick={send}
                  >
                    {targets.length
                      ? 'Send to ' + targets.length + (targets.length === 1 ? ' device' : ' devices')
                      : 'Choose a device'}
                  </button>
                  {busy && message.startsWith('Waiting') && (
                    <button onClick={() => controller.current?.abort()}>Cancel transfer</button>
                  )}
                  <div role="status">{message}</div>
                </section>
                {!!data.queue.length && (
                  <section className="sheet">
                    <h2>Delivery queue</h2>
                    {data.queue.map((j) => (
                      <div key={j.ID}>
                        <p>
                          {j.File.Name} → {peers.find((p) => p.ID === j.Target)?.Name} ·{' '}
                          {j.Tried ? 'Attempted · Check receipt' : 'Waiting'} · Expires{' '}
                          {new Date(j.Expires * 1000).toLocaleString()}
                        </p>
                        <div className="tools">
                          {j.Tried && <button onClick={() => change('retry', j.ID)}>Retry</button>}
                          <button onClick={() => change('cancel', j.ID)}>Discard</button>
                        </div>
                      </div>
                    ))}
                  </section>
                )}
                <section className="sheet">
                  <h2>Activity</h2>
                  {!data.history?.length ? (
                    <p>Incoming files and deliveries appear here during this session.</p>
                  ) : (
                    <>
                      {data.history.map((h, i) => (
                        <div className="event" key={i}>
                          <strong>
                            {h.Action} · {h.Device}
                          </strong>
                          <p>{h.Name}</p>
                        </div>
                      ))}
                      <button onClick={() => change('clear')}>Clear activity</button>
                    </>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
