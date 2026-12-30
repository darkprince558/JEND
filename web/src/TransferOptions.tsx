import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import { archiveName, MAX_BATCH, renameSelection, type BundleOptions } from './lib/bundle'
import { byteLimit, defaults, type Policy } from './lib/transferOptions'
import { original, photoName, type PhotoSettings } from './lib/convertPhoto'
import { isPhoto } from './capture/Photo'
import { fileSize } from './lib/diskTransfer'
import './transferOptions.css'

type Props = {
  mode: 'send' | 'receive' | 'save'
  policy: Policy
  files: File[]
  pack: BundleOptions
  photo: PhotoSettings
  apply: (policy: Policy, files: File[], pack: BundleOptions, photo: PhotoSettings) => void
}

const routes = { auto: 'Automatic', direct: 'Direct only', relay: 'Relay only' }
const descriptions = {
  auto: 'Connect directly when possible. A direct peer can see your network address.',
  direct: 'Skip relays. Both devices must be able to connect directly.',
  relay: 'Use a relay for your side or stop. Requires a working relay. Up to 512 MiB.',
}
const forcedRelay = import.meta.env.VITE_RELAY_ONLY === 'true'

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="opt-row">
      <span>{title}</span>
      {children}
    </label>
  )
}

function summary({ mode, policy: p, pack, photo, files }: Props) {
  if (mode === 'save') return 'Edit a copy'
  const parts = []
  if (mode === 'send') {
    if (p.shares > 1) parts.push(p.shares + ' shares')
    if (p.expires !== defaults.expires) parts.push(p.expires + 's')
    if (p.words) parts.push('Words')
    if (files.length && photo.format !== 'original') parts.push(photo.format.toUpperCase())
    if (files.length && (pack.zip || pack.name || pack.level !== undefined)) parts.push('ZIP')
  } else {
    if (p.accept !== 'all') parts.push(p.accept === 'text' ? 'Text only' : 'Files only')
    if (!p.preview && p.accept !== 'text') parts.push('No preview')
  }
  if (p.limit) parts.push(p.limit + ' MiB')
  if (p.route !== 'auto' || forcedRelay) parts.push(routes[forcedRelay ? 'relay' : p.route])
  if (p.timeout !== defaults.timeout) parts.push(p.timeout + 's timeout')
  return parts.join(' · ')
}

export function TransferOptions(props: Props) {
  const [open, setOpen] = useState(false)
  const details = summary(props)
  return (
    <>
      <button
        type="button"
        className="opt-toggle"
        aria-haspopup="dialog"
        aria-label={props.mode === 'save' ? 'Save options' : 'Transfer options'}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal />
        {props.mode === 'save' ? 'Save options' : 'Options'}
        <span className={details ? 'changed' : ''}>
          {details || (props.mode === 'send' ? 'One share' : 'Files & text')}
        </span>
        <ChevronRight />
      </button>
      {open && <Settings {...props} close={() => setOpen(false)} />}
    </>
  )
}

function Settings({
  mode,
  policy,
  files,
  pack,
  photo,
  apply,
  close,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [p, set] = useState(policy)
  const [zip, setZip] = useState(pack)
  const [image, setImage] = useState(photo)
  const [error, setError] = useState('')
  const saving = mode === 'save'
  const [fileTab, showFiles] = useState(saving)
  const batch = files.length > 1 || !!files[0]?.webkitRelativePath
  const single = files.length === 1 && !batch
  const canConvert = single && isPhoto(files[0])
  const [name, rename] = useState(single ? files[0].name : '')
  const title = saving ? 'Save options' : mode === 'send' ? 'Send options' : 'Receive options'
  const route = forcedRelay ? 'relay' : p.route
  const zipped = batch || zip.zip
  const supportedZip = batch || (single && files[0].size <= MAX_BATCH)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function submit() {
    try {
      try {
        byteLimit(p.limit)
      } catch (e) {
        showFiles(false)
        throw e
      }
      const next =
        single && name !== files[0].name ? renameSelection(files, files[0].name, name) : files
      if (zipped) archiveName(next, zip)
      apply(p, next, zip, image)
      close()
    } catch (e) {
      if (files.length && e instanceof Error && !e.message.includes('MiB')) showFiles(true)
      setError(e instanceof Error ? e.message : 'Check the options.')
    }
  }
  return (
    <dialog
      ref={dialog}
      className="opt-dialog"
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          submit()
        }}
        onChange={() => setError('')}
      >
        <header>
          <SlidersHorizontal />
          <h2>{title}</h2>
          <button type="button" aria-label="Close options" onClick={close}>
            <X />
          </button>
        </header>
        {mode === 'send' && !!files.length && (
          <div className="opt-tabs">
            <button type="button" aria-pressed={!fileTab} onClick={() => showFiles(false)}>
              Sharing
            </button>
            <button type="button" aria-pressed={fileTab} onClick={() => showFiles(true)}>
              File options
            </button>
          </div>
        )}
        <div className="opt-body" key={String(fileTab)}>
          {!fileTab ? (
            <>
              {mode === 'send' ? (
                <>
                  <Row title="Share limit">
                    <select
                      value={p.shares}
                      onChange={(e) => set({ ...p, shares: +e.target.value })}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                        <option key={n} value={n}>
                          {n} {n === 1 ? 'recipient' : 'recipients'}
                        </option>
                      ))}
                    </select>
                  </Row>
                  <small>One new code per person. You choose when to share again.</small>
                  <Row title="Code expires">
                    <select
                      value={p.expires}
                      onChange={(e) => set({ ...p, expires: +e.target.value })}
                    >
                      <option value="30">30 seconds</option>
                      <option value="60">1 minute</option>
                      <option value="120">2 minutes</option>
                      <option value="240">4 minutes</option>
                    </select>
                  </Row>
                  <Row title="Code style">
                    <select
                      value={p.words ? 'words' : 'short'}
                      onChange={(e) => set({ ...p, words: e.target.value === 'words' })}
                    >
                      <option value="short">6 characters</option>
                      <option value="words">3 words</option>
                    </select>
                  </Row>
                </>
              ) : (
                <>
                  <Row title="Accept">
                    <select
                      value={p.accept}
                      onChange={(e) => set({ ...p, accept: e.target.value as Policy['accept'] })}
                    >
                      <option value="all">Files &amp; text</option>
                      <option value="files">Files only</option>
                      <option value="text">Text only</option>
                    </select>
                  </Row>
                  {p.accept !== 'text' && (
                    <Row title="Show photo previews">
                      <input
                        type="checkbox"
                        checked={p.preview}
                        onChange={(e) => set({ ...p, preview: e.target.checked })}
                      />
                    </Row>
                  )}
                  <small>These settings apply to transfer codes. Phone pairing is separate.</small>
                </>
              )}
              <Row title="Size limit">
                <span className="opt-size">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    placeholder="No cap"
                    value={p.limit}
                    onChange={(e) => set({ ...p, limit: e.target.value })}
                  />{' '}
                  MiB
                </span>
              </Row>
              <small>
                {mode === 'send'
                  ? 'Checked after conversion and compression.'
                  : 'Larger items are declined before saving.'}{' '}
                Browser limits still apply.
              </small>
              <Row title="Connection">
                <select
                  value={route}
                  disabled={forcedRelay}
                  onChange={(e) => set({ ...p, route: e.target.value as Policy['route'] })}
                >
                  {Object.entries(routes).map(([v, t]) => (
                    <option value={v} key={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </Row>
              <small>{descriptions[route]}</small>
              <Row title="Connect timeout">
                <select value={p.timeout} onChange={(e) => set({ ...p, timeout: +e.target.value })}>
                  {[10, 15, 30, 60].map((n) => (
                    <option key={n} value={n}>
                      {n} seconds
                    </option>
                  ))}
                </select>
              </Row>
            </>
          ) : (
            <>
              {single && (
                <>
                  <div className="opt-source">
                    {files[0].name} · {fileSize(files[0].size)}
                  </div>
                  <label className="opt-name">
                    File name
                    <input
                      type="text"
                      value={name}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => rename(e.target.value)}
                    />
                  </label>
                </>
              )}
              {canConvert && (
                <>
                  <Row title="Convert photo">
                    <select
                      value={image.format}
                      onChange={(e) =>
                        setImage({ ...image, format: e.target.value as PhotoSettings['format'] })
                      }
                    >
                      <option value="original">Original</option>
                      <option value="jpeg">JPEG</option>
                      <option value="png">PNG</option>
                      <option value="webp">WebP</option>
                    </select>
                  </Row>
                  {image.format !== 'original' && (
                    <>
                      <Row title="Longest edge">
                        <select
                          value={image.edge}
                          onChange={(e) => setImage({ ...image, edge: +e.target.value })}
                        >
                          <option value="0">Original size</option>
                          {[4096, 2048, 1280, 640].map((n) => (
                            <option key={n} value={n}>
                              {n} px
                            </option>
                          ))}
                        </select>
                      </Row>
                      {image.format !== 'png' && (
                        <Row title={'Quality · ' + image.quality + '%'}>
                          <input
                            aria-label="Image quality"
                            type="range"
                            min="30"
                            max="100"
                            step="5"
                            value={image.quality}
                            onChange={(e) => setImage({ ...image, quality: +e.target.value })}
                          />
                        </Row>
                      )}
                      <small>
                        {photoName(name, image.format)} · Still image only.{' '}
                        {image.format === 'jpeg' && 'Transparency becomes white.'}
                      </small>
                    </>
                  )}
                </>
              )}
              {!batch && supportedZip && (
                <Row title="Pack as ZIP">
                  <input
                    type="checkbox"
                    checked={!!zip.zip}
                    onChange={(e) => setZip(e.target.checked ? { ...zip, zip: true } : {})}
                  />
                </Row>
              )}
              {zipped && (
                <>
                  <label className="opt-name">
                    ZIP name
                    <input
                      type="text"
                      autoComplete="off"
                      placeholder={archiveName(files, { zip: true })}
                      value={zip.name ?? ''}
                      onChange={(e) => setZip({ ...zip, name: e.target.value || undefined })}
                    />
                  </label>
                  <Row title="Compression">
                    <select
                      value={zip.level ?? 6}
                      onChange={(e) =>
                        setZip({ ...zip, level: +e.target.value as BundleOptions['level'] })
                      }
                    >
                      <option value="0">Store only</option>
                      <option value="1">Fast</option>
                      <option value="6">Balanced</option>
                      <option value="9">Maximum</option>
                    </select>
                  </Row>
                </>
              )}
              {!supportedZip && <small>ZIP is available for files up to 128 MiB.</small>}
              <small>
                Edits stay on this device until you {saving ? 'save or share' : 'send'}. Your
                original stays unchanged.
              </small>
            </>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button
            type="button"
            className="plain"
            onClick={() => {
              setError('')
              if (fileTab) {
                setImage(original)
                setZip({})
                rename(single ? files[0].name : '')
              } else set(defaults)
            }}
          >
            <RotateCcw />
            Reset
          </button>
          <button className="primary">
            <Check />
            {saving ? 'Prepare copy' : 'Apply'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
