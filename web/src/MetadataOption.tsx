import { ShieldCheck } from 'lucide-react'
import './metadata.css'

export function MetadataOption({
  checked,
  onChange,
  files,
}: {
  checked: boolean
  onChange: (enabled: boolean) => void
  files?: File[]
}) {
  const pdf =
    !files?.length || files.some((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name))
  const animation = !files?.length || files.some((f) => /\.(gif|webp|avif|apng)$/i.test(f.name))
  return (
    <div className="metadata-option">
      <label>
        <ShieldCheck aria-hidden="true" />
        Remove metadata
        <input
          type="checkbox"
          aria-label="Remove metadata"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
      {checked && (
        <small role="status">
          Sends renamed copies of photos and PDFs only. Visible content stays.
          {pdf &&
            ' PDFs become images without selectable text, working links, forms or signatures.'}
          {animation && ' Animations become stills.'}
        </small>
      )}
    </div>
  )
}
