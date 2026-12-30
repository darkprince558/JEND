import { ChevronDown } from 'lucide-react'
import { Shell } from './Shell'
import { Command } from './Install'
import './QuickStart.css'

export function QuickStart() {
  return (
    <Shell>
      <section className="window guide">
        <h1>Help</h1>
        <details>
          <summary>
            Chat or Tunnel
            <ChevronDown />
          </summary>
          <p>
            Use <a href="/connect">Chat</a> for conversations or <a href="/tunnel">Tunnel</a> for
            file sharing. Both require a relay. Compare each guest alias with your invitee before
            approving. Messages, filenames and file contents can still identify you.
          </p>
          <p>
            Invite up to seven others within 4½ minutes. Choose Everyone or a guest, then type or
            drop files. Keep the room open and download temporary files before leaving.
          </p>
          <p>
            In a compatible terminal, use the copied CLI command. Type /help inside the room for
            file and recipient controls.
          </p>
        </details>
        <details>
          <summary>
            Phone to laptop
            <ChevronDown />
          </summary>
          <p>
            Open <a href="/receive">Receive</a> on your laptop. Scan the QR with your phone. Choose{' '}
            <b>Upload photo</b>, <b>Files</b>, <b>Camera</b>, <b>Scan document</b> or <b>Text</b>{' '}
            for a note or link. Tap <b>Send</b>. Select <b>Copy image</b> on your laptop to paste it
            into another app.
          </p>
          <p>
            Keep both tabs open to send more. A session holds up to 50 items or 128 MiB. Save
            anything you want to keep before disconnecting.
          </p>
        </details>
        <details>
          <summary>
            Scan documents, text or QR codes
            <ChevronDown />
          </summary>
          <p>
            Select <b>Remove metadata</b> to send renamed, locally rebuilt copies of photos and PDFs.
            PDFs become image-only. Anything visible on the page stays visible.
          </p>
          <p>
            Choose <b>Scan</b> and hold the page still, or tap <b>Auto</b> for manual capture.
            Adjust the corners, then choose <b>Add page</b> or <b>Use PDF</b>. For printed English
            text or QR codes, select a photo, then choose <b>Scan text &amp; QR</b>. Check the
            result before sending.
          </p>
        </details>
        <details>
          <summary>
            Send between browsers
            <ChevronDown />
          </summary>
          <p>
            Choose files, a folder or text, then select <b>Get code</b>. On the other device, scan
            the QR code or open <a href="/receive">Receive</a> and paste the code. Keep both tabs
            open until the transfer finishes.
          </p>
          <p>
            Open <b>Options</b> to set a size limit or choose a connection. On Send, set up to ten
            shares and give each recipient a fresh code. Choose <b>File options</b> after adding
            files to rename, zip or convert supported photos. On Receive, choose which items to
            accept. These preferences last until you reload.
          </p>
          <p>
            Choose <b>Save file</b> or <b>Copy text</b> on the receiving device. Only open files you
            expect.
          </p>
        </details>
        <details>
          <summary>
            Code doesn’t work
            <ChevronDown />
          </summary>
          <p>
            Transfer codes work once and expire after four minutes. Check capitalization or ask for
            a fresh link. Use <a href="/connect">Chat</a> for chat invites.
          </p>
        </details>
        <details>
          <summary>
            File and text limits
            <ChevronDown />
          </summary>
          <p>
            For files over 512 MiB, receive directly in desktop Chrome or Edge, or use the
            <a href="/install"> CLI</a> to resume interrupted transfers. ZIPs can contain up to
            2,000 files totaling 128 MiB. Text is limited to 48 KB.
          </p>
        </details>
        <details>
          <summary>
            Phone to computer with the CLI
            <ChevronDown />
          </summary>
          <p>
            On the same trusted Wi-Fi, run this on the computer. Scan the QR with your phone, send
            files and check the computer for approval.
          </p>
          <Command value="jend receive --qr --qr-mode local" />
        </details>
        <details>
          <summary>
            Computer to phone with the CLI
            <ChevronDown />
          </summary>
          <p>
            On the computer, replace report.pdf with your file path. Use the same trusted Wi-Fi and
            scan the QR with your phone.
          </p>
          <Command value="jend send --qr --qr-mode local report.pdf" />
        </details>
        <details>
          <summary>
            QR link won’t open
            <ChevronDown />
          </summary>
          <p>
            Keep the terminal open and try the address it printed. Guest Wi-Fi can block
            connections. On different networks, use <a href="/">browser transfer</a>.
          </p>
          <a href="/qr/upload.html">Legacy cloud upload code</a>
        </details>
      </section>
    </Shell>
  )
}
