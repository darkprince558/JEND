import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  RotateCcw,
  SlidersHorizontal,
  X,
  Plus,
  Minus,
  Clock3,
  Users,
  KeyRound,
  HardDrive,
  Network,
  ShieldCheck,
  Timer,
  Eye,
  Files,
} from 'lucide-react'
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

function Choices({
  title,
  icon,
  selected,
  values,
  change,
  locked,
}: {
  title: string
  icon: ReactNode
  selected: string
  values: Record<string, string>
  change: (value: string) => void
  locked?: boolean
}) {
  return (
    <div className="opt-choice" role="group" aria-label={title}>
      <div className="opt-caption">
        {icon}
        {title}
      </div>
      <div className="opt-pills">
        {Object.entries(values).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === selected}
            disabled={locked && key !== selected}
            onClick={() => change(key)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

function summary({ mode, policy: p, pack, photo, files }: Props) {
  if (mode === 'save') return 'Edit a copy'
  const parts = []
  if (mode === 'send') {
    if (p.shares > 1) parts.push(p.shares + ' shares')
    if (p.expires !== defaults.expires) parts.push(p.expires + 's')
    if (p.codeStyle === 'words') parts.push('Words')
    if (p.codeStyle === 'secure') parts.push('High security')
    else if (p.requireApproval) parts.push('Approval')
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
  const [section, show] = useState(saving ? 'files' : 'main')
  const fileTab = section === 'files'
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
    el.focus()
    return () => el.close()
  }, [])
  function submit() {
    try {
      byteLimit(p.limit)
    } catch {
      show('main')
      setError('Enter a positive size in MiB or leave the limit blank.')
      return
    }
    try {
      const next =
        single && name !== files[0].name ? renameSelection(files, files[0].name, name) : files
      if (zipped) archiveName(next, zip)
      apply(p, next, zip, image)
      close()
    } catch (e) {
      if (files.length) show('files')
      setError(e instanceof Error ? e.message : 'Check the options.')
    }
  }
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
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
          <span className="opt-icon">
            <SlidersHorizontal />
          </span>
          <h2>{title}</h2>
          <button type="button" aria-label="Close options" onClick={close}>
            <X />
          </button>
        </header>
        {!saving && (
          <div className="opt-tabs">
            <button type="button" aria-pressed={section === 'main'} onClick={() => show('main')}>
              {mode === 'send' ? 'Sharing' : 'Receiving'}
            </button>
            {mode === 'send' && !!files.length && (
              <button
                type="button"
                aria-label="File options"
                aria-pressed={fileTab}
                onClick={() => show('files')}
              >
                Files
              </button>
            )}
            <button
              type="button"
              aria-pressed={section === 'network'}
              onClick={() => show('network')}
            >
              Connection
            </button>
          </div>
        )}
        <div className="opt-body" key={section}>
          {section === 'network' ? (
            <>
              <Choices
                title="Connection"
                icon={<Network />}
                selected={route}
                locked={forcedRelay}
                values={routes}
                change={(v) => set({ ...p, route: v as Policy['route'] })}
              />
              <div className="opt-callout">
                <ShieldCheck />
                {descriptions[route]}
              </div>
              <Choices
                title="Connect timeout"
                icon={<Timer />}
                selected={String(p.timeout)}
                values={{ 10: '10s', 15: '15s', 30: '30s', 60: '60s' }}
                change={(v) => set({ ...p, timeout: +v })}
              />
            </>
          ) : !fileTab ? (
            <>
              {mode === 'send' ? (
                <>
                  <div className="opt-inline">
                    <div>
                      <div className="opt-caption">
                        <Users />
                        Recipients
                      </div>
                      <small>One code per person</small>
                    </div>
                    <div className="opt-counter">
                      <button
                        type="button"
                        disabled={p.shares === 1}
                        aria-label="Fewer recipients"
                        onClick={() => set({ ...p, shares: p.shares - 1 })}
                      >
                        <Minus />
                      </button>
                      <output aria-label="Share limit">{p.shares}</output>
                      <button
                        type="button"
                        disabled={p.shares === 10}
                        aria-label="More recipients"
                        onClick={() => set({ ...p, shares: p.shares + 1 })}
                      >
                        <Plus />
                      </button>
                    </div>
                  </div>
                  <Choices
                    title="Code expires"
                    icon={<Clock3 />}
                    selected={String(p.expires)}
                    values={{ 30: '30 sec', 60: '1 min', 120: '2 min', 240: '4 min' }}
                    change={(v) => set({ ...p, expires: +v })}
                  />
                  <Choices
                    title="Code style"
                    icon={<KeyRound />}
                    selected={p.codeStyle}
                    values={{ standard: '8 characters', words: '3 words', secure: 'High security' }}
                    change={(v) => set({ ...p, codeStyle: v as Policy['codeStyle'] })}
                  />
                  <label className="opt-inline">
                    <span>
                      <span className="opt-caption">
                        <ShieldCheck />
                        Sender approval
                      </span>
                      <small>
                        {p.codeStyle === 'secure'
                          ? 'Required with 24 case-sensitive characters.'
                          : 'Check each request before sending.'}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      aria-label="Sender approval"
                      checked={p.codeStyle === 'secure' || p.requireApproval}
                      disabled={p.codeStyle === 'secure'}
                      onChange={(e) => set({ ...p, requireApproval: e.target.checked })}
                    />
                  </label>
                </>
              ) : (
                <>
                  <Choices
                    title="Accept"
                    icon={<Files />}
                    selected={p.accept}
                    values={{ all: 'Both', files: 'Files only', text: 'Text only' }}
                    change={(v) => set({ ...p, accept: v as Policy['accept'] })}
                  />
                  {p.accept !== 'text' && (
                    <label className="opt-row">
                      <span className="opt-caption">
                        <Eye />
                        Show photo previews
                      </span>
                      <input
                        type="checkbox"
                        checked={p.preview}
                        onChange={(e) => set({ ...p, preview: e.target.checked })}
                      />
                    </label>
                  )}
                </>
              )}
              <label className="opt-inline">
                <span>
                  <span className="opt-caption">
                    <HardDrive />
                    Size limit
                  </span>
                  <small>{mode === 'send' ? 'After compression' : 'Per transfer'}</small>
                </span>
                <span className="opt-size">
                  <input
                    type="number"
                    aria-label="Size limit"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    placeholder="No limit"
                    value={p.limit}
                    onChange={(e) => set({ ...p, limit: e.target.value })}
                  />{' '}
                  MiB
                </span>
              </label>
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
              } else if (section === 'network')
                set({ ...p, route: defaults.route, timeout: defaults.timeout })
              else set({ ...defaults, route: p.route, timeout: p.timeout })
            }}
          >
            <RotateCcw />
            Reset
          </button>
          <button className="primary" aria-label={saving ? 'Prepare copy' : 'Apply'}>
            <Check />
            {saving ? 'Prepare copy' : 'Apply settings'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
