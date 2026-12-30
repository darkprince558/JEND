import { lazy, Suspense, useMemo, useState } from 'react'
import { Download, X } from 'lucide-react'
import { Photo, isPhoto } from './Photo'
import { ShareFile } from '../ShareFile'
import { CopyButton } from '../Shell'
import { JendLink } from '../JendLink'
import { jendLink } from '../lib/jendLink'
import { type Incoming, saveIncoming } from '../lib/incomingTransfer'

const Scanner = lazy(() => import('./Scanner').then((m) => ({ default: m.Scanner })))
const Camera = lazy(() => import('./Camera').then((m) => ({ default: m.Camera })))
const Extract = lazy(() => import('./Extract').then((m) => ({ default: m.Extract })))

export function Capture({
  mode,
  onFile,
  onClose,
  onScan,
}: {
  mode: 'camera' | 'scan'
  onFile: (f: File) => void
  onClose: () => void
  onScan: () => void
}) {
  return (
    <Suspense fallback={<p role="status">Opening camera…</p>}>
      {mode === 'scan' ? (
        <Scanner onDone={onFile} onClose={onClose} />
      ) : (
        <Camera onCapture={onFile} onClose={onClose} onScan={onScan} />
      )}
    </Suspense>
  )
}
export function ReadPhoto({ file, onText }: { file: File; onText: (text: string) => void }) {
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <Extract file={file} onText={onText} />
    </Suspense>
  )
}

export function ReceivedItem({
  item,
  onSaved,
  preview = true,
}: {
  item: Incoming
  preview?: boolean
  onSaved: () => void
}) {
  const file = useMemo(() => new File([item.blob], item.name, { type: item.blob.type }), [item])
  const [extracted, setExtracted] = useState('')
  const photo = preview && isPhoto(file)
  // Never fetch a remote preview or automatically visit a received URL.
  const card = item.text && jendLink(item.text)
  const link = !!item.text && /^https?:\/\/[^\s]+$/i.test(item.text) && URL.canParse?.(item.text)
  return (
    <div className={photo ? 'received-media' : 'received-basic'}>
      {item.text !== undefined ? (
        <>
          {card ? <JendLink link={card} /> : <pre>{item.text}</pre>}
          <CopyButton
            value={item.text}
            link={!!card || link}
            label={card || link ? 'Copy link' : 'Copy text'}
            onCopied={onSaved}
          />
        </>
      ) : (
        <>
          {photo && <Photo file={file} copy onCopied={onSaved} />}
          <p className="receipt-name">
            {item.name} ·{' '}
            {file.size < 1024
              ? file.size + ' B'
              : file.size < 1048576
                ? Math.ceil(file.size / 1024) + ' KiB'
                : (file.size / 1048576).toFixed(1) + ' MiB'}
          </p>
          {photo &&
            (extracted ? (
              <div className="stack">
                <textarea
                  aria-label="Extracted text"
                  value={extracted}
                  onChange={(e) => setExtracted(e.target.value)}
                />
                <div className="actions">
                  <CopyButton value={extracted} label="Copy text" />
                  <button
                    className="plain"
                    aria-label="Close text"
                    onClick={() => setExtracted('')}
                  >
                    <X />
                  </button>
                </div>
              </div>
            ) : (
              <ReadPhoto file={file} onText={setExtracted} />
            ))}
        </>
      )}
      <button
        className={item.text === undefined ? 'primary receipt-save' : 'secondary receipt-save'}
        onClick={() => {
          saveIncoming(item)
          onSaved()
        }}
      >
        <Download />
        Save file
      </button>
      <ShareFile {...item} compact={photo} />
    </div>
  )
}
