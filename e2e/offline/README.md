# Offline transfer checks

On a push or pull request to main, **Browser and CLI interoperability** runs the complete browser suite on Linux, plus platform fixtures on macOS and Windows. The test harness stops on missing prerequisites, occupied ports, skipped tests and incomplete results. Use Node 24, Go, Python 3, Bash and a local Redis or Valkey executable. From the repository root, install the web dependencies and Playwright, then run the suite.

```sh
(cd web && npm ci)
tools=$(mktemp -d)
npm install --prefix "$tools" --no-save --ignore-scripts playwright@1.66.1
"$tools/node_modules/.bin/playwright" install chromium
NODE_PATH="$tools/node_modules" make test-browser
```

Set `REDIS_SERVER` to a Valkey or Redis executable if `redis-server` is unavailable. Use `CHROMIUM_PATH` for a system browser. The runner reserves loopback TCP ports 16847 and 18745–18749. It starts fresh services, injects the CLI path, verifies signaling and relay outages, then runs the browser cases. QR tests also exercise the embedded bundle. Rebuilding web/src alone leaves that bundle unchanged.

The separate [hosted transfer](../../docs/RELEASE_CHECKS.md) check contacts production with synthetic bytes. It verifies public service availability independently of the local fixtures.

## What the fixtures establish

- Direct QR download waits for acceptance. Desktop simulates a connection reset
  and touch simulates an interrupted body. A retry must produce one byte-exact
  2 MiB + 17 byte file. Missing metadata must expose a failure.
- Direct QR upload checks the multipart field, Unicode names, binary and empty
  content, a synthetic HTTP 403 refusal, reselection and an independent text send.
  This tests how the UI responds to HTTP errors. It does not verify server approval.
- The browser ICE configuration helper receives fake TURN responses, including denial,
  malformed JSON and recovery. Only credential handling and ICE server options
  are checked. No live peer or AWS SDK is loaded.
- Go covers direct and ICE listener availability, TURN config forwarding, failure
  before signaling, receiver approval keys, quarantine and duplicate upload paths.
  The 5 GiB approval is metadata only.

## Device verification still required

Use authorized devices and scratch folders. Repeat both directions on LAN and
tailnet addresses where available. Record OS, browser, address family, chosen
route, file count, byte count and hash comparison. Keep firewall protections on.
An ICE connection may be direct or relayed. Report a relay only with evidence
from the selected candidate pair. Record unknown routes as unknown.

| Pair | Offline approximation | Check on devices |
| --- | --- | --- |
| macOS ↔ iOS | Chromium touch, 390 × 844, LAN IPv4 and tailnet IPv6 | Safari QR scan, local network permission denial and retry, Photos picker, Files download, background and return |
| Windows ↔ macOS | Go listener and approval fixtures run independently per OS | Native discovery and explicit host, IPv4 and bracketed IPv6, disconnect at mid-transfer, reconnect, verify size and hash |
| Windows ↔ browser | Chromium desktop, LAN IPv6 and tailnet IPv4 | Edge and Chrome, expired QR, decline one item in a batch, confirm final names and contents on disk |

For each pair check an unreachable address, no premature success, a clean retry,
an empty file, duplicate names, spaces and Unicode, and a large file within device
capacity. On native desktops include a file over 4 GiB. Verify existing files
remain intact on rejection and cancellation. Use inert filename fixtures for
quarantine checks. Never execute received files.
