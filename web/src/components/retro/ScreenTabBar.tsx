import { Maximize2, Minimize2 } from 'lucide-react'
import { labels, tabs, type Tab } from './tabs'

export function ScreenTabBar({
  current,
  navigate,
  focused,
  toggle,
}: {
  current: Tab
  navigate: (tab: Tab) => void
  focused: boolean
  toggle: () => void
}) {
  const title = focused ? 'Show console' : 'Focus mode'
  return (
    <div className="deck-toolbar">
      <div className="deck-tabs" role="tablist" aria-label="Console screens">
        {tabs.map((tab, index) => (
          <button
            key={tab}
            role="tab"
            aria-selected={current === tab}
            tabIndex={current === tab ? 0 : -1}
            id={'tab-' + tab}
            aria-controls={'panel-' + tab}
            onClick={() => navigate(tab)}
            onKeyDown={(event) => {
              const columns =
                event.currentTarget.parentElement!.clientWidth / event.currentTarget.offsetWidth < 6
                  ? 4
                  : 8
              const step = {
                ArrowRight: 1,
                ArrowLeft: -1,
                ArrowUp: -columns,
                ArrowDown: columns,
                Home: -index,
                End: tabs.length - 1 - index,
              }[event.key]
              if (step === undefined) return
              event.preventDefault()
              const next = tabs[(index + step + tabs.length) % tabs.length]
              navigate(next)
              document.getElementById('tab-' + next)?.focus()
            }}
          >
            {labels[tab]}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="deck-toggle"
        aria-label={title}
        title={title}
        onClick={toggle}
      >
        {focused ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
      </button>
    </div>
  )
}
