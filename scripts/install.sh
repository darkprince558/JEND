#!/bin/sh
set -eu

fail() {
    printf 'Error: %s\n' "$*" >&2
    exit 1
}

# Keep these names in sync with the archives in .goreleaser.yaml.
os=$(uname -s)
arch=$(uname -m)
binary=jend
format=tar.gz
case "$os" in
    Linux*) os=Linux ;;
    Darwin*) os=Darwin ;;
    CYGWIN*|MINGW*|MSYS*) os=Windows; binary=jend.exe; format=zip ;;
    *) fail "Unsupported operating system: $os" ;;
esac
case "$arch" in
    x86_64|amd64) arch=x86_64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) fail "Unsupported architecture: $arch (expected x86_64 or arm64)" ;;
esac

asset="jend_${os}_${arch}.$format"
base=https://github.com/darkprince558/JEND/releases/latest/download
dest=${JEND_INSTALL_DIR:-/usr/local/bin}
case "$dest" in
    /*) ;;
    *) fail "JEND_INSTALL_DIR must be an absolute path" ;;
esac
[ -d "$dest" ] || fail "Create $dest first, or set JEND_INSTALL_DIR to an existing directory"
[ ! -d "$dest/$binary" ] || fail "$dest/$binary is a directory"

download() {
    curl -q --proto '=https' --proto-redir '=https' -fsSL \
        --connect-timeout 15 --max-time 300 -o "$work/$1" "$base/$1"
}

work=$(mktemp -d "${TMPDIR:-/tmp}/jend.XXXXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM

echo "Downloading $asset and checksums.txt..."
download checksums.txt
# Only handle the requested filename. Never pass a remote file list to a checksum tool.
expected=$(awk -v asset="$asset" '
    $2 == asset {
        if (++count != 1 || NF != 2 || length($1) != 64 || $1 ~ /[^[:xdigit:]]/) exit 1
        print tolower($1)
    }
    END { if (count != 1) exit 1 }
' "$work/checksums.txt") || fail "Missing, invalid or duplicate checksum for $asset"

download "$asset"
if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$work/$asset")
elif command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 < "$work/$asset")
else
    fail "Need sha256sum or shasum to verify $asset"
fi
[ "${actual%% *}" = "$expected" ] || fail "SHA-256 mismatch for $asset"

# Stream only the named member to a private file, ignoring archive paths and modes.
if [ "$format" = zip ]; then
    unzip -p "$work/$asset" "$binary" > "$work/$binary"
else
    tar -xzOf "$work/$asset" "$binary" > "$work/$binary"
fi
[ -s "$work/$binary" ] || fail "Empty binary in $asset"

if [ -w "$dest" ]; then
    install -m 0755 "$work/$binary" "$dest/$binary"
elif [ -z "${JEND_INSTALL_DIR:-}" ]; then
    echo "Installing into $dest requires sudo. Set JEND_INSTALL_DIR for a user install."
    sudo install -m 0755 "$work/$binary" "$dest/$binary"
else
    fail "Cannot write to $dest"
fi
echo "Installed $dest/$binary. Run '$binary --help' to get started."
