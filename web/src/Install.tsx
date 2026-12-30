import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { Shell } from './Shell'
import './install.css'

const systems = ['macOS', 'Windows', 'Linux'] as const
type System = (typeof systems)[number]

function computer(): System | undefined {
  const ua = navigator.userAgent
  if (
    /Android|iPhone|iPad|iPod|CrOS/i.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  )
    return
  if (/Windows/i.test(ua)) return 'Windows'
  if (/Macintosh/i.test(ua)) return 'macOS'
  if (/Linux/i.test(ua)) return 'Linux'
}

export function Command({ value }: { value: string }) {
  return <CommandLine key={value} value={value} />
}

function CommandLine({ value }: { value: string }) {
  const code = useRef<HTMLElement>(null)
  const [response, setResponse] = useState('')
  useEffect(() => {
    if (!response) return
    const timer = setTimeout(() => setResponse(''), 3500)
    return () => clearTimeout(timer)
  }, [response])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setResponse('Copied')
    } catch {
      if (code.current) window.getSelection()?.selectAllChildren(code.current)
      setResponse('Copy the selected command manually.')
    }
  }

  const label = 'Copy ' + value
  return (
    <div className="cli-command">
      <code ref={code}>{value}</code>
      <button type="button" aria-label={label} title="Copy command" onClick={copy}>
        {response === 'Copied' ? <Check /> : <Copy />}
      </button>
      <span role="status" className={response === 'Copied' ? 'sr-only' : undefined}>
        {response}
      </span>
    </div>
  )
}

const brew = 'brew install darkprince558/tap/jend'
const scoop =
  'scoop bucket add darkprince558 https://github.com/darkprince558/homebrew-tap\nscoop install darkprince558/jend'
const shellInstall = 'curl -fsSL https://www.jend.app/install.sh | sh'
const methods = {
  macOS: ['Homebrew', 'Installer', 'Download'],
  Windows: ['Download', 'Scoop'],
  Linux: ['Installer', 'Homebrew', 'Download'],
} as const
type Action = 'Install' | 'Update' | 'Uninstall'
type Method = (typeof methods)[System][number]
const release = 'https://github.com/darkprince558/JEND/releases/latest/download/'

function Setup({
  system,
  action,
  onAction,
}: {
  system: System
  action: Action
  onAction: (action: Action) => void
}) {
  const nearby = new URLSearchParams(location.search).get('for') === 'nearby'
  const remove = action === 'Uninstall'
  const windows = system === 'Windows'
  const mac = system === 'macOS'
  const [method, setMethod] = useState<Method>(methods[system][0])
  const direct = method === 'Download'
  const script = method === 'Installer'
  const terminal = windows ? 'PowerShell' : 'Terminal'
  const architectures = mac ? ['arm64', 'x86_64'] : ['x86_64', 'arm64']
  const processorHint = mac
    ? 'Find your chip in Apple menu → About This Mac.'
    : windows
      ? 'Check System type in Settings → System → About.'
      : 'Run uname -m in Terminal. Choose ARM64 for aarch64.'
  const downloads = (
    <div className="actions">
      {architectures.map((arch) => (
        <a
          key={arch}
          className="secondary"
          href={
            release +
            'jend_' +
            (mac ? 'Darwin' : system) +
            '_' +
            arch +
            (windows ? '.zip' : '.tar.gz')
          }
        >
          <Download />
          {arch === 'arm64' ? (mac ? 'Apple silicon' : 'ARM64') : mac ? 'Intel' : 'x64'}
        </a>
      ))}
    </div>
  )
  const executable = direct
    ? windows
      ? '.\\jend.exe'
      : './jend'
    : script
      ? '"$HOME/.local/bin/jend"'
      : 'jend'
  return (
    <>
      {action !== 'Install' ? (
        <>
          {!remove && (
            <p>
              Use your original install method. On v2.9 or later, <b>jend update --check</b> checks
              for updates without installing.
            </p>
          )}
          {!windows && (
            <>
              <div className="setup-step">
                <h2>Installer</h2>
                <Command value={remove ? shellInstall + ' -s -- --uninstall' : shellInstall} />
              </div>
              <div className="setup-step">
                <h2>Homebrew</h2>
                <Command value={remove ? 'brew uninstall jend' : 'brew upgrade jend'} />
              </div>
            </>
          )}
          {windows && (
            <div className="setup-step">
              <h2>Scoop</h2>
              <Command value={remove ? 'scoop uninstall jend' : 'scoop update jend'} />
            </div>
          )}
          <div className="setup-step">
            <h2>Direct download</h2>
            {remove ? (
              <p>
                Delete <b>{windows ? 'jend.exe' : 'jend'}</b> from the extracted folder.
              </p>
            ) : (
              <>
                {downloads}
                <p>
                  Extract to a new folder and run{' '}
                  <b>{windows ? '.\\jend.exe' : './jend'} version</b> there. Close JEND and replace
                  only the old executable.
                </p>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="setup-step">
            <h2>
              <span>1</span>
              {direct
                ? 'Download for your chip'
                : script
                  ? 'Run in Terminal'
                  : 'Run in ' + terminal + ' with ' + method}
            </h2>
            {direct ? (
              <>
                {downloads}
                <small>{processorHint}</small>
              </>
            ) : (
              <Command value={windows ? scoop : script ? shellInstall : brew} />
            )}
          </div>
          <div className="setup-step">
            <h2>
              <span>2</span>
              {direct
                ? 'Open ' + terminal + ' in the extracted folder'
                : nearby
                  ? 'Start Nearby'
                  : 'Send your first file'}
            </h2>
            <Command value={executable + (nearby ? ' nearby' : ' send')} />
            {nearby ? (
              <p>Open the private link and keep the terminal running on both computers.</p>
            ) : (
              <p>
                Select <b>File</b> and press <b>Enter</b> to browse.
              </p>
            )}
          </div>
        </>
      )}
      <div className="install-methods">
        {action === 'Install' &&
          methods[system].map(
            (choice) =>
              choice !== method && (
                <button
                  key={choice}
                  type="button"
                  className="plain"
                  onClick={() => setMethod(choice)}
                >
                  {choice}
                </button>
              ),
          )}
        {action === 'Install' ? (
          <>
            <button type="button" className="plain" onClick={() => onAction('Update')}>
              Update
            </button>
            <button type="button" className="plain" onClick={() => onAction('Uninstall')}>
              Uninstall
            </button>
          </>
        ) : (
          <button type="button" className="plain" onClick={() => onAction('Install')}>
            Back to install
          </button>
        )}
      </div>
    </>
  )
}

export default function Install({ embedded = false }: { embedded?: boolean }) {
  const [system, setSystem] = useState(computer)
  const [action, setAction] = useState<Action>('Install')
  return (
    <Shell embedded={embedded}>
      <section className="window install">
        <h1 aria-live="polite">{action} JEND CLI</h1>
        <div className="platforms" role="group" aria-label="Computer operating system">
          {systems.map((os) => (
            <button
              key={os}
              type="button"
              aria-pressed={system === os}
              onClick={() => setSystem(os)}
            >
              {os}
            </button>
          ))}
        </div>
        {system ? (
          <Setup key={system} system={system} action={action} onAction={setAction} />
        ) : (
          <p>Choose your computer’s operating system.</p>
        )}
      </section>
    </Shell>
  )
}
