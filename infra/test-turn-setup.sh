#!/usr/bin/env bash
# Run with bash infra/test-turn-setup.sh. Use only local fixtures.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
TURN_CONFIG="$work/turnserver.conf"
TURN_SECRET_ARN=fixture
TURN_PUBLIC_IP=192.0.2.4

aws() {
    [[ "$*" == "secretsmanager get-secret-value --secret-id fixture --query SecretString --output text" ]] || return 1
    printf '%s\n' "$fixture"
    return "$aws_status"
}
systemctl() { printf '%s\n' "$*" >> "$work/service"; }
chown() {
    [[ "$1" == root:turnserver && "$2" == "$TURN_CONFIG."* && -s "$2" ]] || return 1
    echo called > "$work/ownership"
    return "$ownership_status"
}

ownership_status=0
aws_status=0
fixture='{"secret":"fakeTestValue123"}'
( source ./turn-setup.sh ) > "$work/log" 2>&1
[[ -s "$work/ownership" ]]
grep -Fxq "external-ip=$TURN_PUBLIC_IP" "$TURN_CONFIG"
grep -Fxq "static-auth-secret=fakeTestValue123" "$TURN_CONFIG"
grep -Fxq "use-auth-secret" "$TURN_CONFIG"
grep -Fxq "listening-port=3478" "$TURN_CONFIG"
if [[ $OSTYPE == darwin* ]]; then
    [[ $(stat -f %Lp "$TURN_CONFIG") == 640 ]]
else
    [[ $(stat -c %a "$TURN_CONFIG") == 640 ]]
fi
[[ $(cat "$work/service") == $'disable --now coturn\nenable --now coturn' ]]
if grep -q 'fakeTestValue123' "$work/log"; then exit 1; fi

# Do not use an if/! around the subshell. Bash would suppress errexit.
check_failure() {
    echo original > "$TURN_CONFIG"
    : > "$work/service"
    set +e
    ( source ./turn-setup.sh ) > "$work/log" 2>&1
    result=$?
    set -e
    [[ $result != 0 && $(cat "$TURN_CONFIG") == original ]]
    [[ $(cat "$work/service") == 'disable --now coturn' ]]
    if compgen -G "$TURN_CONFIG.*" >/dev/null || grep -q 'fakeTestValue123' "$work/log"; then exit 1; fi
}
for fixture in '{}' '{"secret":""}' '{"secret":"bad\ninput"}' '{"secret":false}'; do
    check_failure
done
aws_status=1
fixture='{"secret":"fakeTestValue123"}'
check_failure
# Failure after writing a secret must leave no staged plaintext or partial config.
aws_status=0
ownership_status=1
: > "$work/ownership"
check_failure
[[ -s "$work/ownership" ]]
echo 'TURN startup fixture checks passed'
