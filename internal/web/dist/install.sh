#!/bin/sh
# Install the current JEND release for this user. Never edit a shell profile.
set -eu

fail() {
    printf 'Error: %s\n' "$*" >&2
    exit 1
}

download() {
    curl -q --proto '=https' --proto-redir '=https' -fsSL \
        --connect-timeout 15 --max-time 300 --max-filesize "$2" -o "$work/$1" "$base/$1"
    # Older curl versions only enforce the limit when Content-Length is present.
    [ "$(wc -c < "$work/$1")" -le "$2" ] || fail "$1 exceeds the download limit"
}

cleanup() {
    trap '' HUP INT TERM
    # The two staged names tell us which renames completed, even after a signal.
    if [ "$pending" = yes ] && [ ! -e "$work/executable" ] && [ -f "$work/receipt" ]; then
        if [ -f "$work/previous" ]; then
            if ! mv -f "$work/previous" "$target"; then
                echo "Restore the previous JEND from $work/previous." >&2
                return 1
            fi
        else
            rm -f -- "$target"
        fi
    fi
    rm -rf -- "$work"
}

digest() {
    if command -v sha256sum >/dev/null 2>&1; then
        hash=$(sha256sum < "$1") || return 1
    elif command -v shasum >/dev/null 2>&1; then
        hash=$(shasum -a 256 < "$1") || return 1
    else
        fail "Install sha256sum or shasum first."
    fi
    printf '%s\n' "${hash%% *}"
}

main() {
    case "$#:${1:-}" in
        0:) action=install ;;
        1:--uninstall) action=uninstall ;;
        1:--help|1:-h)
            echo 'Usage: sh install.sh [--uninstall]'
            echo 'Default location: $HOME/.local/bin. Override with JEND_INSTALL_DIR.'
            return ;;
        *) fail 'Usage: sh install.sh [--uninstall]' ;;
    esac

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

    dest=${JEND_INSTALL_DIR:-${HOME:?Set HOME or JEND_INSTALL_DIR}/.local/bin}
    case "$dest" in
        /*) ;;
        *) fail "JEND_INSTALL_DIR must be an absolute path" ;;
    esac
    target=$dest/$binary
    receipt=$dest/.$binary.install-sha256
    [ ! -L "$target" ] && [ ! -L "$receipt" ] || fail "Refusing to change a symlink. Use the original package manager."
    if [ -e "$target" ] || [ -e "$receipt" ]; then
        [ -f "$target" ] && [ -f "$receipt" ] || fail "Unmanaged installation in $dest. Use the original installer or choose another JEND_INSTALL_DIR."
        read -r installed < "$receipt" || fail "Invalid receipt for $target"
        actual=$(digest "$target") || fail "Could not verify $target"
        [ -n "$actual" ] && [ "$installed" = "$actual" ] || fail "$target has changed. Leaving it untouched."
    fi
    if [ "$action" = uninstall ]; then
        if [ -f "$target" ]; then
            rm -f -- "$target" "$receipt"
            echo "Removed $target. Your files and settings are unchanged."
        else
            echo "JEND is already absent from $dest."
        fi
        return
    fi

    asset="jend_${os}_${arch}.$format"
    base=https://github.com/darkprince558/JEND/releases/latest/download
    mkdir -p "$dest"
    [ -w "$dest" ] || fail "Cannot write to $dest. Choose a writable JEND_INSTALL_DIR."
    # Stage on the destination filesystem so a partial download never replaces JEND.
    work=$(mktemp -d "$dest/.jend.XXXXXXXXXX")
    pending=no
    trap cleanup EXIT
    trap 'exit 1' HUP INT TERM

    echo "Downloading $asset and checksums.txt..."
    download checksums.txt 131072
    expected=$(awk -v asset="$asset" '
        $2 == asset {
            if (++count != 1 || NF != 2 || length($1) != 64 || $1 ~ /[^[:xdigit:]]/) exit 1
            print tolower($1)
        }
        END { if (count != 1) exit 1 }
    ' "$work/checksums.txt") || fail "Missing, invalid or duplicate checksum for $asset"

    download "$asset" 67108864
    actual=$(digest "$work/$asset") || fail "Could not verify $asset"
    [ "$actual" = "$expected" ] || fail "SHA-256 mismatch for $asset"

    # Stream only the named member, ignoring archive paths and modes.
    if [ "$format" = zip ]; then
        unzip -p "$work/$asset" "$binary" > "$work/$binary"
    else
        tar -xzOf "$work/$asset" "$binary" > "$work/$binary"
    fi
    [ -s "$work/$binary" ] || fail "Empty binary in $asset"
    [ "$(wc -c < "$work/$binary")" -le 134217728 ] || fail "Oversized binary in $asset"
    install -m 0755 "$work/$binary" "$work/executable"
    digest "$work/executable" > "$work/receipt"
    if [ -f "$target" ]; then
        cp -p "$target" "$work/previous"
    fi
    pending=yes
    mv -f "$work/executable" "$target"
    mv -f "$work/receipt" "$receipt" || fail "Cannot save the JEND installer receipt."
    pending=no
    echo "Installed $target."
    if [ "$(command -v "$binary" || true)" = "$target" ]; then
        echo "Run $binary send to send your first file."
    else
        echo "Run \"$target\" send to send your first file."
        if [ "$dest" = "${HOME:-}/.local/bin" ]; then
            echo 'To use jend in this terminal, run: export PATH="$HOME/.local/bin:$PATH"'
        fi
    fi
}

# Keep invocation last so a truncated pipe cannot start the installation.
main "$@"
