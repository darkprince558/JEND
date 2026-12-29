# Local file Vault preview

Use an interactive terminal for passphrase prompts. Keep a separate backup of the original files until you have verified restoration. There is no account or passphrase recovery.

```sh
jend vault seal personal.age notes.txt diagram.png
jend vault list personal.age
jend vault open personal.age new-folder
jend vault rekey personal.age rotated.age
```

Each snapshot contains 1–128 ordinary files up to 32 MiB total. File names and content are packed in a tar stream inside the standard age passphrase format. Choose a unique, high-entropy passphrase. JEND authenticates the archive before listing or extracting it. Restore writes plaintext into a **new** directory. Rekey creates another copy and leaves the old archive accessible by its original passphrase. Protect any old backups.

This local file tool is experimental. It has no credential autofill, password manager, multi-device synchronization, remote unlock or agent access. The separate experimental ledger and share handler below are disconnected from these commands.

## Vault access from Slave OS

**Draft integration contract.** The public project has no Vault specification.
The share handler tests the permission boundary for a single item handoff. It ships
no CLI command, network endpoint, credential or production wire format.
The isolated [revision ledger](../internal/vault/ledger.go) can append and restore
opaque test envelopes using a separate owner checkpoint. It provides no encryption,
enrollment, account recovery or sync. Never put secrets in this test ledger.
The [direct file adapter](../integrations/slave-os/JendDirect.swift) is independent
of Vault. It needs a native host, reviewed tool digest, a live authenticated pair,
explicit confirmation and cancellation on lock or revocation. It is uninstalled.
Keep it disconnected until the owner confirms which items and operations
Vault supports, who can receive them, and how recovery should work.

## Host contract

JEND owns the local UI, session and policy. Only trusted JEND code constructs
[NewShareHandler](../internal/vault/share.go). Install one handler per verified
Slave OS connection. The caller can request only one opaque item reference.
There is no listing, bulk export, path access, automatic approval, delegated
recipient, stored consent or write operation.

1. The host creates a short-lived context bounded by the grant and session
   lifetimes. Cancel it on lock, disconnect or revocation. Only the item ID
   comes from the peer. All references use 1–128 ASCII letters, digits,
   hyphens or underscores in this prototype. Map native IDs locally.
2. `Authorize` verifies the live Slave OS client, account, device, connection and
   exact item-share grant. Require explicit enrollment and a current grant.
   Resolve a non-reused revision and grant ID from authoritative local state
   without fetching the secret. Never trust caller claims, headers or an IP
   address as identity. Reject unauthenticated traffic before prompting.
3. `Confirm` shows a trusted, locally resolved item label, revision, recipient
   account and device, and the effect of releasing a copy. Require a fresh
   affirmative action and local user verification. Reject dismissal, timeouts,
   unattended operation and any attempt to use JEND's file auto-approval.
4. The handler checks the full scope again after consent. `Deliver` must
   **atomically** validate the same scope and context at release, including
   item integrity and revocation. Use the exact authenticated session and
   immutable revision. Fail closed if this cannot be guaranteed. The handler
   alone cannot close a race inside an adapter.
5. Return only success or `ErrDenied`. A transport failure may follow partial
   delivery. Never retry automatically. Revocation prevents future releases
   and cannot recall copies. Rate-limit prompts, serialize trusted UI, and
   require the receiver's consent before any persistent import.

Keep plaintext, references, user labels and backend errors out of logs,
clipboard, transfer history, telemetry, temporary files, agent memory and
external providers. A future recipient must enforce the same restrictions.
Do not reuse ordinary file transfer, cloud storage or browser sharing paths.

## Security review before connecting real data

These are candidates and review requirements. No backend has been selected.

- **macOS and iOS.** Evaluate the [Apple Keychain](https://support.apple.com/guide/security/keychain-data-protection-secb0694df1a/web)
  with app-specific access controls, device-local protection and user presence.
  Test each platform's entitlements, locked state and passcode changes independently.
- **Windows.** Evaluate [Credential Manager](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credwritew)
  or [user-scoped DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)
  with restrictive per-user ACLs, no machine-wide sharing or roaming, and
  independent user verification. Microsoft documents [limits to DPAPI tamper detection](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptunprotectdata).
- **Storage and recovery.** Prefer an independently reviewed local vault
  implementation. Review [published audit scopes](https://bitwarden.com/help/is-bitwarden-audited/)
  and [recovery tradeoffs](https://bitwarden.com/help/emergency-access/) as
  references only. Require encryption at rest with authenticated records.
  For separate encrypted records, use a maintained [AEAD library](https://developers.google.com/tink/aead)
  and bind nonsecret record identity and version. Check rollback separately
  against trusted state. Reject corruption before use. Explain device loss
  before enrollment and require explicit opt-in and tested encrypted restore
  for any recovery mechanism. No silent cloud backup or escrow.
- **Transport.** Evaluate mutually verified [TLS 1.3](https://pkg.go.dev/crypto/tls)
  with paired device identities, certificate validation, revocation and no
  early data. On authorized Tailscale routes, restrict network access and
  check [application grants via LocalAPI](https://tailscale.com/docs/features/access-control/grants/grants-app-capabilities)
  for the actual connection in addition to application authentication. Deny
  on missing authorization or route failure. Never silently switch routes.

## Verification

Run `go test -race -cover ./internal/vault` and `go vet ./internal/vault`.
Tests use only synthetic references and callbacks. They check scope substitution,
revocation, denial, expiration, fresh consent, and error redaction. Before
release, test real adapters with synthetic records on each target, including
wrong peers, replay, lock during release, damaged ciphertext, rollback,
lost-device recovery and concurrent requests.
