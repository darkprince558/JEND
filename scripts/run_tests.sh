#!/usr/bin/env bash
# Only processes, files and ports created by this run belong to the tests.
set -euo pipefail
cd "$(dirname "$0")/.."
browser=false docker=false live=false
for option in "$@"; do
  case "$option" in
    --browser) browser=true ;;
    --docker) docker=true ;;
    --live) live=true ;;
    *) echo "usage: scripts/run_tests.sh [--browser] [--docker] [--live]" >&2; exit 2 ;;
  esac
done
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
unset JEND_LIVE_S3
go mod verify
go vet ./cmd/... ./internal/... ./pkg/...
go test -mod=readonly -race -count=1 ./cmd/... ./internal/... ./pkg/...
go test -mod=readonly -tags=e2e -count=1 -timeout=4m ./e2e
go build -mod=readonly -o "$scratch/jend" ./cmd/jend
python3 scripts/test_connectivity.py archives "$scratch/jend"
python3 scripts/test_install.py
bash infra/test-turn-setup.sh
(cd infra && go test -count=1 -mod=readonly .)
if $browser; then
  (cd web && npm run lint && npm run build:site)
  bash scripts/test_browser.sh
fi
if $docker; then bash e2e/docker/test_runner.sh; fi
if $live; then python3 scripts/test_connectivity.py live "$scratch/jend"; fi
echo "Passed native, installer and infrastructure checks. Browser=$browser Docker=$docker Live=$live. Live S3 requires a separate opt-in."
