import { TransferMeter } from './TransferMeter'
import { Download, File, X } from 'lucide-react'
import type { Entry } from './lib/pipe'
import { fileSize, savePicker } from './lib/diskTransfer'
import './attachment.css'

export function Attachment({ entry: e }: { entry: Entry }) {
  return (
    <div className="j-attachment">
      <div>
        <File />
        <bdi>{e.name}</bdi>
      </div>
      <small>
        {fileSize(e.size ?? 0)} · {e.state}
        {e.state === 'Transferring' ? ' ' + e.done + '%' : ''}
      </small>
      {e.state === 'Transferring' && (
        <TransferMeter
          label={'Transfer ' + e.name}
          percent={e.done ?? 0}
          total={e.size}
          completed={e.completed}
        />
      )}
      {e.cancel && (
        <div>
          <button className="secondary" onClick={e.cancel}>
            Cancel send
          </button>
        </div>
      )}
      {e.accept && (
        <div>
          <button className="primary" onClick={e.accept}>
            <Download />
            {savePicker() ? 'Save as…' : 'Accept'}
          </button>
          <button className="secondary" onClick={e.decline}>
            Decline
          </button>
        </div>
      )}
      {e.url && (
        <div>
          <a href={e.url} download={e.name}>
            <Download /> Download
          </a>
          <button onClick={e.release} title="Discard local copy" aria-label="Discard local copy">
            <X />
          </button>
        </div>
      )}
    </div>
  )
}
