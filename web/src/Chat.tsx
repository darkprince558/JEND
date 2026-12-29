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
import { useWebRTCConnect } from './useWebRTCConnect'
import './chat.css'

const parse = (value: string) => roomInput(value, '/connect', location.origin)

export default function Chat() {
  const [invite, setInvite] = useState<{ code: string; initiator: boolean }>()
  const [input, setInput] = useState(() => parse(location.href))
  const [error, setError] = useState('')
  const [words, setWords] = useState(false)
  function leave() {
    setInvite(undefined)
    setInput('')
    history.replaceState(null, '', '/connect')
  }
  return (
    <Shell>
      {invite ? (
        <Conversation {...invite} onLeave={leave} />
      ) : (
        <section className="window lobby" aria-label="Chat">
          {!parse(location.href) && (
            <>
              <div className="actions start">
                <button
                  className="primary"
                  onClick={() =>
                    setInvite({ code: words ? makeWordRoom() : makeWebCode(), initiator: true })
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
              setInvite({ code, initiator: false })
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
      )}
    </Shell>
  )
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
  const { messages, status, sendFile, sendText } = useWebRTCConnect(
    code,
    initiator,
    onLeave ? 'chat' : undefined,
  )
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [drag, setDrag] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const connected = status === 'connected'
  const waiting = !connected && status !== 'error' && !messages.length
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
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
    if (!files?.length || sending || !connected) return
    if (files.length > 1) {
      setError('Attach one file at a time.')
      return
    }
    setError('')
    setSending(true)
    try {
      await sendFile(files[0])
    } finally {
      setSending(false)
    }
  }
  function submit() {
    if (!message.trim() || !connected) return
    if (new Blob([message]).size > 48000) {
      setError('Send longer messages as a file.')
      return
    }
    sendText(message)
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
        {initiator ? (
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
            <LoaderCircle className="spin" />
            <h1 role="status">Joining chat…</h1>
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
      className="window conversation"
      onDragOver={(e) => {
        e.preventDefault()
        if (connected) setDrag(true)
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
                  m.fileName
                ) : (
                  <a download={m.fileName} href={m.content}>
                    <Download />
                    {m.fileName}
                  </a>
                )
              ) : (
                m.content
              )}
            </div>
          ),
        )}
      </div>
      {error && <p role="alert">{error}</p>}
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
            autoFocus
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
      {drag && <div className="overlay">Drop to send</div>}
    </section>
  )
}
