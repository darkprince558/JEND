import { MetadataOption } from './MetadataOption'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  SlidersHorizontal,
  ArrowDown,
  ArrowUp,
  CirclePlus,
  FileUp,
  Link2,
  LogOut,
  MessageCirclePlus,
  Paperclip,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CodeField, CopyButton, Shell } from './Shell'
import { Attachment } from './Attachment'
import { RoomMessage } from './JendLink'
import { useRoom, makeRoom, parseInvite, type Invite } from './useRoom'
import { forgetRoom, readRoom, rememberRoom } from './roomReload'
import type { Entry } from './lib/pipe'
import './tunnel.css'
import { TunnelSettings } from './TunnelSettings'
import { tunnelDefaults } from './lib/tunnelPrefs'

function Sprite({ seed }: { seed: string }) {
  let n = 0
  for (const ch of seed) n = (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0
  const colors = [
    '#83d9ff',
    '#ffb676',
    '#a08cff',
    '#ff9eca',
    '#61e5bc',
    '#ffda6e',
    '#e2a5ff',
    '#9fd988',
  ]
  return (
    <svg viewBox="0 0 24 24" className="tn-sprite" aria-hidden="true" shapeRendering="crispEdges">
      <rect width="24" height="24" rx="8" fill={colors[n % 8]} />
      <path fill="white" opacity=".35" d="M3 3h18v2H3zM2 5h2v4H2z" />
      <path fill="#372361" opacity=".21" d="M2 17h2v2h16v-2h2v3h-2v2H4v-2H2z" />
      <g fill="#2d1d51">
        {n & 16 ? (
          <path d="M5 10h2V8h2v4H5zm10-2h2v2h2v2h-4z" />
        ) : (
          <path d="M6 8h3v5H6zm9 0h3v5h-3z" />
        )}
        {n & 32 ? <path d="M10 14h4v3h-4z" /> : <path d="M9 14h2v1h2v-1h2v2h-2v1h-2v-1H9z" />}
      </g>
      <path fill="#ee5883" opacity=".6" d="M4 14h4v2H4zm12 0h4v2h-4z" />
    </svg>
  )
}

function Portal({ chat = false }: { chat?: boolean }) {
  return (
    <div aria-hidden="true" className={'tn-art ' + (chat ? 'tn-friends' : 'tn-portal')}>
      <svg viewBox="0 0 180 84" fill="none" shapeRendering="crispEdges">
        {chat ? (
          <g stroke="#3c2062" strokeWidth="2.5">
            <path d="M58 4h60v4h4v28h-4v4H85v5h-5v5h-7V40H58v-4h-4V8h4z" fill="#8456ee" />
            <path stroke="white" strokeWidth="5" d="M73 22h6m6 0h6m6 0h6" />
          </g>
        ) : (
          <>
            <path
              d="M26 42h128"
              stroke="#a07aff"
              strokeWidth="3"
              strokeDasharray="4 6"
              className="tn-flight"
            />
            <g shapeRendering="geometricPrecision">
              {Array.from({ length: 7 }, (_, i) => (
                <ellipse
                  key={i}
                  cx={45 + i * 15}
                  cy="42"
                  rx={13 + Math.abs(i - 3) * 1.6}
                  ry={25 + Math.abs(i - 3) * 4}
                  stroke={i === 0 || i === 6 ? '#7044da' : '#b19aff'}
                  fill="#9e71ff"
                  fillOpacity=".14"
                  strokeWidth={i === 0 || i === 6 ? 3.5 : 1.5}
                />
              ))}
            </g>
            <g className="tn-packet" stroke="#351966" strokeWidth="3">
              <path d="M77 23h18l9 10v29H77z" fill="#fffbf3" />
              <path d="M94 23v12h10" fill="#ad83ff" />
              <path d="M82 42h17M82 49h11" stroke="#8853eb" />
            </g>
          </>
        )}
        <path
          fill="#9863ff"
          d="M16 8h3v5h5v3h-5v5h-3v-5h-5v-3h5zM163 57h3v5h5v3h-5v5h-3v-5h-5v-3h5zM150 7h4v4h-4zM29 72h4v4h-4z"
        />
      </svg>
      <Sprite seed="Juniper" />
      <Sprite seed="Fig" />
    </div>
  )
}

function InviteCard({ chat, code, expiresAt }: { chat: boolean; code: string; expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  if (expiresAt && seconds === 0)
    return <p role="status">Invites closed. Existing connections stay open.</p>
  const link = location.origin + (chat ? '/connect' : '/tunnel') + '#code=' + code
  const command = 'jend ' + (chat ? 'chat' : 'tunnel') + ' ' + code
  return (
    <div className="tn-invite">
      <QRCodeSVG size={144} value={link} marginSize={3} fgColor="#241643" title="Scan to join" />
      <div>
        <h2>Invite people</h2>
        <p>The host approves each guest. Share the link privately.</p>
        {!!expiresAt && (
          <small role="timer" className="tn-countdown">
            Invites close in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </small>
        )}
        <strong>{code}</strong>
        <div className="tn-copy">
          <CopyButton value={link} label="Copy link" link />
          <CopyButton value={code} label="Copy code" />
          <CopyButton value={command} label="Copy CLI" />
        </div>
        <details>
          <summary>Join from a terminal</summary>
          <code>{command}</code>
        </details>
      </div>
    </div>
  )
}

function Timeline({ entries, files = false }: { entries: Entry[]; files?: boolean }) {
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [unread, setUnread] = useState(false)
  function bottom() {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
    pinned.current = true
    setUnread(false)
  }
  const { id, peer, mine } = entries.at(-1) ?? {}
  useLayoutEffect(() => {
    const node = log.current
    if (!node || !id) return
    const following = mine || pinned.current
    function reveal() {
      if (!node?.clientHeight) return
      if (following) bottom()
      else setUnread(true)
    }
    if (node.clientHeight) {
      reveal()
      return
    }
    const obs = new ResizeObserver(reveal)
    obs.observe(node)
    return () => obs.disconnect()
  }, [id, peer, mine])
  return (
    <div className="tn-scroll">
      <div
        className="tn-timeline"
        ref={log}
        role="log"
        tabIndex={0}
        aria-label={files ? 'Transfers' : 'Conversation'}
        onScroll={(e) => {
          const n = e.currentTarget
          pinned.current = n.scrollHeight - n.scrollTop - n.clientHeight < 36
          if (pinned.current) setUnread(false)
        }}
      >
        {entries.length === 0 && (
          <div className="tn-blank">
            {files ? 'Files you send and receive will appear here.' : 'Say hello to the room.'}
          </div>
        )}
        {entries.map((e) => (
          <div
            key={e.peer + '/' + e.id + '/' + e.mine}
            className={'tn-line' + (e.mine ? ' tn-own' : '') + (e.name ? ' tn-file' : '')}
          >
            <div className="tn-from">
              {!e.mine && <Sprite seed={e.who} />}
              <bdi>{e.mine ? 'To ' + e.who : e.who}</bdi>
              {e.private && !e.mine && <span>Direct message</span>}
            </div>
            {e.name ? (
              <Attachment entry={e} />
            ) : (
              <>
                <RoomMessage text={e.text} />
                {e.state && <small>{e.state}</small>}
              </>
            )}
          </div>
        ))}
      </div>
      {unread && (
        <button className="secondary tn-more" onClick={bottom}>
          <ArrowDown />
          Latest
        </button>
      )}
    </div>
  )
}

type Props = { chat?: boolean; embedded?: boolean; initialCode?: string }
export default function Tunnel({ chat = false, embedded = false, initialCode }: Props) {
  const [invite, setInvite] = useState<Invite | undefined>(() =>
    initialCode ? undefined : readRoom(chat),
  )
  const [input, setInput] = useState(
    () => initialCode ?? (embedded ? '' : parseInvite(location.href, chat)),
  )
  const [prefs, setPrefs] = useState(tunnelDefaults)
  const [settings, setSettings] = useState(false)
  const [closed, setClosed] = useState(false)
  const [issue, setIssue] = useState('')
  const [removeMetadata, setRemoveMetadata] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const cleaning = useRef<AbortController | null>(null)
  const [target, setTarget] = useState('all')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const draft = drafts[target] ?? ''
  function setDraft(value: string) {
    setDrafts((previous) => ({ ...previous, [target]: value }))
  }
  const [drag, setDrag] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [previous, setPrevious] = useState(initialCode)
  if (previous !== initialCode) {
    setPrevious(initialCode)
    if (!invite) setInput(initialCode ?? '')
  }
  const fileInput = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const panel = useRef<HTMLElement>(null)
  const {
    peers,
    alias,
    entries,
    status,
    error,
    open,
    canInvite,
    expiresAt,
    send,
    offer,
    requests,
    pending,
    decide,
    reloadToken,
    capacity,
    configure,
  } = useRoom(invite, chat)
  useEffect(() => {
    if (!expiresAt || chat) return
    const timer = setTimeout(() => setClosed(true), Math.max(0, expiresAt - Date.now()))
    const sync = setTimeout(() => setClosed(expiresAt <= Date.now()), 0)
    return () => {
      clearTimeout(timer)
      clearTimeout(sync)
    }
  }, [expiresAt, chat])
  const settingsPanel = !chat && settings && (
    <TunnelSettings
      value={{ ...prefs, limit: invite ? capacity : prefs.limit }}
      host={!invite || (invite.create && open)}
      lobby={!invite}
      minimum={invite ? Math.max(2, peers.length + 1) : 2}
      closed={closed}
      close={() => setSettings(false)}
      apply={(next, action) => {
        setPrefs(next)
        if (action !== 'save' && invite?.create) {
          configure(next.limit, action === 'open' ? next.seconds : 0)
          setSharing(action === 'open')
        }
      }}
    />
  )
  const selected = peers.find((p) => p.id === target)
  const ready = target === 'all' ? peers.length > 0 : !!selected
  const to = target === 'all' ? 'Everyone' : (selected?.name ?? 'Recipient left')
  const files = entries.filter((e) => e.name)
  // If the destination changes while rebuilding a file, no attachment
  // should be offered to the replacement recipient or a newly joined peer.
  const recipients =
    target === 'all'
      ? peers
          .map((p) => p.id)
          .sort()
          .join(',')
      : selected?.id
  useLayoutEffect(() => () => cleaning.current?.abort(), [invite, target, recipients])
  const active =
    preparing ||
    files.some(
      (e) =>
        e.accept ||
        e.url ||
        ['Queued', 'Waiting for approval', 'Transferring'].includes(e.state ?? ''),
    )
  const waiting = !!invite && !entries.length && !peers.length
  const inviteVisible = !!invite && canInvite && (sharing || (waiting && invite.create))
  const title = chat ? 'Chat' : 'Tunnel'

  useEffect(() => {
    forgetRoom()
  }, [])
  useEffect(() => {
    if (!open || !invite || !peers.length) return
    function exiting(event: PageTransitionEvent) {
      if (
        event.persisted ||
        !invite ||
        !panel.current ||
        panel.current.closest('[hidden], [inert]')
      )
        return
      rememberRoom(
        chat,
        invite.code,
        peers.map((p) => p.id),
        expiresAt,
        reloadToken(),
      )
    }
    window.addEventListener('pagehide', exiting)
    return () => window.removeEventListener('pagehide', exiting)
  }, [chat, expiresAt, invite, open, peers, reloadToken])
  useEffect(() => {
    if (!active) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])
  useEffect(() => {
    if (embedded || invite) return
    function prefill() {
      const value = parseInvite(location.href, chat)
      if (value) setInput(value)
    }
    window.addEventListener('hashchange', prefill)
    return () => window.removeEventListener('hashchange', prefill)
  }, [invite, chat, embedded])
  useEffect(() => {
    if (!invite) return
    const prevent = (e: DragEvent) => {
      if (
        !panel.current ||
        panel.current.closest('[hidden], [inert]') ||
        !e.dataTransfer?.types.includes('Files')
      )
        return
      e.preventDefault()
      if (e.type === 'drop') setDrag(false)
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [invite])
  function start(create: boolean) {
    const code = create ? makeRoom() : parseInvite(input.trim(), chat)
    if (!code) {
      setIssue('Enter a ' + title + ' code or invite link.')
      return
    }
    if (!embedded && location.hash.startsWith('#code='))
      history.replaceState(null, '', location.pathname)
    setIssue('')
    setInput('')
    setClosed(false)
    setInvite({ create, code, limit: prefs.limit, seconds: prefs.seconds })
  }
  function leave() {
    cleaning.current?.abort()
    forgetRoom()
    setInvite(undefined)
    setTarget('all')
    setDrafts({})
    setIssue('')
    setSharing(false)
    setConfirm(false)
    setDrag(false)
  }
  async function attach(items: FileList | null) {
    if (!items?.length || cleaning.current) return
    if (!ready) {
      setIssue('Choose a connected recipient first.')
      return
    }
    let outgoing = Array.from(items)
    if (removeMetadata) {
      const job = new AbortController()
      cleaning.current = job
      setIssue('')
      setPreparing(true)
      try {
        const { cleanFiles } = await import('./lib/metadata')
        outgoing = await cleanFiles(outgoing, job.signal)
        if (job.signal.aborted) return
      } catch (error) {
        if (!job.signal.aborted)
          setIssue(error instanceof Error ? error.message : 'Could not remove metadata.')
        return
      } finally {
        cleaning.current = null
        setPreparing(false)
      }
    }
    if (!chat && prefs.cap && outgoing.some((f) => f.size > Number(prefs.cap) * 1048576)) {
      setIssue('A file exceeds your outgoing size limit. Adjust it in Tunnel settings.')
      return
    }
    if (
      !chat &&
      prefs.confirmGroup &&
      target === 'all' &&
      !window.confirm('Offer ' + outgoing.length + ' file(s) to everyone currently connected?')
    )
      return
    setIssue(
      offer(outgoing, target)
        ? ''
        : 'Some files could not be offered. Check their names and your connection.',
    )
  }
  function submit() {
    if (!draft.trim() || !ready) return
    if (!send(draft, target)) {
      setIssue('Could not send. Check the connection or try a shorter message.')
      return
    }
    setIssue('')
    setDraft('')
    field.current?.focus()
  }

  if (!invite)
    return (
      <Shell embedded={embedded}>
        <section className="window tn-lobby" aria-label={title}>
          <Portal chat={chat} />
          <div>
            <h1>{chat ? 'Private chat' : 'Open a tunnel'}</h1>
            <p>
              {chat
                ? 'Chat with up to 8 people. Everyone gets a new alias for this room.'
                : 'Drop files in either direction and chat across browsers and terminals. Connect up to 8 people.'}
            </p>
          </div>
          <button className="primary" onClick={() => start(true)}>
            {chat ? <MessageCirclePlus /> : <CirclePlus />}
            {chat ? 'Start chat' : 'Create tunnel'}
          </button>
          {!chat && (
            <button
              className="opt-toggle"
              aria-label="Tunnel settings"
              onClick={() => setSettings(true)}
            >
              <SlidersHorizontal /> Tunnel settings <span>Up to {prefs.limit} people</span>
            </button>
          )}
          {settingsPanel}
          <div className="tn-rule">or join</div>
          <form
            className="tn-join"
            onSubmit={(e) => {
              e.preventDefault()
              start(false)
            }}
          >
            <CodeField
              label={title + ' code'}
              invalid={!!issue}
              value={input}
              onChange={(s) => {
                setIssue('')
                setInput(parseInvite(s, chat) || s)
              }}
            />
            <button className="secondary" disabled={!input.trim()}>
              Join
            </button>
          </form>
          {issue && <p role="alert">{issue}</p>}
          <div className="tn-note">
            <ShieldCheck />
            The host approves each guest. A relay hides your IP from other participants. Messages
            and files can still identify you.
          </div>
        </section>
      </Shell>
    )

  return (
    <Shell embedded={embedded}>
      <section
        ref={panel}
        aria-label={title}
        className={'window tn-room' + (chat ? ' tn-chat' : '') + (waiting ? ' tn-wait' : '')}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            if (ready && !preparing) setDrag(true)
          }
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
            setDrag(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          attach(e.dataTransfer.files)
        }}
      >
        {settingsPanel}
        <header className="tn-head">
          <div>
            <h1>{chat ? 'Private chat' : 'Tunnel'}</h1>
            {!error && <small role="status">{status}</small>}
          </div>
          {!chat && (
            <button
              className="tn-settings-button"
              title="Tunnel settings"
              aria-label="Tunnel settings"
              onClick={() => setSettings(true)}
            >
              <SlidersHorizontal />
            </button>
          )}
          {canInvite && !(waiting && invite.create) && !closed && (
            <button
              className="secondary"
              aria-expanded={sharing}
              onClick={() => setSharing(!sharing)}
            >
              {sharing ? <X /> : <Link2 />}
              {sharing ? 'Hide' : 'Invite'}
            </button>
          )}
          <button
            className="plain"
            onClick={() => {
              cleaning.current?.abort()
              if (active) setConfirm(true)
              else leave()
            }}
          >
            <LogOut />
            Leave
          </button>
        </header>
        {!chat && open && closed && invite.create && (
          <div className="tn-reopen">
            <span>
              Invites closed · {peers.length + 1} of {capacity} people
            </span>
            <button
              className="secondary"
              onClick={() => {
                configure(capacity, prefs.seconds)
                setSharing(true)
              }}
            >
              Reopen invites
            </button>
          </div>
        )}
        {confirm && (
          <div role="alert" className="tn-confirm">
            Leaving stops transfers and clears unsaved files.
            <div>
              <button className="secondary" onClick={() => setConfirm(false)}>
                Stay
              </button>
              <button className="plain" onClick={leave}>
                Leave anyway
              </button>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {error && /relay|network|WebRTC|connect/i.test(error) && (
          <small>For a file or note up to 8 MiB, open <a href="/">Transfer</a> and choose Use HTTPS.</small>
        )}
        {open && requests.length > 0 && (
          <section className="tn-requests" aria-label="Join requests" aria-live="polite">
            <h2>Join requests</h2>
            <small>Confirm each alias with the person you invited before approving.</small>
            {requests.map((id) => {
              const guest = 'Guest-' + id.slice(0, 6)
              return (
                <div key={id}>
                  <Sprite seed={guest} />
                  <bdi>{guest}</bdi>
                  <button
                    className="secondary"
                    aria-label={'Deny ' + guest}
                    onClick={() => decide(id, false)}
                  >
                    Deny
                  </button>
                  <button
                    className="primary"
                    aria-label={'Approve ' + guest}
                    onClick={() => decide(id, true)}
                  >
                    Approve
                  </button>
                </div>
              )
            })}
          </section>
        )}
        {pending && (
          <p className="tn-pending">
            Tell the host your temporary alias over a trusted channel. You’ll connect once they
            approve.
          </p>
        )}
        {inviteVisible && !closed && (
          <InviteCard expiresAt={expiresAt} code={invite.code} chat={chat} />
        )}
        {waiting && !inviteVisible && !error && <Portal chat={chat} />}
        {alias && (
          <div className="tn-self">
            <Sprite seed={alias} />
            <span>
              You are <bdi>{alias}</bdi>
            </span>
            <span>
              <ShieldCheck />
              Relay only
            </span>
          </div>
        )}
        {!waiting && (
          <>
            <div className="tn-recipients" role="group" aria-label="Send messages and files to">
              <button aria-pressed={target === 'all'} onClick={() => setTarget('all')}>
                <Users />
                Everyone ({peers.length})
              </button>
              {peers.map((p) => (
                <button key={p.id} aria-pressed={target === p.id} onClick={() => setTarget(p.id)}>
                  <Sprite seed={p.name} />
                  <span>
                    <bdi>{p.name}</bdi>
                    <small>{p.route}</small>
                  </span>
                </button>
              ))}
            </div>
            {!ready && (
              <p role="status">
                {peers.length
                  ? 'Your recipient left. Choose another recipient above.'
                  : 'No one else is connected.'}
              </p>
            )}
            {preparing ? (
              <div className="row">
                <span role="status">Removing metadata…</span>
                <button className="plain" onClick={() => cleaning.current?.abort()}>
                  Cancel
                </button>
              </div>
            ) : (
              ready && (
                <MetadataOption
                  checked={removeMetadata}
                  onChange={(enabled) => {
                    setRemoveMetadata(enabled)
                    setIssue('')
                  }}
                />
              )
            )}
            <input
              type="file"
              hidden
              multiple
              ref={fileInput}
              onChange={(e) => {
                attach(e.currentTarget.files)
                e.currentTarget.value = ''
              }}
            />
            <div className="tn-body" data-compact={!chat && prefs.compact}>
              {!chat && (
                <section className="tn-lane">
                  <button
                    disabled={!ready || preparing}
                    className="tn-drop"
                    onClick={() => fileInput.current?.click()}
                  >
                    <Portal />
                    <span>Drop files or browse</span>
                    <small>To {to}</small>
                  </button>
                  <Timeline entries={files} files />
                </section>
              )}
              <section className="tn-lane">
                {!chat && <h2>Messages</h2>}
                <Timeline entries={chat ? entries : entries.filter((e) => !e.name)} />
                <form
                  className="tn-compose"
                  onSubmit={(e) => {
                    e.preventDefault()
                    submit()
                  }}
                >
                  <button
                    type="button"
                    disabled={!ready || preparing}
                    aria-label="Attach files"
                    className="plain"
                    onClick={() => fileInput.current?.click()}
                  >
                    <Paperclip />
                  </button>
                  <textarea
                    ref={field}
                    value={draft}
                    rows={1}
                    aria-label="Message"
                    placeholder={'Message ' + to}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        (chat || prefs.enter || e.metaKey || e.ctrlKey) &&
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault()
                        submit()
                      }
                    }}
                  />
                  <button
                    className="primary"
                    disabled={!ready || !draft.trim()}
                    aria-label="Send message"
                  >
                    <ArrowUp />
                  </button>
                </form>
              </section>
            </div>
            {issue && <p role="alert">{issue}</p>}
            {drag && (
              <div className="overlay">
                <FileUp />
                Drop to send to {to}
              </div>
            )}
          </>
        )}
      </section>
    </Shell>
  )
}
