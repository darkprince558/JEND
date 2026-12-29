# JEND Nearby preview

On each computer run `jend nearby --name "My laptop"`. Open the private dashboard URL on that same computer. Leave the command running. Press Ctrl+C to stop receiving. The name persists. The URL grants control of the inbox, so keep it private. If a refresh loses the session, reopen the original URL. Use `--dir` for a separate download directory or `--profile` for an independent private identity.

## Send and receive

1. Use a trusted LAN. Check both screens and select one or more devices. If discovery fails, use **Add by address** with the peer's full fingerprint and private IP plus its printed port. Replace a wildcard bind address with the computer's actual LAN address. A manually added entry expires after 35 seconds without further discovery. Use `--bind IP:port` for a fixed listener.
2. Choose files or a folder. A single file can be up to 512 MiB. A batch up to 2,000 files and 128 MiB becomes a ZIP preserving relative paths. Empty directories are omitted. Check the contents before extracting. Each selected device gets a separate delivery.
3. For text, paste or read the clipboard once. Review before sending. The receiver must accept the text and separately press **Copy to clipboard** to replace the local clipboard. Text is limited to 48,000 UTF-8 bytes. It never enters the offline queue.
4. Enable browser notifications with the bell if desired. Leave the tab open for prompts. A file request expires after 90 seconds. Accepted files land in the inbox with collision-safe names. Common executable extensions are quarantined. A matching hash cannot establish that a file is safe to open.

## Optional two-minute clipboard sync

For continuous text sync, first verify fingerprints and save each other as favorites. Restart Nearby on each side with `jend nearby --sync-with OTHER_FULL_FINGERPRINT`, type `SYNC` in both terminals and wait for discovery before copying. **Every new piece of copied text may be shared, including passwords and private messages.** Use only between your own trusted computers. The initial clipboard is skipped. The remote text replaces your clipboard. The feature checks once a second for two minutes. It does not queue text or record it in transfer history. Stop with Ctrl+C. Forgetting the peer, setting a receiver PIN or a failed delivery stops sync. A normal favorite or file auto-save setting never starts this mode.

## Device trust

- Discovery publishes a display name, fingerprint and port. Names are unverified. Compare the full fingerprints on both devices before sharing sensitive files. Save a favorite from **Device trust**. The device key, name and favorites persist in the local profile. A favorite's saved name takes precedence over advertised names.
- Each TLS 1.3 transfer checks the selected public key and requires a client certificate. Optional unattended file receipt is per favorite. It never enables automatic clipboard receipt. Forgetting a device discards queued deliveries to that key.
- For extra approval, set a 6–12 digit PIN for the running session. Share it separately. Select just one device when using a PIN. After five incorrect attempts PIN entry pauses for a minute. A PIN is no substitute for comparing device keys.
- If a favorite is offline, explicitly allow queuing to keep a local copy. Contents use age encryption. The local profile contains the decryption identity and readable metadata including filenames. Protect that directory. Maximum 32 jobs and 2 GiB combined. Expired copies are removed on the next startup or queue check after 24 hours. The queue tries once after discovery. Confirm receipt out of band before a manual retry. PINs are never persisted.
- For an isolated test, start two instances with separate profiles and `--local-only`. Enter the printed loopback addresses manually. No discovery occurs in this mode.

## Browser sharing

The public website can share without the CLI through WebRTC. It cannot enumerate your local network by itself. Open **Nearby devices** for CLI instructions. Never give a website your private dashboard URL. Browser room codes are bearer secrets. The sender sees confirmation when the other browser has received the data in memory. Saving is separate. Supported browsers offer a system share sheet after receipt.

The hosted web app uses `/api/ws` for signaling. A function instance holds two-party rooms in memory for at most 270 seconds. The UI expires new offers after four minutes. Users routed to different instances may have to create a new room. No shared room backend or public TURN credentials are provisioned by this release. A deployed service shared by all instances is needed for dependable rendezvous at scale. See [Vercel WebSockets](https://vercel.com/docs/functions/websockets).

Use `jend send --web FILE` for a browser code and QR link. For offline local QR, supply `--qr-cert` and `--qr-key` on either send or receive, with a certificate trusted by the phone and covering the advertised address. Use `--qr-host` for a DNS name on that certificate. A missing or mismatched pair fails. Without certificate options, local QR uses HTTP. Use that mode only on trusted networks.

## Optional desktop actions

The source includes generators. Neither installs itself, starts at login or changes browser permissions.

- On macOS run `python3 integrations/desktop/finder.py /absolute/path/to/jend /existing/output/folder`. Open the generated workflow to install it if desired. The action opens Terminal with the selected Finder paths and a four-minute browser offer. Remove it from the user's Services directory to uninstall.
- On Windows run `./integrations/desktop/SendTo.ps1 -Binary C:\Tools\jend.exe -Destination C:\Temp` in PowerShell. To enable it, move the generated shortcut to the Explorer folder opened by `shell:sendto`. Delete that shortcut to remove it.
- For Slave OS, build `JendAction.swift` and `JendDirect.swift` with the host's reviewed `AgentJendReview`. A separate user-initiated menu action calls `present`. Pass the trusted executable digest, paired session, host vault and home paths. Return nil from the pairing callback whenever locked or disconnected, and invoke `revoke()` on privacy and pairing changes. Keep the existing agent instruction sheet manual. The installed application is unchanged.
