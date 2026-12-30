# Debugging JEND

This guide explains how to debug JEND during development.

## 1. Headless Mode (Best for Debugging)

The TUI (Bubble Tea) swallows stdout/stderr. To see **raw logs**, always run in headless mode:

```bash
# Sender
go run ./cmd/jend send --headless --text "hello" --port 8080

# Receiver
go run ./cmd/jend receive --headless CODE --dir ./tmp
```

Replace `CODE` with the new private `n1-` code. Keep raw terminal logs private and redact codes, paths and addresses before sharing diagnostics.

## 2. Common Issues & Components

### Signaling (MQTT)

**Role**: Exchanges connection info (ICE candidates, public IPs) between peers.
**Debug**:

- Logs will show `[MQTT] Connected` or `[MQTT] Error`.
- If signaling fails, peers can't find each other via P2P.
- **Code**: `internal/signaling/mqtt.go`

### Discovery (mDNS & Cloud)

**Role**: Finds peers on the same WiFi (mDNS) or via Registry (Cloud).
**Debug**:

- Watch for `Found locally via mDNS` vs `Found via Registry`.
- **Code**: `internal/discovery/`

### Transport (QUIC)

**Role**: The actual file transfer tunnel (UDP).
**Debug**:

- Connect errors usually mean UDP is blocked (Firewall/NAT).
- A QUIC connection failure can occur before transfer-code authentication.
- **Code**: `internal/transport/quic.go`

### Native code authentication

Both devices must support the private invite format. If discovery fails, verify both versions first. Share a fresh complete code securely and use the right command for its prefix. Use `receive` for `n1-` and the legacy terminal `connect` for `c1-`. A challenge failure can indicate different codes or an interrupted session. Do not log the code or proofs.

See [native authentication](ARCHITECTURE.md#1-native-authentication-and-trust) and [invite handling](../internal/core/native_invite.go).

## 3. Resume & State

Native QUIC downloads use a private `.jend-<id>` folder in the output directory.
The ID depends on the name, size and SHA-256 checksum. Both peers should use
this version for parallel transfers. A sender must supply the checksum.

- `data.partial` contains the unfinished file. A sequential retry appends at
  its current length. Parallel downloads preallocate the file, so its size
  alone does not indicate progress.
- `ranges.json` tracks completed parallel ranges. JEND rechecks those ranges
  before skipping them and preserves the saved stream count (1–16).
- To start over, stop the receiver and move its staging directory aside.
  Legacy `.partial`, `.parallel.part` and `.parallel.meta` files are ignored.
- JEND verifies the complete file before saving. Existing names get a
  numbered suffix. If the filesystem cannot create hard links, JEND reports
  an error and leaves the verified file in the staging directory.

## 4. Test Hooks

For simulating network conditions:

- **`JEND_TEST_DELAY=500ms`**: Adds latency to sender loops (see `sender.go`).
- **`JEND_Mock_Fail=true`**: (Internal) triggers failure paths in tests.
