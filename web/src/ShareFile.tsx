import { useState } from 'react'
import { Share2 } from 'lucide-react'
export function ShareFile({ name, blob }: { name: string; blob: Blob }) {
  const [failed, fail] = useState(false)
  if (!navigator.canShare || !navigator.share) return null
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' })
  if (!navigator.canShare({ files: [file] })) return null
  return (
    <>
      <button
        type="button"
        className="plain"
        onClick={async () => {
          try {
            fail(false)
            await navigator.share({ files: [file] })
          } catch (e) {
            if (!(e instanceof DOMException && e.name === 'AbortError')) fail(true)
          }
        }}
      >
        <Share2 size={18} /> Share or save to another app
      </button>
      {failed && <p role="alert">Sharing is unavailable. Save the file instead.</p>}
    </>
  )
}
