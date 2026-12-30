import { useEffect, useRef, useState } from 'react'
import { ReceivedItem } from './capture/Media'
import { TransferOptions } from './TransferOptions'
import { original, prepareCopy } from './lib/convertPhoto'
import { defaults } from './lib/transferOptions'
import type { Incoming } from './lib/incomingTransfer'

export function SaveCopy({
  item,
  onSaved,
  preview,
}: {
  item: Incoming
  onSaved: () => void
  preview: boolean
}) {
  const [copy, setCopy] = useState<Incoming>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const source = new File([item.blob], item.name, { type: item.blob.type })
  return (
    <>
      <ReceivedItem item={copy ?? item} preview={preview} onSaved={onSaved} />
      {busy ? (
        <p role="status">Preparing copy…</p>
      ) : copy ? (
        <button className="plain" onClick={() => setCopy(undefined)}>
          Restore original
        </button>
      ) : (
        <TransferOptions
          mode="save"
          files={[source]}
          photo={original}
          pack={{}}
          policy={defaults}
          apply={async (_, files, pack, photo) => {
            const task = new AbortController()
            controller.current = task
            setBusy(true)
            setError('')
            try {
              const out = await prepareCopy(files, pack, photo, task.signal)
              if (!task.signal.aborted) setCopy({ name: out.name, blob: out })
            } catch (e) {
              if (!task.signal.aborted)
                setError(e instanceof Error ? e.message : 'Could not prepare this copy.')
            } finally {
              if (!task.signal.aborted) setBusy(false)
            }
          }}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
