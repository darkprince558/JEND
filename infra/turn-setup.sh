# Embedded in the EC2 Bash user data after package installation.
set +x
set -euo pipefail
systemctl disable --now coturn
: "${TURN_PUBLIC_IP:?}" "${TURN_CONFIG:?}" "${TURN_SECRET_ARN:?}"

# The stack generates an alphanumeric secret. Reject missing or malformed
# values before writing the file or starting the service.
secret=$(aws secretsmanager get-secret-value --secret-id "$TURN_SECRET_ARN" \
    --query SecretString --output text | jq -er '.secret | select(type == "string")')
[[ "$secret" =~ ^[a-zA-Z0-9]+$ ]] || exit 1

umask 077
staged=$(mktemp "$TURN_CONFIG.XXXXXX")
trap 'rm -f -- "$staged"' EXIT
cat > "$staged" <<CONFIG
listening-port=3478
tls-listening-port=5349
listening-ip=0.0.0.0
external-ip=$TURN_PUBLIC_IP
min-port=49152
max-port=65535
realm=jend.local
use-auth-secret
static-auth-secret=$secret
max-bps=1000000
user-quota=100
CONFIG
unset secret
chown root:turnserver "$staged"
chmod 0640 "$staged"
mv -f -- "$staged" "$TURN_CONFIG"
trap - EXIT
systemctl enable --now coturn
