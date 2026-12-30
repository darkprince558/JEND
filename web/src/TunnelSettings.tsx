import { useLayoutEffect, useRef, useState } from 'react'
import { Clock3, Lock, Minus, Plus, ShieldCheck, SlidersHorizontal, Users, X } from 'lucide-react'
import './transferOptions.css'

import type { TunnelPrefs } from './lib/tunnelPrefs'
const times = [
  [15, '15 sec'],
  [60, '1 min'],
  [270, '4½ min'],
  [900, '15 min'],
] as const
type Props = {
  value: TunnelPrefs
  host: boolean
  lobby: boolean
  minimum: number
  closed: boolean
  apply: (value: TunnelPrefs, action: 'save' | 'open' | 'close') => void
  close: () => void
}

export function TunnelSettings({ value, host, lobby, minimum, closed, apply, close }: Props) {
  const [p, set] = useState(value)
  const [room, page] = useState(host)
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    el.focus()
    return () => el.close()
  }, [])
  const changed = host && !lobby && (value.limit !== p.limit || value.seconds !== p.seconds)
  const save = (action: 'save' | 'open' | 'close') => {
    apply(p, action)
    close()
  }
  return (
    <dialog
      ref={ref}
      className="opt-dialog tn-options"
      aria-label="Tunnel settings"
      tabIndex={-1}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save(changed ? 'open' : 'save')
        }}
      >
        <header>
          <span className="opt-icon">
            <SlidersHorizontal />
          </span>
          <h2>Tunnel settings</h2>
          <button type="button" aria-label="Close settings" onClick={close}>
            <X />
          </button>
        </header>
        {host && (
          <div className="opt-tabs">
            <button type="button" aria-pressed={room} onClick={() => page(true)}>
              Invitations
            </button>
            <button type="button" aria-pressed={!room} onClick={() => page(false)}>
              My preferences
            </button>
          </div>
        )}
        <div className="opt-body">
          {room ? (
            <>
              <div className="opt-inline">
                <div>
                  <div className="opt-caption">
                    <Users />
                    People limit
                  </div>
                  <small>Includes you</small>
                </div>
                <div className="opt-counter">
                  <button
                    type="button"
                    disabled={p.limit <= minimum}
                    aria-label="Fewer people"
                    onClick={() => set({ ...p, limit: p.limit - 1 })}
                  >
                    <Minus />
                  </button>
                  <output aria-label="People limit">{p.limit}</output>
                  <button
                    type="button"
                    disabled={p.limit >= 8}
                    aria-label="More people"
                    onClick={() => set({ ...p, limit: p.limit + 1 })}
                  >
                    <Plus />
                  </button>
                </div>
              </div>
              <div className="opt-choice">
                <div className="opt-caption">
                  <Clock3 />
                  Invite window
                </div>
                <div className="opt-pills">
                  {times.map(([n, label]) => (
                    <button
                      type="button"
                      key={n}
                      aria-pressed={p.seconds === n}
                      onClick={() => set({ ...p, seconds: n })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="opt-callout">
                <ShieldCheck />
                You approve every guest. Reopen the same invite anytime while connected. Closing
                invitations keeps current transfers running.
              </div>
              {!lobby && (
                <button
                  className="secondary"
                  type="button"
                  onClick={() => save(closed ? 'open' : 'close')}
                >
                  {!closed && <Lock />}
                  {closed ? 'Reopen invites' : 'Close invites now'}
                </button>
              )}
            </>
          ) : (
            <>
              <label className="opt-inline">
                <span>
                  <span className="opt-caption">Outgoing file limit</span>
                  <small>Per file, after cleanup</small>
                </span>
                <span className="opt-size">
                  <input
                    type="number"
                    aria-label="Outgoing file limit"
                    min="0.01"
                    max="99999999"
                    step="any"
                    placeholder="No limit"
                    value={p.cap}
                    onChange={(e) => set({ ...p, cap: e.target.value })}
                  />
                  MiB
                </span>
              </label>
              {(
                [
                  ['confirmGroup', 'Confirm files to everyone'],
                  ['enter', 'Enter sends a message'],
                  ['compact', 'Compact conversation'],
                ] as const
              ).map(([key, title]) => (
                <label key={key} className="opt-row">
                  {title}
                  <input
                    type="checkbox"
                    checked={p[key]}
                    onChange={(e) => set({ ...p, [key]: e.target.checked })}
                  />
                </label>
              ))}
              <small>These preferences apply on this device until you reload.</small>
            </>
          )}
        </div>
        <footer>
          <button className="plain" type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={host && p.limit < minimum}>
            {changed ? (closed ? 'Apply & reopen' : 'Apply & restart timer') : 'Apply settings'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
