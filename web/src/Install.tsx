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
const release = 'https://github.com/darkprince558/JEND/releases/latest/download/'

function Setup({ system }: { system: System }) {
  const windows = system === 'Windows'
  const mac = system === 'macOS'
  const [direct, setDirect] = useState(windows)
  const manager = windows ? 'Scoop' : 'Homebrew'
  const terminal = windows ? 'PowerShell' : 'Terminal'
  const architectures = mac ? ['arm64', 'x86_64'] : ['x86_64', 'arm64']
  const processorHint = mac
    ? 'Find your chip in Apple menu → About This Mac.'
    : windows
      ? 'Check System type in Settings → System → About.'
      : 'Run uname -m in Terminal. Choose ARM64 for aarch64.'
  const executable = direct ? (windows ? '.\\jend.exe' : './jend') : 'jend'
  return (
    <>
      <div className="setup-step">
        <h2>
          <span>1</span>
          {direct ? 'Download for your chip' : 'Run in ' + terminal + ' with ' + manager}
        </h2>
        {direct ? (
          <>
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
            <small>{processorHint}</small>
          </>
        ) : (
          <Command value={windows ? scoop : brew} />
        )}
      </div>
      <div className="setup-step">
        <h2>
          <span>2</span>
          {direct ? 'Open ' + terminal + ' in the extracted folder' : 'Send your first file'}
        </h2>
        <Command value={executable + ' send'} />
        <p>
          Choose <b>File</b> with the arrow keys, then press <b>Enter</b> to browse.
        </p>
      </div>
      <button className="plain alternate" onClick={() => setDirect(!direct)}>
        {direct ? 'Install with ' + manager : 'Download without ' + manager}
      </button>
    </>
  )
}

export default function Install() {
  const [system, setSystem] = useState(computer)
  return (
    <Shell>
      <section className="window install">
        <h1>Install JEND CLI</h1>
        <div className="platforms" role="group" aria-label="Computer operating system">
          {systems.map((os) => (
            <button key={os} type="button" aria-pressed={system === os} onClick={() => setSystem(os)}>
              {os}
            </button>
          ))}
        </div>
        {system ? (
          <Setup key={system} system={system} />
        ) : (
          <p>Choose your computer’s operating system.</p>
        )}
      </section>
    </Shell>
  )
}
