<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="FullLogoDark.png">
    <img src="FullLogoLight.png" alt="JEND" width="240">
  </picture>
</p>

# JEND

Send files, folders and text between devices. **[Open jend.app](https://www.jend.app/)** on both devices to start in a browser. No account or installation required.

[Install the CLI](#installation) · [Send from a terminal](#quick-start) · [Set up Nearby](#nearby) · [CLI reference](docs/CLI_REFERENCE.md)

## Browser transfers

Open [JEND](https://www.jend.app/) in a recent browser on each device.

### Send with a code or link

1. **Send** — Drop files into the window or select **Choose files**, **Folder** or **Text**. Check the selection and choose **Get code**.
2. **Receive** — Open the shared link, scan the QR with your camera, or enter the code in **Receive**. Choose **Join transfer**.
3. **Save** — Choose **Save file** or **Copy text**. For transfers up to 512 MiB, confirmation means the other browser received the data in memory. Save it before closing the tab. For a larger file, choose a destination before the transfer starts. JEND confirms delivery after the write finishes.

Share the code privately and keep both tabs open. Unclaimed codes expire after four minutes. Ask for a fresh code if a transfer ended.

JEND tries to connect directly. When school or work Wi-Fi blocks that route, the website can relay encrypted WebRTC traffic through Cloudflare TURN, including over TLS on port 443. If your network blocks both routes, use another approved network or ask your administrator.

**Camera** captures a photo and **Scan document** creates a JPEG or a multi-page PDF. Supported browsers can also extract text or read a QR code from a photo. For folders, choose ZIP compression and rename the archive before sharing.

For a conversation, choose **Chat → Start chat**. Share the invite link, QR or chat code with the other person. You can both send messages and files.

Switch between **Transfer**, **Chat** and **Nearby** without losing a draft or interrupting an open transfer or chat. Keep the browser tab open. Switching away from the camera stops it until you resume.

### Retro console

Open the [retro console](https://www.jend.app/console) from the **…** menu. Press **A** to send, **B** to receive, or **Phone** to pair a camera. You can also paste a transfer code at the prompt. Use the arrow keys on the tab bar to switch screens. The expand icon gives the screen more space, and **Esc** brings the controls back.

### Send photos from a phone to a laptop

1. On the laptop, open **Receive**. Use your phone’s camera to scan the QR code on the laptop, then open the link.
2. On the phone, choose **Camera**, **Photo library**, **Scan document** or **Text**, then tap **Send**.
3. On the laptop, choose **Copy image**, **Copy text** or **Save file**, depending on the item and browser.

Keep both tabs open to send more photos over the same connection. You only need to scan once.

<details>
<summary>Limits for transfers by code or link</summary>

- Browser-to-browser transfers up to 512 MiB use memory. For a larger single file, including files over 1 TB, receive in desktop Chrome or Edge. Choose a destination when prompted and keep both tabs open. JEND streams directly to disk over a direct connection. Browser transfers restart from the beginning after an interruption.
- For resume support use [native transfers](docs/LARGE_TRANSFERS.md) with JEND v2.9.0 or later on both computers.
- Folders and multiple files become one ZIP, up to 2,000 files and 128 MiB total. Folder paths are preserved. Empty folders are omitted.
- Text up to 48,000 UTF-8 bytes.

</details>

## Installation

[Get the CLI](https://www.jend.app/install) picks instructions for your computer. The published packages currently install [v2.9.0](https://github.com/darkprince558/JEND/releases/tag/v2.9.0). For browser transfers, simply [open JEND](https://www.jend.app/).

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

Download the [Windows x64 ZIP](https://github.com/darkprince558/JEND/releases/download/v2.9.0/jend_Windows_x86_64.zip) or [Windows ARM64 ZIP](https://github.com/darkprince558/JEND/releases/download/v2.9.0/jend_Windows_arm64.zip). Check **Settings → System → About → System type** if unsure. Extract the ZIP, open PowerShell in that folder and run `.\jend.exe send`. Use `.\jend.exe` in place of `jend` below.

With [Scoop](https://scoop.sh/) installed, run these commands in PowerShell instead.

```powershell
scoop bucket add darkprince558 https://github.com/darkprince558/homebrew-tap
scoop install darkprince558/jend
jend send
```

### Update

Use the same method you installed with. Updating a published package gives you the latest release. A new website deployment does not change the installed CLI.

**Upgrading from v2.8.1 or earlier?** Use your original installation method below. Older built-in updaters lack the current checksum checks and can invalidate installer receipts.

On v2.9.0 or later, `jend update --check` compares versions without installing. Standalone users can run `jend update`. JEND checks the archive size and SHA-256 against both the release metadata and checksum list. Package-managed installations show the corresponding upgrade command. For a separate build provenance check, run `gh attestation verify FILE --repo darkprince558/JEND` on the downloaded package.

| Installation | Update |
| --- | --- |
| Linux or macOS installer | Run the installer again. It verifies the download before replacing a managed copy. |
| Homebrew | `brew update && brew upgrade jend` |
| Scoop | `scoop update jend` |
| Downloaded archive | Download the correct [latest release](https://github.com/darkprince558/JEND/releases/latest), verify its checksum, extract into a new folder and run the new binary with `--help` before replacing the old one. |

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

[Release assets](https://github.com/darkprince558/JEND/releases/tag/v2.9.0) include `.deb` for Debian and Ubuntu, `.rpm` for Fedora and `.apk` for Alpine. Use `amd64` for Intel or AMD x64 and `arm64` for 64-bit ARM. Compare downloads with the [release checksums](https://github.com/darkprince558/JEND/releases/download/v2.9.0/checksums.txt).

To inspect the script before running it, open [scripts/install.sh](scripts/install.sh) in a checkout and run `sh scripts/install.sh`. It requires curl, tar, install and either sha256sum or shasum. For offline removal, run `sh scripts/install.sh --uninstall`. If you set `JEND_INSTALL_DIR` to a custom absolute path, use that same directory for removal. The script leaves unmanaged and modified binaries alone.

To build the CLI from source, install [Go 1.24.2 or newer](go.mod), open a checkout of the version you want and run `go install ./cmd/jend` from the repository root. Make sure your Go binary directory is on PATH.

</details>

## Quick start

Run this in Terminal or PowerShell to open the send menu.

```sh
jend send
```

Select **File** with the arrow keys, press **Enter** and choose a file. Leave the terminal open. On the second computer, run `jend receive happy-delta-seven` with the **actual three-word code** shown by the sender. Approve the file when prompted. The default destination is the receiving terminal’s current directory.

### Share with a phone

Only the computer needs the CLI. Connect both devices to the same trusted Wi-Fi. Replace `report.pdf` with your file path. Local QR uses HTTP by default. Keep the link private and stop sharing with Ctrl+C.

| Direction | Run on the computer | On the phone |
| --- | --- | --- |
| Computer → phone | `jend send --qr --qr-mode local report.pdf` | Scan the QR and save the file. |
| Phone → computer | `jend receive --qr --qr-mode local --dir "Trip photos"` | Scan the QR, select files and send. Check the computer for an approval prompt. |

### If a direct transfer stalls

If the computers cannot discover each other, try `jend receive happy-delta-seven --host 100.101.102.103` with the real code and the sender’s LAN or Tailscale address. See the [CLI reference](docs/CLI_REFERENCE.md) for paths, ports, IPv6 and QR settings.

## Nearby

**Nearby requires the CLI on both computers.** The browser alone cannot discover devices on your network.

1. [Install JEND](https://www.jend.app/install?for=nearby) on both computers and run `jend nearby` on each.
2. Open each private dashboard URL on the computer that printed it. Leave both terminals running. Anyone with the URL can control that inbox.
3. Select the other device, compare the full fingerprints on both screens, then send a file or text. Approve it on the receiving computer.

See [Nearby](docs/NEARBY.md) for manual pairing, favorites, PINs, queued delivery and clipboard sharing.

## More commands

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

- **Browser sharing** uses WebRTC. `jend send --web report.pdf` requires the browser and CLI to use the same WebSocket signaling service. Enter the six-character code exactly as printed. Cloud QR (`--qr-mode cloud`) uses separate infrastructure and requires a compatible hosted client.
- **Direct CLI transfers** use QUIC. See [native connectivity](docs/NATIVE_CONNECTIVITY.md) for discovery, connection paths and relay requirements.
- **S3 delivery** uses `jend send --s3 data.tar.gz` with configured storage and compatible clients on both sides. The receiver writes a receipt after saving. The pickup window is ten minutes. Anyone holding the private `s3v1-` code can read the file and authenticate a receipt.
- **Local testing** — Follow the [release checks](docs/RELEASE_CHECKS.md) to run a local browser pair, test CLI interoperability and review outstanding device checks.

[Architecture](docs/ARCHITECTURE.md) · [Troubleshooting](docs/DEBUGGING.md) · [Vault](docs/VAULT.md) · [Deployment](docs/DEPLOYMENT.md)
