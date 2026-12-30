# Changelog

## v2.11.0

[Upgrade and privacy notes](docs/releases/v2.11.0.md)

- Customize Send and Receive, prepare local photo and ZIP copies, and issue separate one-use codes for each share.
- Require host approval and relay-only connections for Chat and Tunnel. Update the website and all room clients together.
- Separate private native codes from discovery, minimize history receipts and require HTTPS or explicit permission for local HTTP QR sharing.

## v2.10.0

[Room guide and upgrade instructions](docs/releases/v2.10.0.md)

- Add Tunnel and relay-only Chat for two to eight participants using browsers and terminals together.
- Support private recipients, delivery receipts, per-recipient drafts, file approval and two-way streaming without a cumulative attachment cap.
- Separate new room codes from legacy Connect links and explain IP visibility before joining a legacy browser session.

## v2.9.0

[Release guide and upgrade instructions](docs/releases/v2.9.0.md)

- Add Nearby, browser handoff, local Vault snapshots, authenticated S3 receipts and native transfer recovery.
- Request browser relay credentials only after pairing. Replace fixed transfer deadlines with inactivity checks and reduce redundant progress updates.
- Verify standalone updates against archive metadata and SHA-256 checksums. Add a check-only mode, managed-install guidance and user installer rollback.
- Keep version queries and incognito commands out of the background update check. Check release inventory and attest builds before publication.
- Choose a computer's advertised local QR address with `--qr-ip`. Local QR uploads now honor `--port` and retain the default of 8888.
- Accept bare and bracketed IPv6 peers with `receive --host`. Preserve the directory name in bundles when a source ends in a separator.
- Reject conflicting transfer modes, invalid limits and `receive --qr CODE` before starting a transfer. A named path now takes precedence over redirected input.
- Honor cloud QR expiry and QR receive incognito settings. Skip QR artwork in headless mode.
