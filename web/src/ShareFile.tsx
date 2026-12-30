import { useState } from 'react'
import { Share2 } from 'lucide-react'
export function ShareFile({
  name,
  blob,
  compact,
}: {
  name: string
  blob: Blob
  compact?: boolean
}) {
  const [failed, fail] = useState(false)
  if (!navigator.canShare || !navigator.share) return null
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' })
  if (!navigator.canShare({ files: [file] })) return null
  return (
    <>
      <button
        type="button"
        className={compact ? 'plain receipt-share' : 'plain'}
        onClick={async () => {
          try {
            fail(false)
            await navigator.share({ files: [file] })
          } catch (e) {
            if (!(e instanceof DOMException && e.name === 'AbortError')) fail(true)
          }
        }}
      >
        <Share2 size={18} /> {compact ? 'Share' : 'Share or save to another app'}
      </button>
      {failed && <p role="alert">Sharing is unavailable. Save the file instead.</p>}
    </>
  )
}
