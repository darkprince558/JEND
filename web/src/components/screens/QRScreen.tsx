import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { PhoneInbox } from '../../capture/PhoneLink'
import { Shell } from '../../Shell'
import type { Tab } from '../retro/tabs'

type Props = {
  active?: boolean
  onNavigate: (tab: Tab) => void
}

export function QRScreen({ active = true, onNavigate }: Props) {
  const [paired, setPaired] = useState(false)
  const [invite, setInvite] = useState(0)

  // Release unused codes when the panel is hidden. Keep a connected phone
  // or received items mounted so switching tabs never discards a delivery.
  if (!active && !paired) return null

  return (
    <Shell embedded>
      <section className="window retro-phone">
        {!paired && <h1>From your phone</h1>}
        <PhoneInbox
          key={invite}
          onActive={setPaired}
          onClose={() => {
            setPaired(false)
            setInvite((previous) => previous + 1)
          }}
        />
        {!paired && (
          <button className="plain" type="button" onClick={() => onNavigate('SEND')}>
            Send to a phone <ArrowUpRight aria-hidden />
          </button>
        )}
      </section>
    </Shell>
  )
}
