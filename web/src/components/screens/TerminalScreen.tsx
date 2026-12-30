import { useEffect, useRef } from 'react'
import { useTerminal, type Navigate } from '../../hooks/useTerminal'

const banner = [
  '  ███ ████ █  █ ███ ',
  '   █  █    ██ █ █  █',
  '   █  ███  █ ██ █  █',
  '█  █  █    █  █ █  █',
  ' ██   ████ █  █ ███ ',
].join('\n')

const shortcuts = ['send', 'receive', 'chat']
const desktop = () => matchMedia('(hover: hover) and (pointer: fine)').matches

export default function TerminalScreen({ onNavigate }: { onNavigate: Navigate }) {
  const { command, edit, execute, history, recall } = useTerminal(onNavigate)
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Start typing immediately on desktop without opening a mobile keyboard.
    if (document.activeElement === document.body && desktop()) {
      input.current?.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const log = scroll.current
    if (log) log.scrollTop = log.scrollHeight
  }, [history])

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 px-3 py-2 sm:px-5 sm:py-3 font-pixel text-base min-[365px]:text-lg text-jend-fg leading-tight">
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto screen-scroll"
        onClick={(event) => {
          if (event.target === event.currentTarget && !window.getSelection()?.toString())
            input.current?.focus()
        }}
      >
        <pre
          aria-label="JEND"
          role="img"
          className="my-3 font-mono text-[clamp(12px,3.6vw,18px)] leading-none"
        >
          {banner}
        </pre>
        <div
          className="flex flex-wrap gap-x-3 min-[365px]:gap-x-4"
          role="group"
          aria-label="Quick commands"
        >
          {shortcuts.map((name) => (
            <button
              key={name}
              type="button"
              className="min-h-10 cursor-pointer underline underline-offset-4 hover:bg-jend-fg/15"
              onClick={() => execute(name)}
            >
              <span aria-hidden="true">&gt; </span>
              {name}
            </button>
          ))}
        </div>
        <div role="log" aria-label="Command history" className="mt-3 space-y-2">
          {history.map(({ command: name, feedback }, index) => (
            <div key={index}>
              {name && <div className="opacity-80">&gt; {name}</div>}
              {feedback && (
                <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{feedback}</div>
              )}
              {name === 'exit' && (
                <a href="/" className="underline">
                  Open JEND home
                </a>
              )}
            </div>
          ))}
        </div>
      </div>
      <form
        className="flex min-w-0 shrink-0 items-center gap-1 border-t border-jend-fg/40 pt-1 focus-within:border-jend-fg"
        onSubmit={(event) => {
          event.preventDefault()
          execute(command)
        }}
      >
        <span className="text-2xl" aria-hidden="true">
          &gt;
        </span>
        <input
          ref={input}
          type="text"
          aria-label="Terminal command or code"
          aria-description="Type help for commands, or paste a transfer code or JEND invite link."
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          placeholder="Command or code"
          value={command}
          className="h-11 min-w-0 flex-1 bg-transparent px-2 text-base min-[365px]:text-lg outline-none placeholder:text-jend-fg/75 focus-visible:outline-1 focus-visible:-outline-offset-1"
          onChange={(event) => edit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'l' && event.ctrlKey) {
              event.preventDefault()
              execute('clear')
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              event.stopPropagation()
              recall(event.key === 'ArrowUp' ? -1 : 1)
            } else if (event.key === 'Escape' && command) {
              event.preventDefault()
              event.stopPropagation()
              edit('')
            }
          }}
        />
        {command.trim() ? (
          <button
            type="submit"
            aria-label="Run"
            className="h-11 cursor-pointer px-2 hover:bg-jend-fg/15"
          >
            [Run]
          </button>
        ) : (
          <button
            type="button"
            aria-label="Help"
            className="h-11 cursor-pointer px-2 hover:bg-jend-fg/15"
            onClick={() => {
              execute('help')
              if (desktop()) input.current?.focus()
            }}
          >
            [Help]
          </button>
        )}
      </form>
    </div>
  )
}
