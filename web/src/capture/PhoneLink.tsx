import { MetadataOption } from '../MetadataOption'
import { cleanBundle } from '../lib/metadata'
import { TransferMeter } from '../TransferMeter'
import { useRef, useState, useEffect } from 'react'
import {
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Files,
  Images,
  LoaderCircle,
  ScanLine,
  X,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CopyButton, Shell } from '../Shell'
import { FileQueue } from '../FileQueue'
import { TextLinkIcon } from '../TextLinkIcon'
import { bundle, validateSelection, type BundleOptions } from '../lib/bundle'
import { fileSize } from '../lib/diskTransfer'
import { DeviceLink } from '../DeviceLink'

import { saveIncoming } from '../lib/incomingTransfer'
import { capacity, usePhoneLink } from './usePhoneLink'
import { Capture, ReadPhoto, ReceivedItem } from './Media'
import { Photo, isPhoto } from './Photo'
import './phone.css'

export function PhoneInbox({
  onClose,
  onActive,
}: {
  onClose: () => void
  onActive: (active: boolean) => void
}) {
  const { code, status, reason, items, progress, route, bytes } = usePhoneLink(true)
  const recovering = status === 'reconnecting'
  const [position, setPosition] = useState(0)
  const now = items.length
  const index = position ? now - position : 0
  const item = items[index]
  const active = recovering || status === 'pairing' || status === 'connected' || !!item
  useEffect(() => {
    onActive(active)
  }, [active, onActive])
  const previewOrigin =
    location.hostname === '127.0.0.1' &&
    document.querySelector<HTMLMetaElement>('meta[name="jend-local-phone"]')?.content
  const link = (previewOrigin || location.origin) + '/phone#code=' + code
  if (status === 'ended' && !item)
    return (
      <div className="row">
        <p role="status">{reason} On restricted Wi-Fi, ask for an HTTPS link instead.</p>
        <button className="plain" onClick={onClose}>
          New QR
        </button>
      </div>
    )
  if (!active)
    return (
      <div className="phone-invite">
        {status === 'opening' ? (
          <LoaderCircle className="spin" />
        ) : (
          <QRCodeSVG
            size={160}
            value={link}
            marginSize={4}
            title="Pair a phone"
            fgColor="#251740"
          />
        )}
        <div>
          <h2>Scan to pair your phone</h2>
          <CopyButton value={link} label="Copy link" link />
        </div>
      </div>
    )
  return (
    <div className="stack center">
      <div className="row">
        <h1 role="status">
          {recovering
            ? 'Reconnecting…'
            : status === 'pairing'
              ? 'Pairing…'
              : status === 'ended'
                ? 'Phone disconnected'
                : 'Phone connected'}
        </h1>
        <button className="plain" aria-label="End pairing" title="End pairing" onClick={onClose}>
          <X />
        </button>
      </div>
      {progress !== undefined && (
        <TransferMeter percent={progress} {...bytes} route={route} label="Receiving" />
      )}
      {status === 'pairing' || (recovering && !item) ? (
        <DeviceLink state="pairing" />
      ) : !item ? (
        <>
          <DeviceLink state={progress === undefined ? 'connected' : 'receiving'} />
          {progress === undefined && <p>Send photos, files or text from your phone.</p>}
        </>
      ) : (
        <>
          {now > 1 && (
            <div className="pager">
              <button
                disabled={index === now - 1}
                aria-label="Previous"
                onClick={() => setPosition(now - index - 1)}
              >
                <ChevronLeft />
              </button>
              <small>
                {now - index} / {now}
              </small>
              <button
                disabled={!index}
                aria-label="Next"
                onClick={() => setPosition(index === 1 ? 0 : now - index + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          )}
          <ReceivedItem key={now - index} item={item} onSaved={() => {}} />
        </>
      )}
      {status === 'ended' && reason !== 'Disconnected.' && <p role="alert">{reason}</p>}
    </div>
  )
}

type Tool = 'camera' | 'scan' | 'text' | 'review' | 'choose'
export function PhoneSender() {
  const { status, reason, send, sent, progress, route, bytes } = usePhoneLink(false)
  const gallery = useRef<HTMLInputElement>(null)
  const [selectionError, setSelectionError] = useState('')
  const [tool, setTool] = useState<Tool>('choose')
  const picker = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [options, setOptions] = useState<BundleOptions>({})
  const [clean, setClean] = useState(false)
  const [packing, setPacking] = useState(false)
  const controller = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => controller.current?.abort(), [status])
  const file = files.length === 1 ? files[0] : undefined
  const [text, setText] = useState('')
  const [reviewed, setReviewed] = useState(0)
  const delivered = sent > reviewed
  const busy = progress !== undefined
  function start(next: Tool) {
    setTool(next)
    setSelectionError('')
    if (delivered) {
      setReviewed(sent)
      setFiles([])
      setText('')
    }
  }
  function review(next: File | File[]) {
    const list = Array.isArray(next) ? next : [next]
    try {
      if (list.some((item) => item.size > capacity))
        throw Error('Choose files up to 128 MiB in total.')
      validateSelection(list)
      start('review')
      setOptions({})
      setFiles(list)
      setText('')
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : 'Choose another file.')
    }
  }
  const tooBig = tool === 'text' && new Blob([text]).size > 48000
  async function submit() {
    if (tool === 'text') return send(text)
    if (file && !clean) return send(file)
    if (controller.current || !files.length) return
    const job = new AbortController()
    controller.current = job
    setPacking(true)
    setSelectionError('')
    try {
      const output = await (clean
        ? cleanBundle(files, options, job.signal)
        : bundle(files, options, job.signal))
      if (output.size > capacity) throw Error('Files exceed 128 MiB. Choose fewer files.')
      if (!job.signal.aborted) await send(output)
    } catch (error) {
      if (!job.signal.aborted)
        setSelectionError(error instanceof Error ? error.message : 'Could not create ZIP.')
    } finally {
      controller.current = undefined
      setPacking(false)
    }
  }
  return (
    <Shell direct>
      <section className="window handset">
        {status === 'reconnecting' && <p role="status">Reconnecting…</p>}
        {reason && status === 'connected' && <p role="alert">{reason}</p>}
        {status === 'ended' ? (
          <>
            <h1>Pairing ended</h1>
            <p role="alert">{reason}</p>
            {file && (
              <button
                className="secondary"
                onClick={() => saveIncoming({ name: file.name, blob: file })}
              >
                Save file
              </button>
            )}
            {text && <CopyButton value={text} label="Copy text" />}
            <small>On restricted Wi-Fi, choose a file or note in Transfer and tap Use HTTPS.</small>
            <a className="primary" href="/">
              Open JEND
            </a>
          </>
        ) : status === 'reconnecting' && tool === 'choose' ? (
          <DeviceLink state="pairing" local="phone" remote="laptop" />
        ) : status !== 'connected' && status !== 'reconnecting' ? (
          <div className="stack center">
            <DeviceLink state="pairing" local="phone" remote="laptop" />
            <h1 role="status">Pairing…</h1>
          </div>
        ) : busy ? (
          <>
            <DeviceLink state="sending" local="phone" remote="laptop" />
            <h1 role="status">{progress >= 99 ? 'Confirming receipt…' : 'Sending…'}</h1>
            <TransferMeter percent={progress} {...bytes} route={route} label="Sending" />
          </>
        ) : packing ? (
          <div className="stack center">
            <LoaderCircle className="spin" />
            <p role="status">{clean ? 'Removing metadata…' : 'Creating ZIP…'}</p>
            <button className="secondary" onClick={() => controller.current?.abort()}>
              Cancel
            </button>
          </div>
        ) : delivered || tool === 'choose' ? (
          <>
            <div className="stack center">
              {delivered && <Check className="success" />}
              <h1 role="status">{delivered ? 'Sent' : 'Connected'}</h1>
            </div>
            <input
              ref={gallery}
              type="file"
              aria-label="Photo library"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                const photos = Array.from(e.target.files || [])
                e.target.value = ''
                if (!photos.length) return
                if (
                  photos.some(
                    (photo) =>
                      !photo.size ||
                      (photo.type && !photo.type.startsWith('image/') && !isPhoto(photo)),
                  )
                ) {
                  setSelectionError('Choose a photo.')
                  return
                }
                review(photos)
              }}
            />
            <input
              ref={picker}
              type="file"
              aria-label="Choose files"
              hidden
              multiple
              onChange={(e) => {
                const selected = Array.from(e.target.files || [])
                e.target.value = ''
                if (selected.length) review(selected)
              }}
            />
            <div className="actions phone-pickers">
              <button className="primary" onClick={() => gallery.current?.click()}>
                <Images /> Upload photo
              </button>
              <button className="secondary" onClick={() => picker.current?.click()}>
                <Files /> Files
              </button>
            </div>
            {selectionError && <p role="alert">{selectionError}</p>}
            <div className="shortcuts">
              <button onClick={() => start('camera')}>
                <Camera />
                Camera
              </button>
              <button onClick={() => start('scan')}>
                <ScanLine />
                Scan document
              </button>
              <button title="Text or link" onClick={() => start('text')}>
                <TextLinkIcon />
                Text
              </button>
            </div>
          </>
        ) : tool === 'camera' || tool === 'scan' ? (
          <>
            <Capture
              mode={tool}
              onClose={() => start('choose')}
              onFile={review}
              onScan={() => setTool('scan')}
            />
            {tool === 'camera' && (
              <button className="plain" onClick={() => setTool('text')}>
                <TextLinkIcon />
                Text
              </button>
            )}
          </>
        ) : (
          <>
            <div className="row">
              <h1>{tool === 'text' ? 'Text or link' : (file?.name ?? 'Send files')}</h1>
              <button
                className="plain"
                aria-label="Back"
                onClick={() => {
                  if (tool === 'review') setFiles([])
                  setTool(tool === 'text' && file ? 'review' : 'choose')
                }}
              >
                <X />
              </button>
            </div>
            {tool === 'text' ? (
              <textarea
                autoFocus
                aria-label="Text to send"
                placeholder="Type or paste text or a link…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            ) : !file ? (
              <FileQueue
                files={files}
                options={options}
                onOptions={setOptions}
                onChange={(list) => {
                  setSelectionError('')
                  setFiles(list)
                  if (!list.length) start('choose')
                }}
              />
            ) : !isPhoto(file) ? (
              <p>{fileSize(file.size)}</p>
            ) : (
              <>
                <Photo file={file} />
                <ReadPhoto
                  file={file}
                  onText={(s) => {
                    setText(s)
                    setTool('text')
                  }}
                />
              </>
            )}
            {selectionError && <p role="alert">{selectionError}</p>}
            {tool === 'review' && (
              <MetadataOption
                files={files}
                checked={clean}
                onChange={(checked) => {
                  setClean(checked)
                  setSelectionError('')
                }}
              />
            )}
            {tooBig && <p role="alert">Too large. Send a smaller item.</p>}
            <button
              className="primary"
              disabled={
                status !== 'connected' || tooBig || (tool === 'text' ? !text.trim() : !files.length)
              }
              onClick={submit}
            >
              {status === 'connected' ? (
                <>
                  Send <ArrowUp />
                </>
              ) : (
                'Connecting…'
              )}
            </button>
          </>
        )}
      </section>
    </Shell>
  )
}
