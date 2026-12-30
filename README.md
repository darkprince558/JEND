<p align="center">
  <a href="https://www.jend.app/jend-demo.mp4">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/media/night.png">
      <img src="docs/media/day.png" width="100%" alt="JEND — Watch the 22-second demo of a file transfer, the retro console and phone pairing">
    </picture>
  </a>
</p>

<p align="center">
  <strong>Send files, folders, photos and text between devices.</strong><br>
  Open JEND in two browsers. No account or installation needed.
</p>

<p align="center">
  <a href="https://www.jend.app/"><strong>Open&nbsp;JEND</strong></a> ·
  <a href="https://www.jend.app/console">Console</a> ·
  <a href="#installation">Get&nbsp;CLI</a> ·
  <a href="#nearby">Nearby</a>
</p>

## Browser transfers

### Send with a code or link

1. **On the first device**, drop a file into [JEND](https://www.jend.app/) and choose **Get code**.
2. **On the other device**, open the shared link, scan the QR code or enter the code in [Receive](https://www.jend.app/receive). Choose **Join transfer**.
3. Choose **Save file** or **Copy text**. Keep both tabs open until the transfer finishes.

<p align="center">
  <a href="https://www.jend.app/">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/browser.png">
      <img src="docs/media/send.gif" width="680" alt="Dropping Field notes.md into JEND and choosing Get code reveals a one-time code and QR link">
    </picture>
  </a>
</p>

Share the code privately. Unused codes expire in four minutes. If someone has already joined, start a new transfer for the next person.

### On restricted Wi-Fi

If a code won’t connect, use an encrypted HTTPS link where file sharing is permitted. You can also start here without trying a code first.

1. Choose a file, photo, scan or text in [Transfer](https://www.jend.app/). Select **Use HTTPS → Create private link**.
2. Scan the QR code or send the link privately. On the other device, choose **Receive securely**, then save or copy the result.

The first person with the link can claim it. The key travels in the link. JEND temporarily holds encrypted data for up to five minutes and removes the payload on receipt or cancellation. Keep the sending tab open to see confirmation. The receiver still needs to save the file.

**One recipient · up to 8 MiB · no WebRTC, TURN or WebSockets required.** Use the default transfer settings. Approval, custom expiry and forced routes stay with code transfers. Chat, Tunnel and live phone pairing still need their usual connections. HTTPS access and [service limits](docs/DEPLOYMENT.md#one-time-https-links) apply.

### Retro console

The [retro console](https://www.jend.app/console) accepts the same code. Press <kbd>B</kbd> to receive, or type `receive` followed by the code and press <kbd>Enter</kbd>. Here’s the other end of the transfer above.

<p align="center">
  <a href="https://www.jend.app/console">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/retro.png">
      <img src="docs/media/console.gif" width="680" alt="Entering the sender’s code on the green console screen, joining the transfer and saving Field notes.md">
    </picture>
  </a>
</p>

Press <kbd>A</kbd> to send. **Phone** opens a pairing QR code. Use the arrow keys on the tab bar to switch screens and <kbd>Esc</kbd> to leave focus mode.

[Browser screenshot](docs/media/browser.png) · [Console screenshot](docs/media/retro.png) · [Watch the full demo](https://www.jend.app/jend-demo.mp4)

### Send photos from a phone to a laptop

1. On your laptop, open [Receive](https://www.jend.app/receive). Scan the QR code with your phone or tablet.
2. Choose **Upload photo** for a saved image, **Files** for any file, **Camera** for a new photo, **Scan document** for a PDF or **Text** for a note or link. Multiple selections travel in one editable ZIP. Review it and tap **Send**.
3. On your laptop, choose **Copy image** and paste it into ChatGPT, a document or a message. You can also **Save file**.

[![A phone sharing Moonrise.png and a laptop displaying the transferred image with Copy image selected](docs/media/phone-to-laptop.png)](https://www.jend.app/receive)

Scan once and keep sending. To start on your phone without pairing, open [Send](https://www.jend.app/) and choose **Photos** or **Camera**. For printed notes or a QR code in a photo, choose **Scan text & QR** and copy the result. Availability depends on your browser.

**Scanning a page?** Keep all four edges in view. Tap **Auto** to switch to manual capture or use the gallery icon to import a page. Detection and straightening run on your device. Choose **JPG** for a single image.

**Remove metadata** before sharing photos or PDFs. Turn it on before **Get code** or **Send**. In Chat or Tunnel, turn it on before attaching files. JEND rebuilds copies locally, drops original filenames and folder paths, and leaves your originals untouched. An unsupported file stops the whole batch.

- Photos become JPEG or PNG stills. The browser must be able to decode the source. Imported photos support up to 32 MiB and 16 megapixels.
- Imported PDFs become image-only documents. Text selection, working links, interactive forms and digital signatures are lost. Use up to 32 pages and 32 MiB. Fonts and annotations may look different.
- Visible faces, handwriting, addresses and other identifying content remain. The option applies to file contents and names. It does not hide network traffic or destination details.

**Checking your network?** Open **… → Check connection** on both devices. The first check measures the signaling connection and tests the HTTPS endpoint without uploading a file. Choose **Test relay** to check whether this device can reach a TURN relay without joining a room or sending a file. Chat and Tunnel need both checks to pass on both devices. Longer transfers show a speed graph and the route when available. Wait for the receipt before closing the tab.

**If a tab reloads**, phone pairing tries to reconnect for 25 seconds. Chat and Tunnel can rejoin within 30 seconds while the invite is open and a previous participant remains. Recovery uses temporary connection details in that tab. Save received items before reloading. Unsent drafts and received files in the reloaded tab are cleared. For a one-off transfer, select the content again and share a fresh code.

### Folders, scans and chat

| To share | Choose |
| --- | --- |
| A folder | **Folder** → edit names, choose compression and name the ZIP → **Get code** |
| A document | **Scan** → hold still for automatic capture → adjust corners → **Add page** or **Use PDF** |
| A snippet | **Text** → type or paste → **Get code** |
| A conversation | **Chat** → **Start chat** → share the private invite |
| An open file exchange | **Tunnel** → **Create tunnel** → invite people and drop files |

The [new room protocol](docs/ROOMS.md) supports up to eight browsers and terminals together. Chat and Tunnel require a relay and host approval. Compare your temporary alias with the host before joining. Update every terminal to v2.11.0 or later and use matching web signaling.

**Transfer → Options** sets share count, code style and expiry, size limits and connection preferences. After choosing files, use **File options** for naming, ZIP settings and compatible photo conversions. On Receive you can restrict accepted content and edit a local copy before saving.

Switch between **Transfer**, **Tunnel**, **Chat** and **Nearby** without losing drafts or interrupting an active transfer or chat. Switching away from the camera stops it until you resume.

<details>
<summary><strong>Transfer limits, receipts and restricted Wi-Fi</strong></summary>

- **Files up to 512 MiB** arrive in browser memory. A receipt means the other browser has the bytes. Save the file before closing the tab.
- **Larger single files** need a direct connection and a desktop Chrome or Edge receiver. Choose where to save first. JEND streams to disk and confirms the completed write. An interrupted browser transfer restarts from the beginning. For resumable or terabyte-scale transfers, see [large files](docs/LARGE_TRANSFERS.md).
- **Folders and batches** support up to 2,000 files and 128 MiB total. ZIPs preserve paths and omit empty folders.
- **Transfer → Text** supports up to 48,000 UTF-8 bytes. New Chat and Tunnel rooms stream attachments to disk or browser storage, with no cumulative attachment cap.
- **School or work Wi-Fi** can block direct connections. For eligible transfers, JEND can relay encrypted WebRTC traffic through Cloudflare TURN over TLS on port 443. Some networks allow web pages but block WebSockets or TURN. A relay check can confirm access from one device, but only a completed transfer confirms the whole route. If code transfers fail, try [an HTTPS link](#on-restricted-wi-fi). If JEND or uploads are blocked, ask your administrator.

</details>

## Installation

[Get the CLI](https://www.jend.app/install) shows instructions for your computer. Use it for [Nearby](#nearby), [resumable transfers](docs/LARGE_TRANSFERS.md) or sending files from the terminal.

[Linux](#linux) · [macOS](#macos) · [Windows](#windows) · [First transfer](#quick-start) · [Update](#update) · [Uninstall](#uninstall) · [v2.11.0 downloads](https://github.com/darkprince558/JEND/releases/tag/v2.11.0)

### Linux

Run this in Terminal. It also works on macOS without Homebrew.

```sh
curl -fsSL https://www.jend.app/install.sh | sh
"$HOME/.local/bin/jend" send
```

The [installer](scripts/install.sh) selects x64 or ARM64, verifies the release SHA-256 checksum and installs to `~/.local/bin` without sudo or shell profile edits. Run the first command again to update. If your terminal cannot find `jend`, use `export PATH="$HOME/.local/bin:$PATH"` for the current session.

### macOS

With [Homebrew](https://brew.sh/) installed, run this in Terminal. Linux users with Homebrew can use the same command.

```sh
brew install darkprince558/tap/jend
jend send
```

### Windows

Download the [Windows x64 ZIP](https://github.com/darkprince558/JEND/releases/download/v2.11.0/jend_Windows_x86_64.zip) or [Windows ARM64 ZIP](https://github.com/darkprince558/JEND/releases/download/v2.11.0/jend_Windows_arm64.zip). Check **Settings → System → About → System type** if unsure. Extract the ZIP, open PowerShell in that folder and run `.\jend.exe send`. Use `.\jend.exe` in place of `jend` below.

With [Scoop](https://scoop.sh/) installed, run these commands in PowerShell instead.

```powershell
scoop bucket add darkprince558 https://github.com/darkprince558/homebrew-tap
scoop install darkprince558/jend
jend send
```

### Update

Use the same method you installed with. Updating the website leaves your installed CLI unchanged.

**Upgrading from v2.8.1 or earlier?** Use your original installation method below. Older built-in updaters lack the current checksum checks and can invalidate installer receipts.

On v2.9.0 or later, run `jend update --check` to check your version. Standalone users can run `jend update`. Package-managed installations show the corresponding upgrade command.

| Installation | Update |
| --- | --- |
| Linux or macOS installer | Run the installer again. It verifies the download before replacing a managed copy. |
| Homebrew | `brew update && brew upgrade jend` |
| Scoop | `scoop update jend` |
| Downloaded archive | Download the correct [latest release](https://github.com/darkprince558/JEND/releases/latest), verify its checksum, extract into a new folder and run the new binary with `--help` before replacing the old one. |

<details>
<summary>Verify a download</summary>

The standalone updater checks archive size and SHA-256 against the release metadata and checksum list. For an independent provenance check, replace `FILE` with the downloaded package path.

```sh
gh attestation verify FILE --repo darkprince558/JEND
```

</details>

### Uninstall

Close JEND first. Use the same method you installed with. Keep your transfers and settings.

| Installation | Removal |
| --- | --- |
| Linux or macOS user installer | `curl -fsSL https://www.jend.app/install.sh \| sh -s -- --uninstall` |
| Homebrew | `brew uninstall jend` |
| Scoop | `scoop uninstall jend` |
| ZIP or standalone binary | Delete only the extracted `jend.exe` or `jend` file. |
| Linux package | Use `sudo apt remove jend`, `sudo dnf remove jend` or `sudo apk del jend` with the original package manager. |

<details>
<summary>Linux packages, local installer and Go</summary>

[Release assets](https://github.com/darkprince558/JEND/releases/tag/v2.11.0) include `.deb` for Debian and Ubuntu, `.rpm` for Fedora and `.apk` for Alpine. Use `amd64` for Intel or AMD x64 and `arm64` for 64-bit ARM. Compare downloads with the [release checksums](https://github.com/darkprince558/JEND/releases/download/v2.11.0/checksums.txt).

To inspect the script before running it, open [scripts/install.sh](scripts/install.sh) in a checkout and run `sh scripts/install.sh`. It requires curl, tar, install and either sha256sum or shasum. For offline removal, run `sh scripts/install.sh --uninstall`. If you set `JEND_INSTALL_DIR` to a custom absolute path, use that same directory for removal. The script leaves unmanaged and modified binaries alone.

To build the CLI from source, install [Go 1.24.2 or newer](go.mod), open a checkout of the version you want and run `go install ./cmd/jend` from the repository root. Make sure your Go binary directory is on PATH.

</details>

## Quick start

**Using v2.11.0 on different networks?** Run `jend send --web report.pdf` and enter the code at [Receive](https://www.jend.app/receive). The old default AWS identity pool is unavailable. Native cross-network transfers need the updated source on **both** computers. See [native connectivity](docs/NATIVE_CONNECTIVITY.md). Local discovery and explicit addresses still work independently.

Run this in Terminal or PowerShell to open the send menu.

```sh
jend send
```

Select **File** with the arrow keys, press **Enter** and choose a file. Leave the terminal open. On the second computer, run `jend receive CODE` with the **private code** shown by the sender. Update both clients before using an `n1-` code. Clients through v2.10.0 can forward it to discovery services. Approve the file when prompted. The default destination is the receiving terminal’s current directory.

### Share with a phone

Only the computer needs the CLI. Connect both devices to the same trusted Wi-Fi. Replace `report.pdf` with your file path. Local QR requires a matching trusted TLS certificate and key by default. Replace the certificate paths and hostname below with your own. A share defaults to one item and five minutes. See [local QR security](docs/QR_SECURITY.md) for setup and the explicit HTTP exception. For a phone without a trusted local certificate, use [web Transfer](https://www.jend.app/).

| Direction | Run on the computer | On the phone |
| --- | --- | --- |
| Computer → phone | `jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com report.pdf` | Scan the QR and save the file. |
| Phone → computer | `jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com --dir "Trip photos"` | Scan the QR, select files and send. Check the computer for an approval prompt. |

### If a direct transfer stalls

If the computers cannot discover each other, try `jend receive CODE --host 100.101.102.103` with the real code and the sender’s LAN or Tailscale address. See the [CLI reference](docs/CLI_REFERENCE.md) for paths, ports, IPv6 and QR settings.

## Nearby

**Nearby requires the CLI on both computers.** The browser alone cannot discover devices on your network.

1. [Install JEND](https://www.jend.app/install?for=nearby) on both computers and run `jend nearby` on each.
2. Open each private dashboard URL on the computer that printed it. Leave both terminals running. Anyone with the URL can control that inbox.
3. Select the other device, compare the full fingerprints on both screens, then send a file or text. Approve it on the receiving computer.

See [Nearby](docs/NEARBY.md) for manual pairing, favorites, PINs, queued delivery and clipboard sharing.

## More commands

[Full CLI reference](docs/CLI_REFERENCE.md)

| Goal | Command |
| --- | --- |
| Send several paths as one ZIP | `jend send notes.txt schema.sql diagram.png` |
| Send text | `jend send --text "Hello"` |
| Pipe text from another command | `git log --oneline -10 \| jend send` |
| Skip sender history and clipboard copying | `jend send --incognito secret.txt` |
| Review local transfer history | `jend history` |
| Choose a terminal theme | `jend theme` |
| Configure a custom TURN relay | `jend config set-relay` |
| List commands or flags | `jend --help` or `jend send --help` |

Use `--yes` only when you trust the sender. Direct headless receives skip the interactive approval prompt. Check files before opening them.

## Development and compatibility

The following guidance applies to the current checkout. Check the receiving client and service configuration before using an older release.

- **HTTPS links** work between browsers and the [CLI built from this checkout](docs/CLI_REFERENCE.md#one-time-https-links). The packaged v2.11.0 CLI predates this feature.
- **Browser code sharing** uses WebRTC. `jend send --web report.pdf` requires the browser and CLI to use the same WebSocket signaling service. Use the eight-character code in either case or select High security for an exact 24-character code with sender approval. See [transfer settings](docs/CLI_REFERENCE.md#transfer-security). Cloud QR sends now use the hosted browser transfer by default. For phone uploads, open [Receive](https://www.jend.app/receive) on the computer.
- **Direct CLI transfers** use QUIC. See [native connectivity](docs/NATIVE_CONNECTIVITY.md) for discovery, connection paths and relay requirements.
- **S3 delivery** requires a separately configured identity pool and bucket. See [CLI configuration](docs/CLI_REFERENCE.md). The old public AWS defaults are unavailable.
- **Local testing** — Follow the [release checks](docs/RELEASE_CHECKS.md) to run a local browser pair, test CLI interoperability and review outstanding device checks.

[Architecture](docs/ARCHITECTURE.md) · [Troubleshooting](docs/DEBUGGING.md) · [Vault](docs/VAULT.md) · [Deployment](docs/DEPLOYMENT.md)
