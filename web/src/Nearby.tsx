import { MetadataOption } from './MetadataOption'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Bell,
  BellRing,
  Radar,
  Check,
  ChevronDown,
  Clipboard,
  FileUp,
  Folder,
  Laptop,
  Info,
  FileText,
  Files,
  Star,
  X,
} from 'lucide-react'
import { archiveName, bundle, chooseFolder, validateSelection } from './lib/bundle'
import { Command } from './Install'
import { Shell } from './Shell'
import { DeviceLink } from './DeviceLink'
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
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(1) + ' MiB'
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
  if (local) return <LocalInbox />
  return (
    <Shell>
      <section className="window nearby-setup">
        <h1>
          <Radar /> Nearby devices
        </h1>
        <p>
          Connect to the same Wi-Fi and run the CLI on <b>both computers</b>.
        </p>
        <Command value="jend nearby" />
        <p>
          The CLI finds devices on your network. Open each computer’s private link and leave both
          terminals running.
        </p>
        <a className="primary" href="/install?for=nearby">
          Install or update the CLI <ArrowRight />
        </a>
        <a className="plain" href="/tunnel">
          Invite people to a Tunnel without installing
        </a>
      </section>
    </Shell>
  )
}

function LocalInbox() {
  const [data, setData] = useState<State>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [selected, pick] = useState<string[]>([])
  const [files, setFiles] = useState<File[]>([])
  const [removeMetadata, setRemoveMetadata] = useState(false)
  const file = files.length === 1 && !files[0].webkitRelativePath ? files[0] : undefined
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [pin, setPin] = useState('')
  const [note, setNote] = useState('')
  const [textMode, mode] = useState(false)
  const [notify, setNotify] = useState(false)
  const [offline, queue] = useState(false)
  const [status, setStatus] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [selected])
  const previous = useRef(new Set<string>())
  const lastSaved = useRef(0)
  useEffect(() => {
    let live = true,
      timer: number
    async function poll() {
      try {
        const next: State = await post('state')
        if (!live) return
        setData(next)
        // Keep the target list in sync when discovery loses an unsaved device.
        pick((previous) =>
          previous.every((id) => next.devices.some((d) => d.ID === id))
            ? previous
            : previous.filter((id) => next.devices.some((d) => d.ID === id)),
        )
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
          setStatus(
            'Inbox unavailable. Check that jend nearby is running and reopen its private link.',
          )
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
  async function change(
    Action: string,
    ID = '',
    Allow = false,
    extra: Record<string, string> = {},
  ) {
    setError('')
    try {
      await post('change', JSON.stringify({ Action, ID, Allow, ...extra }))
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
  }
  function load(list: FileList | null) {
    if (!list?.length || busy) return
    setError('')
    setMessage('')
    try {
      const next = Array.from(list)
      if (validateSelection(next)) archiveName(next, {})
      setFiles(next)
    } catch (e) {
      setFiles([])
      setError(e instanceof Error ? e.message : String(e))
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
    if (!textMode && !files.length) return
    setBusy(true)
    setError('')
    const stop = new AbortController()
    controller.current = stop
    let body: File
    try {
      if (textMode) body = new File([note], 'Clipboard.txt', { type: 'text/plain' })
      else if (removeMetadata) {
        setMessage('Removing metadata…')
        const { cleanBundle } = await import('./lib/metadata')
        body = await cleanBundle(files, {}, stop.signal)
      } else {
        setMessage('Preparing files…')
        body = await bundle(files, {}, stop.signal)
      }
      stop.signal.throwIfAborted()
    } catch (error) {
      if (!stop.signal.aborted)
        setError(error instanceof Error ? error.message : 'Could not prepare files.')
      setBusy(false)
      setMessage('')
      controller.current = null
      return
    }
    const results: string[] = []
    let completed = 0
    for (const p of targets) {
      if (stop.signal.aborted) break
      setWaiting(p.Online)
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
        completed++
        results.push(p.Name + (p.Online ? ' received' : ' submitted for delivery'))
      } catch (e) {
        results.push(
          p.Name +
            ' · ' +
            (stop.signal.aborted ? 'Stopped. Check receipt before retrying.' : String(e)),
        )
      }
    }
    setWaiting(false)
    setMessage(results.join(' • '))
    setBusy(false)
    setPin('')
    queue(false)
    controller.current = null
    if (textMode && completed === targets.length) setNote('')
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
  if (!data)
    return (
      <Shell direct>
        <section className="window">
          <p role="status">{status || 'Opening your inbox…'}</p>
        </section>
      </Shell>
    )
  return (
    <Shell direct>
      <section className="window nearby">
        <header className="row">
          <h1>
            <Radar
              className={!data.local && !peers.some((p) => p.Online) ? 'searching' : undefined}
            />
            Nearby
          </h1>
          <div className="identity">
            <span>{data.name}</span>
            <button
              title={notify ? 'Turn notifications off' : 'Turn notifications on'}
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
              {notify ? <BellRing /> : <Bell />}
            </button>
          </div>
        </header>
        {data.local && <small>Discovery off · Local test</small>}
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
              <button className="primary" onClick={() => change('answer', q.ID, true)}>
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
              <h2>Devices {!!peers.length && <span>{peers.length}</span>}</h2>
              {!peers.length && !data.local && (
                <p>Searching… Run jend nearby on the other computer using the same Wi-Fi.</p>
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
                    <Laptop className={p.Online ? 'online' : undefined} />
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
                    <summary
                      aria-label={'Trust settings for ' + p.Name}
                      title="Fingerprint and trust"
                    >
                      <Info />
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
            <section className="sheet local-details">
              <h2>This device</h2>
              <details>
                <summary>
                  Fingerprint and inbox <ChevronDown />
                </summary>
                <code>{data.id}</code>
                <p>{data.inbox}</p>
              </details>
              <details>
                <summary>
                  Receiver PIN · {data.pin ? 'On' : 'Off'} <ChevronDown />
                </summary>
                <p>All senders need this PIN until JEND stops.</p>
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
                <button
                  aria-pressed={!textMode}
                  disabled={busy}
                  onClick={() => {
                    mode(false)
                    setMessage('')
                  }}
                >
                  <Files /> Files
                </button>
                <button
                  aria-pressed={textMode}
                  disabled={busy}
                  onClick={() => {
                    mode(true)
                    setMessage('')
                  }}
                >
                  <FileText /> Text
                </button>
              </div>
              {textMode ? (
                <>
                  <textarea
                    aria-label="Text to send"
                    placeholder="Type or paste text…"
                    value={note}
                    disabled={busy}
                    onChange={(e) => {
                      setNote(e.target.value)
                      setMessage('')
                    }}
                  />
                  <button disabled={busy} onClick={() => clipboard(true)}>
                    <Clipboard />
                    Paste
                  </button>
                  {new Blob([note]).size > 48000 && <p role="alert">Keep text under 48 KB.</p>}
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
                    className={dragging ? 'drop over' : 'drop'}
                    disabled={busy}
                    onClick={() => picker.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (!busy && e.dataTransfer.types.includes('Files')) setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setDragging(false)
                      if (
                        [...e.dataTransfer.items].some(
                          (item) => item.webkitGetAsEntry?.()?.isDirectory,
                        )
                      ) {
                        setError('Select Folder to include a directory.')
                        return
                      }
                      void load(e.dataTransfer.files)
                    }}
                  >
                    <FileUp />
                    <strong>
                      {file
                        ? file.name
                        : files.length
                          ? archiveName(files, {})
                          : 'Choose or drop files'}
                    </strong>
                    {files.length > 0 && (
                      <span>{file ? format(file.size) : files.length + ' files'}</span>
                    )}
                  </button>
                  <div className="tools">
                    <button disabled={busy} onClick={() => chooseFolder(load)}>
                      <Folder />
                      Folder
                    </button>
                    {files.length > 0 && (
                      <button
                        disabled={busy}
                        aria-label="Remove file"
                        title="Remove file"
                        onClick={() => {
                          setFiles([])
                          setMessage('')
                        }}
                      >
                        <X />
                      </button>
                    )}
                  </div>
                </>
              )}
              {!textMode && !busy && files.length > 0 && (
                <MetadataOption
                  checked={removeMetadata}
                  files={files}
                  onChange={(enabled) => {
                    setRemoveMetadata(enabled)
                    setError('')
                  }}
                />
              )}
              {targets.length === 1 && !hasOffline && (
                <input
                  type="password"
                  placeholder="Receiver PIN, if requested"
                  aria-label="Receiver PIN"
                  disabled={busy}
                  autoComplete="off"
                  inputMode="numeric"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
              )}
              {hasOffline && pin && (
                <button onClick={() => setPin('')} disabled={busy}>
                  Remove PIN to queue
                </button>
              )}
              {hasOffline &&
                (textMode ? (
                  <p role="alert">Only files can be queued for an offline device.</p>
                ) : (
                  <label>
                    <input
                      type="checkbox"
                      checked={offline}
                      disabled={busy}
                      onChange={(e) => queue(e.target.checked)}
                    />
                    Queue an encrypted copy for up to 24 hours. Send once when the favorite returns.
                  </label>
                ))}
              <button
                className="primary send"
                disabled={
                  busy ||
                  !targets.length ||
                  targets.length !== selected.length ||
                  (hasOffline && (!offline || textMode || !!pin)) ||
                  (textMode ? !note || new Blob([note]).size > 48000 : !files.length)
                }
                onClick={send}
              >
                {targets.length
                  ? 'Send to ' + targets.length + (targets.length === 1 ? ' device' : ' devices')
                  : 'Choose a device'}
              </button>
              {busy && <button onClick={() => controller.current?.abort()}>Cancel transfer</button>}
              {waiting && <DeviceLink state="pairing" remote="laptop" />}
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
            {!!data.history?.length && (
              <section className="sheet">
                <h2>Activity</h2>
                {data.history.map((h, i) => (
                  <div className="event" key={i}>
                    <strong>
                      {h.Action} · {h.Device}
                    </strong>
                    <p>{h.Name}</p>
                  </div>
                ))}
                <button onClick={() => change('clear')}>Clear activity</button>
              </section>
            )}
          </div>
        </div>
      </section>
    </Shell>
  )
}
