#!/usr/bin/env bash
# Prerequisites: Go, Node 24, Python 3, web/npm ci, Playwright with Chromium
# and a local redis-server or REDIS_SERVER=/path/to/valkey-server.
set -euo pipefail
cd "$(dirname "$0")/.."
redis=${REDIS_SERVER:-redis-server}
command -v "$redis" >/dev/null || { echo "Install redis-server or set REDIS_SERVER." >&2; exit 1; }
node -e "require('playwright')"
work=$(mktemp -d)
pids=()
cleanup() {
  for pid in "${pids[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || :
  done
  wait || :
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

go build -mod=readonly -o "$work/jend" ./cmd/jend
go build -mod=readonly -o "$work/turn" e2e/offline/turn-loopback.go

# Never inherit a production database or signaling override.
unset VERCEL JEND_REDIS_URL JEND_IOT_ENDPOINT JEND_MQTT_ENDPOINT JEND_RELAY_ONLY
unset JEND_IDENTITY_POOL_ID JEND_S3_BUCKET JEND_TURN_SECRET JEND_TURN_KEY_ID
export JEND_TEST_BIN="$work/jend" JEND_TEST_CLI="$work/jend"
export JEND_TEST_REDIS_URL=redis://127.0.0.1:16847 JEND_TEST_DROP=1
export JEND_TEST_URL=http://127.0.0.1:18745
export JEND_SIGNAL_URL=ws://127.0.0.1:18748/api/ws
export JEND_TURN_AUTH_URL=http://127.0.0.1:18747/turn-auth
export JEND_NATIVE_SIGNAL_URL="$JEND_SIGNAL_URL" JEND_TEST_SIGNAL_URL="$JEND_SIGNAL_URL"
export JEND_TEST_TURN_AUTH_URL="$JEND_TURN_AUTH_URL"

# Refuse to attach to any service that wasn't launched by this invocation.
python3 - <<'PY'
import socket
for port in (16847, *range(18745, 18750)):
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(('127.0.0.1', port))
PY
DYLD_LIBRARY_PATH="${REDIS_DYLD_LIBRARY_PATH:-${DYLD_LIBRARY_PATH:-}}" "$redis" \
  --bind 127.0.0.1 --port 16847 --dir "$work" --save '' --appendonly no &
pids+=("$!")
"$work/turn" &
pids+=("$!")
cd web
node --input-type=module -e "import server from './api/ws.js';server.listen(18748,'127.0.0.1')" &
pids+=("$!")
JEND_REDIS_URL="$JEND_TEST_REDIS_URL" node --input-type=module -e "
  import http from 'node:http'; import drop from './api/drop.js'
  http.createServer(drop).listen(18749,'127.0.0.1')" &
pids+=("$!")
DISABLE_HMR=true VITE_SIGNAL_URL="$JEND_SIGNAL_URL" VITE_TUNNEL_URL="$JEND_SIGNAL_URL" \
  VITE_TURN_AUTH_URL="$JEND_TURN_AUTH_URL" node_modules/.bin/vite --host 127.0.0.1 --port 18745 --strictPort &
pids+=("$!")
cd ..

python3 - <<'PY'
import socket, time
until = time.monotonic() + 30
for port in (16847, *range(18745, 18750)):
    while True:
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=1):
                break
        except OSError:
            if time.monotonic() >= until:
                raise RuntimeError(f"Fixture on {port} failed to start")
            time.sleep(.1)
PY
kill -0 "${pids[@]}"
python3 scripts/test_connectivity.py offline "$JEND_TEST_BIN"

node --test --test-concurrency=2 --test-reporter=tap \
  web/test/*.mjs web/tests/*.mjs e2e/offline/*.mjs e2e/offline/*.cjs | tee "$work/results.tap"
# Node returns zero for skipped tests, even if a missing service skipped a suite.
grep -Eq '^# pass [1-9][0-9]*$' "$work/results.tap"
for field in skipped todo cancelled; do
  grep -Fxq "# $field 0" "$work/results.tap" || { echo "Incomplete suite ($field)" >&2; exit 1; }
done
kill -0 "${pids[@]}"
