import { MetadataOption } from '../../MetadataOption'
import { TextLinkIcon } from '../../TextLinkIcon'
import { useState, useEffect, useLayoutEffect, useRef, lazy } from 'react'
import { ArrowUp, Camera, Check, Download, FileText, LoaderCircle, Plus, X } from 'lucide-react'
import { Shell, CopyButton } from '../../Shell'
import { Parcel } from '../../Parcel'
import { ShareFile } from '../../ShareFile'
import { uploadIssue } from '../../uploadResult'
import { downloadBlob } from '../../downloadBlob'
import { saveIncoming } from '../../lib/incomingTransfer'
import './direct.css'

const Conversation = lazy(() => import('../../LegacyConnect'))

interface FileInfo {
  name: string
  size: number
  type: string
  hash?: string
}

function formatBytes(b: number) {
  if (b < 1024) return b + ' B'
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KiB'
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MiB'
  return (b / 1073741824).toFixed(2) + ' GiB'
}

function DirectUpload({ base, target }: { base: string; target: string }) {
  const [files, setFiles] = useState<File[]>([])
  const [removeMetadata, setRemoveMetadata] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const cleaning = useRef<AbortController | null>(null)
  useEffect(() => () => cleaning.current?.abort(), [base])
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<number>()
  const [sent, setSent] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)

  function append(list: FileList | null) {
    if (!list?.length) return
    setFiles([...files, ...list])
    setTyping(false)
    setError('')
  }

  function complete(issue: string | null) {
    setProgress(undefined)
    if (issue) {
      setError(issue)
      return
    }
    setSent(true)
    if (typing) setText('')
    else setFiles([])
  }

  async function upload() {
    if (!files.length || cleaning.current) return
    setError('')
    let outgoing = files
    if (removeMetadata) {
      const job = new AbortController()
      cleaning.current = job
      setPreparing(true)
      try {
        const { cleanFiles } = await import('../../lib/metadata')
        outgoing = await cleanFiles(files, job.signal)
        if (job.signal.aborted) return
      } catch (error) {
        if (!job.signal.aborted)
          setError(error instanceof Error ? error.message : 'Could not remove metadata.')
        return
      } finally {
        cleaning.current = null
        setPreparing(false)
      }
    }
    setProgress(0)
    const body = new FormData()
    outgoing.forEach((file) => body.append('files', file))
    const xhr = new XMLHttpRequest()
    xhr.open('POST', base + '/upload')
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) setProgress(Math.floor((100 * e.loaded) / e.total))
    }
    xhr.onload = () => {
      if (xhr.status === 200) {
        complete(uploadIssue(xhr.responseText, files.length))
        return
      }
      let reason = 'Upload failed. Check the other device before trying again.'
      try {
        const response = JSON.parse(xhr.responseText)
        if (typeof response?.error === 'string' && response.error) reason = response.error
      } catch {
        /* The server may return a plain HTTP error. */
      }
      complete(reason)
    }
    xhr.onerror = () => complete('Connection lost. Check which files arrived before trying again.')
    xhr.send(body)
  }

  async function sendText() {
    const body = JSON.stringify({ text })
    if (new Blob([body]).size > 1048576) {
      setError('This note is too large. Send it as a file instead.')
      return
    }
    setProgress(100)
    setError('')
    try {
      const response = await fetch(base + '/upload-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      if (response.status === 403) return complete('The recipient declined the text.')
      if (!response.ok || (await response.json()).ok !== true) throw Error()
      complete(null)
    } catch {
      complete('Could not confirm delivery. Check the other device before trying again.')
    }
  }

  if (preparing)
    return (
      <div className="stack center">
        <LoaderCircle className="spin" />
        <p role="status">Removing metadata…</p>
        <button className="secondary" onClick={() => cleaning.current?.abort()}>
          Cancel
        </button>
      </div>
    )
  if (sent)
    return (
      <div className="stack center">
        <Check className="success" />
        <h1 role="status">Sent to {target}</h1>
        <button
          className="primary"
          onClick={() => {
            setSent(false)
            setTyping(false)
          }}
        >
          Send another
        </button>
      </div>
    )
  if (progress !== undefined)
    return (
      <div className="stack center">
        <h1 role="status">
          {progress === 100 ? 'Waiting for ' + target : 'Sending · ' + progress + '%'}
        </h1>
        {progress === 100 ? (
          <p>Check the approval prompt on the computer.</p>
        ) : (
          <progress aria-label="Upload" max={100} value={progress} />
        )}
      </div>
    )

  return (
    <div
      className="stack"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        append(e.dataTransfer.files)
      }}
    >
      <h1>Send to {target}</h1>
      <input
        type="file"
        hidden
        multiple
        ref={picker}
        onChange={(e) => {
          append(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        type="file"
        hidden
        capture="environment"
        accept="image/*,video/*"
        ref={camera}
        onChange={(e) => {
          append(e.target.files)
          e.target.value = ''
        }}
      />
      {typing ? (
        <>
          <textarea
            autoFocus
            placeholder="Type or paste text or a link…"
            aria-label="Text to send"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setError('')
            }}
          />
          <button className="primary" disabled={!text.trim()} onClick={sendText}>
            Send text <ArrowUp />
          </button>
          <button
            className="plain"
            onClick={() => {
              setTyping(false)
              setError('')
            }}
          >
            Back to files
          </button>
        </>
      ) : (
        <>
          {files.length ? (
            <ul className="queue">
              {files.map((f, i) => (
                <li key={i}>
                  <FileText />
                  <span>{f.name}</span>
                  <small>{formatBytes(f.size)}</small>
                  <button
                    aria-label={'Remove ' + f.name}
                    onClick={() => {
                      setFiles(files.filter((_, n) => n !== i))
                      setError('')
                    }}
                  >
                    <X />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <button className="dropzone" onClick={() => picker.current?.click()}>
              <Parcel />
              <span className="headline">Choose files</span>
            </button>
          )}
          <div className="actions">
            {files.length > 0 && (
              <button className="secondary" onClick={() => picker.current?.click()}>
                <Plus /> Add files
              </button>
            )}
            <button className="secondary" onClick={() => camera.current?.click()}>
              <Camera />
              Camera
            </button>
            {!files.length && (
              <button
                className="secondary"
                onClick={() => {
                  setTyping(true)
                  setError('')
                }}
              >
                <TextLinkIcon />
                {text ? 'Edit text' : 'Text'}
              </button>
            )}
          </div>
          {files.length > 0 && (
            <MetadataOption
              checked={removeMetadata}
              files={files}
              onChange={(enabled) => {
                setRemoveMetadata(enabled)
                setError('')
              }}
            />
          )}
          {files.length > 0 && (
            <button className="primary" onClick={upload}>
              {files.length === 1 ? 'Send file' : 'Send ' + files.length + ' files'} <ArrowUp />
            </button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

function DirectDownload({ base, file, target }: { base: string; file: FileInfo; target: string }) {
  const [saved, setSaved] = useState<Blob>()
  const [expired, setExpired] = useState(false)
  const [note, setNote] = useState<string>()
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  async function download() {
    setError('')
    setProgress(0)
    try {
      const response = await fetch(base + '/download')
      if (response.status === 410) {
        setExpired(true)
        return
      }
      const blob = await downloadBlob(response, file.size, setProgress)
      if (file.type === 'text' && file.size <= 1048576) setNote(await blob.text())
      saveIncoming({ blob, name: file.name })
      setSaved(blob)
    } catch {
      setError('Download interrupted. Check your connection and try again.')
    } finally {
      setProgress(undefined)
    }
  }
  return (
    <div className="stack center">
      {saved ? (
        <>
          <Check className="success" />
          <h1 role="status">Received from {target}</h1>
        </>
      ) : (
        <h1>From {target}</h1>
      )}
      <div className="qr-file">
        <strong>{file.name}</strong>
        <small>{formatBytes(file.size)}</small>
        {file.hash && (
          <details>
            <summary>SHA-256</summary>
            <code>{file.hash}</code>
          </details>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {expired ? (
        <p role="alert">This link has expired. Ask for a new QR code.</p>
      ) : saved ? (
        <>
          {note !== undefined && (
            <>
              <pre>{note}</pre>
              <CopyButton value={note} label="Copy text" />
            </>
          )}
          <button
            className="secondary"
            onClick={() => saveIncoming({ name: file.name, blob: saved })}
          >
            <Download /> Save again
          </button>
          <ShareFile blob={saved} name={file.name} />
        </>
      ) : progress !== undefined ? (
        <>
          <p role="status">Receiving · {progress}%</p>
          <progress aria-label="Download" max={100} value={progress} />
        </>
      ) : (
        <button className="primary" onClick={download}>
          <Download />
          {file.type === 'text' ? 'Save text' : 'Save file'}
        </button>
      )}
    </div>
  )
}

function LocalTransfer({ base, receive }: { base: string; receive: boolean }) {
  const [info, setInfo] = useState<{ target: string; file?: FileInfo }>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const request = new AbortController()
    const timeout = window.setTimeout(() => {
      request.abort()
      setError(true)
    }, 10000)
    fetch(base + '/info', { signal: request.signal, cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw Error()
        return response.json()
      })
      .then((data) => {
        if (request.signal.aborted) return
        const target =
          typeof data?.target === 'string' && data.target ? data.target : 'the computer'
        if (receive) {
          if (
            typeof data.name !== 'string' ||
            !data.name ||
            !Number.isSafeInteger(data.size) ||
            data.size < 0
          )
            throw Error()
          setInfo({
            target,
            file: {
              name: data.name,
              size: data.size,
              type: data.type,
              hash: typeof data.hash === 'string' ? data.hash : undefined,
            },
          })
        } else {
          setInfo({ target })
        }
      })
      .catch(() => {
        if (!request.signal.aborted) setError(true)
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      window.clearTimeout(timeout)
      request.abort()
    }
  }, [base, receive])

  return (
    <section className="window">
      {error ? (
        <p role="alert">Can’t reach the computer. Check Wi-Fi and scan a fresh QR code.</p>
      ) : !info ? (
        <div className="stack center">
          <LoaderCircle className="spin" />
          <p role="status">Connecting…</p>
        </div>
      ) : info.file ? (
        <DirectDownload base={base} target={info.target} file={info.file} />
      ) : (
        <DirectUpload base={base} target={info.target} />
      )}
    </section>
  )
}

// Local QR servers provide their own /info, /upload and /download endpoints.
// The hosted site cannot use those URLs, or join an old MQTT chat over WSS.
function RetiredLink({ direction }: { direction: string }) {
  useLayoutEffect(() => {
    history.replaceState(null, '', '/qr-help')
  }, [])
  const chat = direction === 'c'
  const download = direction === 'd'
  return (
    <Shell direct>
      <section className="window stack center">
        <h1>{chat ? 'This chat link has expired' : 'Use a fresh transfer link'}</h1>
        <p>
          {chat
            ? 'Start a new chat and share the invite privately.'
            : 'For local transfers, scan the QR on the computer again. To use JEND online, start a new transfer.'}
        </p>
        <a className="primary" href={chat ? '/connect' : download ? '/receive' : '/'}>
          {chat ? 'Open Chat' : download ? 'Open Receive' : 'Send files or text'}
        </a>
      </section>
    </Shell>
  )
}

export function CleanMobileApp() {
  const [consent, setConsent] = useState(false)
  const [, direction, token] = location.pathname.split('/')
  const [retired] = useState(() =>
    ['jend.app', 'www.jend.app'].includes(location.hostname) || location.hostname.endsWith('.vercel.app')
      ? direction
      : '',
  )
  if (retired) return <RetiredLink direction={retired} />
  return (
    <Shell direct>
      {!token ? (
        <section className="window">
          <p role="alert">Scan a fresh JEND QR code.</p>
        </section>
      ) : direction === 'c' ? (
        consent ? (
          <Conversation code={token} initiator={false} />
        ) : (
          <section className="window">
            <h1>Legacy CLI connection</h1>
            <p>
              This older link may expose your IP address to the other device. Only continue with
              someone you trust. For relay-only group chat, create a new invite in Chat.
            </p>
            <a href="/connect">Open Chat</a>
            <button className="secondary" onClick={() => setConsent(true)}>
              Continue with legacy connection
            </button>
          </section>
        )
      ) : (
        <LocalTransfer base={'/' + direction + '/' + token} receive={direction === 'd'} />
      )}
    </Shell>
  )
}
