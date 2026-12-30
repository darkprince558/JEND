# JEND CLI reference

Run `jend` for a quick start, `jend --help` for all commands, or
`jend send --help` and `jend receive --help` for the full flag lists.
Only `send` and `receive` open transfer menus without arguments.

## Group rooms

Run `jend tunnel` for two-way file sharing or `jend chat` for relay-only chat. Add a room code or invite link to join. See [Tunnel and Chat](ROOMS.md) for private recipients, file approval, privacy boundaries and setup.

## New local commands

Run [`jend nearby`](NEARBY.md) for the device picker, favorites, PINs, trusted file receipt, clipboard handoff and delivery queue. Use [`jend vault`](VAULT.md) for encrypted personal file snapshots. The web app accepts file batches and folders as ZIPs. The CLI web sender prints a QR link for the public site.

## Choose a transfer

| Goal | On the computer | On the other device |
| --- | --- | --- |
| Computer to computer | `jend send "Trip photos"` | `jend receive CODE` with the sender's actual code |
| Computer to iPhone | `jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com report.pdf` | Scan the QR or open the printed URL in Safari |
| iPhone to computer | `jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com --dir "Trip photos"` | Scan the QR, select the files and upload |
| Browser on another network | Use `jend receive --qr --qr-mode cloud` for browser uploads | Scan or enter the six-character code on the printed web page |

Keep the sender running. Share codes and URLs privately. Local QR requires HTTPS by default. Replace the example host and certificate paths with your own. See [local QR security](QR_SECURITY.md). Stop sharing with Ctrl+C.

## Direct transfers and discovery

Use one code argument and preserve its case. `receive --qr` opens an upload
page and takes no code. To join a CLI sender use `receive CODE`.

**Update both terminals first.** A current native sender creates a private
`n1-` invitation. Use `jend receive` and paste it in the prompt to avoid
saving the code in shell history. Older clients through v2.10.0 can forward
the code to discovery infrastructure. If you pasted it into an older client,
stop sharing and create a fresh invitation. Three-word codes from old senders
remain supported for compatibility and may reach discovery services.
Terminal `connect` uses separate `c1-` invitations. See [native authentication](ARCHITECTURE.md#1-native-authentication-and-trust).
For a browser recipient, choose `--web` or `--qr` explicitly.

If discovery fails, choose the **sender's** address explicitly. An IP address
or a DNS name works. With Tailscale connected on both computers, use the
sender's Tailscale IP or its machine name when MagicDNS is enabled. Replace
the sample addresses and code below.

```sh
jend send --port 9010 "Trip photos"
# On the receiving computer, choose one of these
jend receive CODE --host 100.101.102.103 --port 9010
jend receive CODE --host my-mac --port 9010
jend receive CODE --host fd7a:115c:a1e0::1 --port 9010
```

Pass the port separately. The direct UDP port defaults to 9000. Both bare and
bracketed IPv6 work, including a local interface scope such as `fe80::1%12`.
The receiver skips discovery with `--host`. This does not disable the
sender's discovery or other background checks. Check reachability and network
policy if direct connection fails. Guest Wi-Fi can isolate clients.

## Paths and text

Use native paths and quote spaces. For a Windows ZIP release, extract the
archive first. Run the following in PowerShell from the folder with
`jend.exe`. Use `jend` instead of `.\jend.exe` when it is on PATH.

```powershell
.\jend.exe send "C:\Users\Anish\Trip photos\東京.jpg"
.\jend.exe receive CODE --dir "$HOME\Downloads\Trip photos"
```

```sh
jend send -- -report.pdf
jend send "Trip photos/" notes.txt
jend send --text "Hello world"
cat notes.txt | jend send
jend receive CODE --dir "$HOME/Downloads"
```

- Put flags before `--` when a path starts with a dash.
- Explicit paths and `--text` are mutually exclusive. Either takes precedence
  over stdin. Direct text is limited to 1 MiB. Use paths for binary files.
- Multiple paths form one ZIP. A directory sent alone uses tar.gz. To
  compress a single file, choose `--tar` or `--zip`. On receive, `--unzip`
  requests automatic extraction for supported transfers.
- `--dir` names a directory, defaulting to the current directory.
  `--concurrency` sets the parallel stream count for large direct downloads
  and defaults to 4.
- `--s3` buffers one file up to 200 MiB. Both peers must use the new
  `s3v1-` code. Keep it private. Anyone holding it can read the file or
  authenticate a receipt. The receiver writes the receipt after saving.
  Clients enforce a 10-minute pickup window. Configure bucket lifecycle
  cleanup separately for both objects. Use `JEND_S3_BUCKET` to select a bucket.
- `--web` uses a six-character case-sensitive code and a WebSocket signaler.
  The browser acknowledges receipt in memory before you choose Save file.
  See [local checks](RELEASE_CHECKS.md) for the signaler settings.
  Choose at most one of `--qr`, `--web` and `--s3`.

## QR options

- `send --qr PATH` prompts for QR options unless a QR setting, port or
  `--headless` is supplied. `receive --qr` starts local uploads by default.
- `--qr-mode local` uses TCP port 9000 for downloads and 8888 for uploads.
  Set `--port` to change the local QR port.
- On a computer with several adapters, use `--qr-ip` to put **this
  computer's** LAN or Tailscale IP in the QR link. The address must be
  assigned locally. A phone using a Tailscale address needs access to that
  device through Tailscale. This flag only selects the advertised address.
  The local server still listens on all interfaces.
- `--qr-mode cloud` uses WebRTC and requires internet access for signaling.
- Local HTTPS requires a matching certificate chain and key. The phone must
  trust the certificate for the advertised address. Stop if it displays a warning.
- `--qr-expire` defaults to five minutes. Use `--qr-expire 10m` for a longer
  session. Passing `0` explicitly turns expiry off.
- `--qr-limit` defaults to one item locally. A downloaded file or text counts
  once. Each accepted upload, including text, uses one slot. Batches larger
  than the remaining allowance are refused. Use `--qr-limit 0` to remove
  the count limit. Cloud downloads do not support a count limit. Cloud uploads
  count files only and concurrent uploads may exceed the requested limit.
- Only share non-sensitive data over a trusted network if you explicitly
  select `--qr-insecure-http` or type `HTTP` after the interactive warning.
  Neither `--yes` nor `--headless` enables unencrypted transport.

```sh
jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-ip 100.101.102.103 --qr-expire 10m report.pdf
jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com --port 8088 --qr-limit 3
```

## Automation and privacy

- `--headless` skips the transfer menus and QR artwork. It still prints
  sensitive links or codes. Direct headless receives skip interactive
  approval. QR file uploads use a separate prompt. Use `--yes` or `-y`
  only to automatically accept files from trusted senders. QR text uses the same approval setting.
- `--incognito` combines `--no-history` and `--no-clipboard`. It does not
  clear terminal output or shell history.
- `--timeout 10m` sets how long the sender waits for direct or S3 pickup.
  QR expiry has its own flag.
- `--theme` overrides the saved display theme. Use `jend theme` for the picker.
- For a custom TURN relay, use `--relay-url`, `--relay-user` and
  `--relay-pass`. Command-line credentials can appear in shell history.

## Other commands

| Command | Purpose |
| --- | --- |
| `jend config show` | Display saved settings |
| `jend config set-relay --help` | Show relay settings and flags |
| `jend config set-theme dark` | Save a theme, or use `auto` for detection |
| `jend config set-color primary "#FF6B6B"` | Override a theme color |
| `jend config clear-colors` | Remove custom color overrides |
| `jend config clear` | Reset **all** saved settings |
| `jend history [id]` | Browse local receipts or look up an independent receipt ID. New records keep only the ID, UTC day, direction and result. |
| `jend history --headless` | Print the history table |
| `jend history --redact` | Remove private details from older records on disk and keep minimal receipts. Older files can retain codes, names and hashes until redacted or cleared. |
| `jend history --clear` | Delete local history. Backups and shell history are separate. |
| `jend version` | Show version, commit and build date |
| `jend update --check` | Compare versions without installing (v2.9.0 or later) |
| `jend update` | Update a standalone release or show the package manager command |
