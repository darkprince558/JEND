import { useState } from 'react'
import './QuickStart.css'

export function QuickStart() {
  const [fromPhone, setFromPhone] = useState(true)

  return (
    <main className="quick-start">
      <div className="guide">
        <header>
          <strong>JEND</strong>
          <a href="https://github.com/darkprince558/JEND#installation">Install on computer</a>
        </header>
        <h1>Share files by QR code</h1>
        <p>Use the same trusted Wi-Fi for local transfers. Only the computer needs JEND.</p>
        <fieldset>
          <legend>Which way are you sending?</legend>
          <div className="directions">
            <label>
              <input type="radio" name="direction" checked={fromPhone} onChange={() => setFromPhone(true)} />
              Phone → Computer
            </label>
            <label>
              <input type="radio" name="direction" checked={!fromPhone} onChange={() => setFromPhone(false)} />
              Computer → Phone
            </label>
          </div>
        </fieldset>
        <ol aria-live="polite" aria-atomic="true">
          <li>
            <h2>On your computer</h2>
            <p>Run this in Terminal or PowerShell. Keep the window open.</p>
            <code>{fromPhone ? 'jend receive --qr' : 'jend send --qr --qr-mode local report.pdf'}</code>
            {!fromPhone && <p>Replace <samp>report.pdf</samp> with your file’s path.</p>}
          </li>
          <li>
            <h2>On your phone</h2>
            <p>Scan the QR code with your camera and open the link. {fromPhone
              ? 'Choose files, send them, then check the computer for an approval prompt.'
              : 'Check the filename and size before downloading.'}</p>
          </li>
        </ol>
        <details>
          <summary>Can’t open the QR link?</summary>
          <p>Open the exact URL shown in the terminal. Guest networks can block devices from reaching
            one another. Try a shared private network and scan a fresh code.</p>
        </details>
        <details>
          <summary>On different networks?</summary>
          <p>To send from your phone, run this on the receiving computer.</p>
          <code>jend receive --qr --qr-mode cloud</code>
          <p>Scan the new QR code or enter the six-character code below. Keep the link and code private.</p>
        </details>
        <details>
          <summary>How do I find my computer?</summary>
          <p>The QR link chooses the computer. This page doesn’t scan for nearby devices
            or show whether traffic uses Tailscale or a relay.</p>
        </details>
        <a className="cloud-link" href="/qr/upload.html">Enter a cloud upload code <span aria-hidden="true">→</span></a>
      </div>
    </main>
  )
}
