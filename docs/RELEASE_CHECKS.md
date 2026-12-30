# Checking a JEND build

Run from the repository root with Go, Python 3, Node 24, Bash and jq. See [offline setup](../e2e/offline/README.md) for the browser dependencies.

| Command | Evidence |
| --- | --- |
| `make test` | Go race and tagged end-to-end tests, loss and interruption, extracted ZIP and folder contents, installer rollback, TURN setup and synthesized AWS resources |
| `make test-browser` | Both CLI processes, Chromium, private signaling, TURN and Redis on loopback. Missing prerequisites and skipped tests fail the run. |
| `make test-live` | One real transfer through the public signaler and TURN. Uses two clients on one machine and about 64 KiB of synthetic content. |
| `bash scripts/run_tests.sh --browser --docker --live` | Combines those checks with lint, site generation, previews and isolated Docker networks. Requires Docker Compose with netem support. |

## Detect a hosted outage

The **Hosted native transfer** job checks main on push, daily and on manual dispatch. The tag workflow also requires this test before packaging. The sender starts with clean settings and no AWS or signaling overrides. The receiver must use TURN. Both must authenticate and select a relay, the sender must receive confirmation and the saved file must match. A local-only fallback, missing invitation, stale service, lost receipt or wrong bytes fails the job. Diagnostics exclude invitations and raw server responses.

To check an installed executable run `python3 scripts/test_connectivity.py live "$(command -v jend)"`. A red check on v2.11.0 is expected while its default AWS pool is unavailable. Use `jend send --web report.pdf` and [Receive](https://www.jend.app/receive) on that release. For an outage, compare the failing stage against [native connectivity](NATIVE_CONNECTIVITY.md) and repeat from a second network. Never publish a release to work around a failed gate.

Check multicast separately on a trusted LAN with `go test -tags=e2e -count=1 -run TestLocalMulticast ./internal/discovery`. Verify embedded assets with `(cd web && npm ci && npm run build && diff -qr dist ../internal/web/dist)`. The production site build also generates link previews.

## Restricted network tests

For a repeatable relay test, stop any previous local test servers and run these commands in four terminals. The fixture binds only to loopback, generates new credentials at startup, and stops after ten minutes. Its only advertised browser transport is TURN over TCP.

```sh
go run e2e/offline/turn-loopback.go
node web/server/dev-tunnel.js
(cd web && VITE_SIGNAL_URL=ws://127.0.0.1:18747/ws VITE_TURN_AUTH_URL=http://127.0.0.1:18747/turn-auth VITE_RELAY_ONLY=true npm run dev -- --host 127.0.0.1 --port 18745 --strictPort)
JEND_EXPECT_RELAY=1 JEND_TEST_URL=http://127.0.0.1:18745 node --test e2e/offline/browser.test.cjs e2e/offline/console.test.cjs e2e/offline/navigation.test.cjs e2e/offline/drop.test.cjs e2e/offline/phone-link.test.cjs
```

For a hosted test, point `VITE_TURN_AUTH_URL` at an approved HTTPS endpoint issuing short-lived credentials. Keep provider keys and TURN secrets on the server. The browser accepts JEND's `uris`, `username`, `password` response or an `iceServers` array with per-server credentials. Hosted HTTPS builds using the built-in signaler default to the same-origin `/api/turn` endpoint. Local builds and custom signalers use direct candidates unless configured. Relay-only builds fail closed.

To advertise TURN over TLS, configure the credential service with `TURN_TLS_URI=turns:relay.example.org:443?transport=tcp` using the actual relay hostname. First verify the listener, trusted certificate and shared credentials. This setting alone does not provision a listener. Test that transport in isolation with a TLS-only credential response. Verify the selected candidate pair and payload bytes from representative networks. Check with the network administrator if WebRTC, secure WebSockets or TURN are restricted. Local discovery and direct CLI QR links also require device-to-device reachability.

## Before publishing

- Repeat Mac and Windows in both directions on the same LAN with automatic discovery, and on the tailnet with explicit addresses. Compare hashes for a Unicode filename and a file above 100 MiB.
- On physical iOS Safari scan local QR links from send and receive, accept, save, return the sample, and compare bytes. Verify cancel and retry.
- Use a dedicated test bucket and configured identity pool. Review access, retention and cleanup before opting in to `JEND_LIVE_S3=1 go test -count=1 -tags=e2e -run '^TestAWSS3Transfer$' ./e2e`. The local SDK fixture covers a simulated service. The receipt establishes possession of the shared code. It does not identify a person.
- Review the signaler deployment, origin and room limits, TURN credentials, S3 protocol and compatibility, package signing and installer checks before tagging. Keep the experimental offline ledger and native host adapter isolated.

## Publishing a stable CLI

Tag the tested main commit with an annotated stable version. The release workflow checks the installer copies, runs tests, builds the packages, verifies twelve SHA-256 entries, attests the packages, publishes the GitHub release and updates Homebrew and Scoop in one tap commit. The tap credential is scoped to that final step. Winget and AUR submissions are outside this workflow.

Download the published release into an empty directory and run `python3 scripts/verify_release.py DIRECTORY v2.9.0` from the repository. Verify the build provenance of each package with `gh attestation verify FILE --repo darkprince558/JEND`. The release calls the lifecycle workflow after updating the manifests. It checks real local transfers on supported versions and the new Linux archive against the live service. To repeat the package checks manually, run `gh workflow run verify-release.yml -f tag=v2.9.0` for isolated Windows, Linux and macOS checks. Use the actual release tag in all commands. The fixture starts from v2.8.1 and tests the new built-in updater separately using an older version label.

## One-time HTTPS links

Use an isolated disposable Redis or Valkey instance on loopback port 16847. Install web dependencies and Playwright with Chromium, then run these commands from the repository root in separate terminals.

```sh
JEND_REDIS_URL=redis://127.0.0.1:16847 node --input-type=module -e "import http from 'node:http';import drop from './web/api/drop.js';http.createServer(drop).listen(18749,'127.0.0.1')"
(cd web && DISABLE_HMR=true JEND_TEST_DROP=1 npm run dev -- --host 127.0.0.1 --port 18745 --strictPort)
go build -o ./bin/jend-dev ./cmd/jend
JEND_TEST_DROP=1 JEND_TEST_REDIS_URL=redis://127.0.0.1:16847 JEND_TEST_BIN="$PWD/bin/jend-dev" JEND_TEST_URL=http://127.0.0.1:18745 node --test web/test/drop-api.test.mjs web/test/https-drop.test.mjs e2e/offline/https-drop.test.cjs
```

Repeat with `JEND_DROP_BROWSER=webkit` and `JEND_DROP_BROWSER=firefox` after installing those engines. The browser tests remove WebRTC and WebSockets, check file bytes and text, exercise both CLI directions and verify that consent, cancellation, link reuse and an HTTPS denial behave correctly. Real managed network policies still require separate testing.
