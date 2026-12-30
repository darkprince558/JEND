#!/usr/bin/env bash
# Run from any directory. Requires Docker Compose v2 and kernel netem support.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
scratch=$(mktemp -d)
compose=(docker compose -p "jend-lab-$$" -f docker-compose.yml)
cleanup() {
    local result=$?
    "${compose[@]}" down -v --rmi local --remove-orphans || result=1
    rm -rf -- "$scratch"
    exit "$result"
}
trap cleanup EXIT
"${compose[@]}" up --build -d --wait --wait-timeout 60

# Each transfer has fresh bytes, a unique destination and independent exit
# checks. Keep the code in private logs and pass it to the receiver via stdin.
transfer() {
    local mode=$1 receiver=$2 sender code="" i
    local -a envargs=() relay=() common=(--headless --no-clipboard --no-history --timeout 80s)
    if [[ $mode == restricted ]]; then
        envargs=(-e JEND_MQTT_ENDPOINT=tcp://broker:1883 -e JEND_RELAY_ONLY=true)
        relay=(--relay-url turn:relay:3478 --relay-user fixture --relay-pass test-only)
    fi
    echo "Checking $mode transfer"
    dd if=/dev/urandom of="$scratch/source" bs=65536 count=8 2>/dev/null
    "${compose[@]}" exec -T sender sh -ec 'cat > /tmp/payload.bin' <"$scratch/source"
    : >"$scratch/send"
    "${compose[@]}" exec -T ${envargs[@]+"${envargs[@]}"} sender jend send /tmp/payload.bin \
        "${common[@]}" ${relay[@]+"${relay[@]}"} >"$scratch/send" 2>&1 &
    sender=$!
    for ((i=0; i<80; i++)); do
        code=$(awk '/^Code: [[:alnum:]-]+$/ {print $2; exit}' "$scratch/send")
        [[ -n $code ]] && break
        kill -0 "$sender" 2>/dev/null || break
        sleep 0.25
    done
    [[ -n $code ]] || { echo "Sender failed before invitation" >&2; return 1; }
    printf '%s\n' "$code" | "${compose[@]}" exec -T ${envargs[@]+"${envargs[@]}"} "$receiver" \
        sh -ec 'read -r code; exec jend receive "$code" "$@"' sh \
        --dir "/tmp/$mode" "${common[@]}" ${relay[@]+"${relay[@]}"} >"$scratch/receive" 2>&1
    wait "$sender"
    "${compose[@]}" exec -T "$receiver" cat "/tmp/$mode/payload.bin" >"$scratch/result"
    cmp "$scratch/source" "$scratch/result"
    if [[ $mode == restricted ]]; then
        grep -q 'ICE selected a TURN relay' "$scratch/send"
        grep -q 'ICE selected a TURN relay' "$scratch/receive"
    else
        grep -q 'Trying QUIC at ' "$scratch/receive"
        if grep -q 'Trying ICE' "$scratch/receive"; then
            echo "Local discovery failed" >&2
            return 1
        fi
    fi
}

transfer lan local
transfer restricted remote
"${compose[@]}" exec -T sender tc qdisc add dev eth0 root netem loss 20%
transfer lossy local
"${compose[@]}" exec -T sender tc -s qdisc show dev eth0 | grep -E 'dropped [1-9][0-9]*'
echo "Verified automatic LAN discovery, isolated TURN and file recovery under packet loss."
