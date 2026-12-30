// One action accepts either free text or a link. Keep the chain visible at
// narrow phone and console sizes without adding a second text input.
export function TextLinkIcon() {
  return (
    <svg
      className="text-link-icon"
      width="28"
      height="24"
      viewBox="0 0 28 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 4h17M3 10h10M3 16h4" />
      <g transform="rotate(-38 18 16)">
        <path d="M16 12h-2a4 4 0 0 0 0 8h2M20 12h2a4 4 0 0 1 0 8h-2M15 16h6" />
      </g>
    </svg>
  )
}
