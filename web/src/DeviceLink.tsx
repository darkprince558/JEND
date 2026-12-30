import './device-link.css'

type State = 'pairing' | 'connected' | 'sending' | 'receiving'
type Device = 'phone' | 'laptop'

function Screen({ device, paired }: { device: Device; paired: boolean }) {
  return (
    <g className="link-screen">
      {device === 'phone' ? (
        <>
          <path d="M10 4h22v2h2v34h-2v2H10v-2H8V6h2z" />
          <path fill="var(--tint)" d="M11 7h20v32H11z" />
          <path d="M17 7h8v2h-8zM17 35h8v2h-8z" />
        </>
      ) : (
        <>
          <path d="M6 10h30v2h2v23h4v4h-3v2H3v-2H0v-4h4V12h2z" />
          <path fill="var(--tint)" d="M7 13h28v19H7z" />
          <path fill="var(--paper)" d="M4 35h34v2H4z" />
        </>
      )}
      <path d="M14 19h3v4h-3zM25 19h3v4h-3z" />
      {paired && <path d="M17 24h2v2h4v-2h2v3h-2v1h-4v-1h-2z" />}
    </g>
  )
}

// The surrounding status supplies the accessible label. Keep the artwork
// declarative so a hidden workspace doesn't need timers or layout reads.
export function DeviceLink({
  state,
  local = 'laptop',
  remote = 'phone',
}: {
  state: State
  local?: Device
  remote?: Device
}) {
  const paired = state !== 'pairing'
  return (
    <svg
      className="device-link"
      data-state={state}
      viewBox="0 0 134 48"
      fill="currentColor"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <Screen device={local} paired={paired} />
      <g transform="translate(92)">
        <Screen device={remote} paired={paired} />
      </g>
      {!paired ? (
        <g className="link-search">
          <path d="M53 22h5v5h-5z" />
          <path d="M65 22h5v5h-5z" />
          <path d="M77 22h5v5h-5z" />
        </g>
      ) : state === 'connected' ? (
        <g className="link-paired">
          <path d="M57 14h20v2h2v16h-2v2H57v-2h-2V16h2z" />
          <path fill="none" stroke="var(--paper)" strokeWidth="3" d="m61 23 4 4 8-8" />
          <path d="M47 11h3v3h3v3h-3v3h-3v-3h-3v-3h3zM83 29h3v3h3v3h-3v3h-3v-3h-3v-3h3z" />
        </g>
      ) : (
        <g className="link-packet">
          <path d="M60 15h10v2h2v2h2v14H60z" />
          <path fill="var(--paper)" d="M62 17h6v5h4v9H62z" />
          <path d="M64 24h6v2h-6zM64 28h4v1h-4z" />
        </g>
      )}
    </svg>
  )
}
