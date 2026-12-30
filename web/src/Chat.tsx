import { Parcel } from './Parcel'
import './drop.css'
import { DeviceLink } from './DeviceLink'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ChevronDown,
  Download,
  LoaderCircle,
  MessageCirclePlus,
  Paperclip,
  X,
} from 'lucide-react'
import { CodeField, Pair, Shell } from './Shell'
import { makeWebCode, makeWordRoom, roomInput } from './lib/transferCode'
import { fileSize } from './lib/diskTransfer'
import { useWebRTCConnect } from './useWebRTCConnect'
import './chat.css'

const parse = (value: string) => roomInput(value, '/connect', location.origin)

type Invite = { code: string; initiator: boolean }

export default function Chat({
  embedded = false,
  initialCode,
}: {
  embedded?: boolean
  initialCode?: string
}) {
  const [invite, setInvite] = useState<Invite>()
  const [linkCode, setLinkCode] = useState(() => (embedded ? '' : parse(location.href)))
  useEffect(() => {
    if (embedded) return
    // Opening another invite on the same page only changes the URL fragment.
    function prefillLink() {
      const code = parse(location.href)
      if (code) setLinkCode(code)
    }
    window.addEventListener('hashchange', prefillLink)
    return () => window.removeEventListener('hashchange', prefillLink)
  }, [embedded])
  function leave() {
    setInvite(undefined)
  }
  return (
    <Shell embedded={embedded}>
      {invite ? (
        <Conversation {...invite} onLeave={leave} />
      ) : (
        <Lobby
          initialCode={embedded ? initialCode : linkCode}
          embedded={embedded}
          onInvite={(next) => {
            if (linkCode) {
              if (location.pathname === '/connect') history.replaceState(null, '', '/connect')
              setLinkCode('')
            }
            setInvite(next)
          }}
        />
      )}
    </Shell>
  )
}

function Lobby({
  initialCode,
  embedded,
  onInvite,
}: {
  initialCode?: string
  embedded: boolean
  onInvite: (next: Invite) => void
}) {
  const [input, setInput] = useState(initialCode ?? '')
  const [error, setError] = useState('')
  const [words, setWords] = useState(false)
  // Terminal commands can prefill a new invite. Switching panels should keep a draft.
  const [previous, setPrevious] = useState(initialCode)
  if (previous !== initialCode) {
    setPrevious(initialCode)
    if (initialCode) {
      setInput(initialCode)
      setError('')
    }
  }
  return (
    <section className="window lobby" aria-label="Chat">
      {(!initialCode || embedded || !input) && (
        <>
          <div className="actions start">
            <button
              className="primary"
              onClick={() =>
                onInvite({ code: words ? makeWordRoom() : makeWebCode(), initiator: true })
              }
            >
              <MessageCirclePlus />
              Start chat
            </button>
            <label title="Invite format">
              <select
                aria-label="Invite format"
                value={words ? 'words' : 'code'}
                onChange={(e) => setWords(e.target.value === 'words')}
              >
                <option value="code">6 characters</option>
                <option value="words">3 words</option>
              </select>
              <ChevronDown />
            </label>
          </div>
          <div className="divider">or join</div>
        </>
      )}
      <form
        className="join"
        onSubmit={(e) => {
          e.preventDefault()
          const code = parse(input)
          if (!code) {
            setError('Enter a chat code or invite link.')
            return
          }
          onInvite({ code, initiator: false })
        }}
      >
        <CodeField
          label="Chat code"
          value={input}
          invalid={!!error}
          onChange={(v) => {
            setInput(parse(v) || v)
            setError('')
          }}
        />
        <button className="primary" disabled={!input.trim()}>
          Join
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

function focusMessage(field: HTMLTextAreaElement | null) {
  if (field && !field.closest('[hidden]')) field.focus({ preventScroll: true })
}

export function Conversation({
  code,
  initiator,
  onLeave,
}: {
  code: string
  initiator: boolean
  onLeave?: () => void
}) {
  const { messages, status, sendFile, sendText, sending } = useWebRTCConnect(
    code,
    initiator,
    onLeave ? 'chat' : undefined,
  )
  const [message, setMessage] = useState('')
  const [drag, setDrag] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const connected = status === 'connected'
  const waiting = status === 'starting' || status === 'connecting' || status === 'pairing'
  useEffect(() => {
    const log = feed.current
    if (!log) return
    function showLatest() {
      if (log) log.scrollTop = log.scrollHeight
    }
    if (!log.closest('[hidden]')) return showLatest()
    // A hidden log has no scroll height. Wait until just that panel is visible.
    const observer = new ResizeObserver(() => {
      if (!log.clientHeight) return
      observer.disconnect()
      showLatest()
    })
    observer.observe(log)
    return () => observer.disconnect()
  }, [messages])
  useEffect(() => {
    if (!connected) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [connected])
  async function attach(files: FileList | null) {
    if (!files?.length || !connected) return
    if (files.length > 1) {
      setError('Attach one file at a time.')
      return
    }
    setError('')
    await sendFile(files[0])
  }
  function submit() {
    if (!message.trim() || !connected) return
    if (!sendText(message)) {
      setError('Send longer messages as a file.')
      return
    }
    setMessage('')
    setError('')
  }
  const close = onLeave && (
    <button className="plain" onClick={onLeave} aria-label="Leave chat" title="Leave chat">
      <X />
    </button>
  )
  if (waiting)
    return (
      <section className="window center">
        {initiator && status === 'connecting' ? (
          <>
            <div className="row">
              <h1>Invite someone to chat</h1>
              {close}
            </div>
            <Pair code={code} chat>
              <small>Scan or share privately</small>
            </Pair>
          </>
        ) : (
          <>
            <DeviceLink state="pairing" />
            <h1 role="status">
              {status === 'pairing'
                ? 'Connecting…'
                : initiator
                  ? 'Creating invite…'
                  : 'Joining chat…'}
            </h1>
            {onLeave && (
              <button className="plain" onClick={onLeave}>
                Cancel
              </button>
            )}
          </>
        )}
      </section>
    )
  return (
    <section
      className={'window conversation' + (drag ? ' dragging' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (connected && e.dataTransfer.types.includes('Files')) setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        void attach(e.dataTransfer.files)
      }}
    >
      <div className="row">
        <h1 role="status">
          {connected && <DeviceLink state="connected" />}
          {connected ? 'Connected' : status === 'error' ? 'Chat unavailable' : 'Chat ended'}
        </h1>
        {connected && close}
      </div>
      <div ref={feed} role="log" className={connected ? 'feed' : 'feed ended'}>
        {messages.map((m) =>
          m.sender === 'System' ? (
            <p key={m.id}>{m.content}</p>
          ) : (
            <div className={m.sender === 'You' ? 'mine' : 'theirs'} key={m.id}>
              <span className="sr-only">{m.sender}</span>
              {m.isFile ? (
                m.sender === 'You' ? (
                  <>
                    <bdi>{m.fileName}</bdi>
                    <small>
                      {fileSize(m.fileSize ?? 0)} · {m.delivery}
                    </small>
                  </>
                ) : (
                  <a download={m.fileName} href={m.content}>
                    <Download />
                    <bdi>{m.fileName}</bdi>
                  </a>
                )
              ) : (
                m.content
              )}
            </div>
          ),
        )}
      </div>
      {connected && error && <p role="alert">{error}</p>}
      {connected ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <input
            hidden
            type="file"
            ref={input}
            onChange={(e) => {
              void attach(e.target.files)
              e.target.value = ''
            }}
          />
          <button
            className="plain"
            type="button"
            aria-label="Attach file"
            title="Attach file"
            disabled={sending}
            onClick={() => input.current?.click()}
          >
            {sending ? <LoaderCircle className="spin" /> : <Paperclip />}
          </button>
          <textarea
            ref={focusMessage}
            rows={1}
            placeholder="Message"
            aria-label="Message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <button
            className="primary"
            aria-label="Send message"
            title="Send message"
            disabled={!message.trim()}
          >
            <ArrowUp />
          </button>
        </form>
      ) : (
        onLeave && (
          <button className="primary" onClick={onLeave}>
            Back to chat
          </button>
        )
      )}
      {drag && (
        <div className="overlay drop-target" role="status">
          <Parcel />
          Drop to send
        </div>
      )}
    </section>
  )
}
