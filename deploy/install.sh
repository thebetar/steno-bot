#!/usr/bin/env bash
# Install steno-bot on a Raspberry Pi (64-bit Raspberry Pi OS).
# Run as your normal user:  bash deploy/install.sh
# It asks for your sudo password for apt and for installing the systemd service.
set -euo pipefail

NODE_MIN="24.11.0"      # oldest Node.js the bot supports
NODE_INSTALL_MAJOR="26" # LTS line installed when no suitable Node.js is found (tested)
SERVICE_NAME="steno-bot"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ "$(id -u)" -eq 0 ]]; then
    echo "Please run this as your normal user, not with sudo. It will ask for sudo when needed." >&2
    exit 1
fi
RUN_USER="$(id -un)"
RUN_HOME="$HOME"
cd "$PROJECT_DIR"
echo "==> Project: $PROJECT_DIR (user: $RUN_USER)"

if [[ ! -f .env ]]; then
    echo "No .env found in $PROJECT_DIR. Copy it here first (see README)." >&2
    exit 1
fi
chmod 600 .env

echo "==> Installing system packages (build tools, cmake, git, ffmpeg)"
sudo apt-get update -qq
sudo apt-get install -y -qq build-essential cmake git ffmpeg curl ca-certificates xz-utils

# ---------------------------------------------------------------- Node.js
version_ge() { # version_ge A B: true if A >= B
    [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}
node_ok() {
    local v
    v="$("$1" --version 2>/dev/null | sed 's/^v//')" || return 1
    [[ -n "$v" ]] && version_ge "$v" "$NODE_MIN"
}

NODE_BIN=""
for candidate in "$RUN_HOME/.local/opt/node/bin/node" "$(command -v node || true)"; do
    if [[ -n "$candidate" && -x "$candidate" ]] && node_ok "$candidate"; then
        NODE_BIN="$candidate"
        break
    fi
done

if [[ -z "$NODE_BIN" ]]; then
    case "$(uname -m)" in
        aarch64|arm64) NODE_ARCH="linux-arm64" ;;
        x86_64) NODE_ARCH="linux-x64" ;;
        *) echo "Unsupported CPU $(uname -m): use 64-bit Raspberry Pi OS." >&2; exit 1 ;;
    esac
    echo "==> Installing Node.js $NODE_INSTALL_MAJOR LTS from nodejs.org into ~/.local/opt"
    base="https://nodejs.org/dist/latest-v${NODE_INSTALL_MAJOR}.x"
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    tarball="$(grep -oE "node-v[0-9.]+-${NODE_ARCH}\.tar\.xz" "$tmp/SHASUMS256.txt" | head -n1)"
    [[ -n "$tarball" ]] || { echo "Could not find a Node.js download for $NODE_ARCH." >&2; exit 1; }
    curl -fsSL "$base/$tarball" -o "$tmp/$tarball"
    (cd "$tmp" && grep " ${tarball}\$" SHASUMS256.txt | sha256sum -c --quiet)
    mkdir -p "$RUN_HOME/.local/opt" "$RUN_HOME/.local/bin"
    tar -xJf "$tmp/$tarball" -C "$RUN_HOME/.local/opt"
    ln -sfn "$RUN_HOME/.local/opt/${tarball%.tar.xz}" "$RUN_HOME/.local/opt/node"
    for tool in node npm npx; do
        ln -sf "$RUN_HOME/.local/opt/node/bin/$tool" "$RUN_HOME/.local/bin/$tool"
    done
    NODE_BIN="$RUN_HOME/.local/opt/node/bin/node"
fi
NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:$RUN_HOME/.local/bin:$PATH"
echo "   Node.js $("$NODE_BIN" --version) at $NODE_BIN"

# ---------------------------------------------------------------- app
echo "==> Installing npm packages"
npm ci --omit=dev --no-audit --no-fund

echo "==> Building whisper.cpp (pinned release; takes a while on a Pi)"
bash scripts/build-whisper.sh

mkdir -p data
chmod 700 data

echo "==> Checking configuration"
npm run -s checkconfig

if ! PATH="$RUN_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" command -v claude >/dev/null 2>&1 \
    && ! grep -q '^CLAUDE_BIN=' .env; then
    echo "   WARNING: claude not found. Install Claude Code and log in (see README) before starting the bot."
fi

echo "==> Installing systemd service $SERVICE_FILE"
unit="$(mktemp)"
sed -e "s|@USER@|$RUN_USER|g" \
    -e "s|@PROJECT_DIR@|$PROJECT_DIR|g" \
    -e "s|@HOME@|$RUN_HOME|g" \
    -e "s|@NODE_BIN@|$NODE_BIN|g" \
    -e "s|@NODE_DIR@|$NODE_DIR|g" \
    deploy/steno-bot.service.in > "$unit"
sudo install -m 644 "$unit" "$SERVICE_FILE"
rm -f "$unit"
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE_NAME" >/dev/null

cat <<EOF

Done. Next steps (in $PROJECT_DIR):
  1. Download the Whisper model once (about 550 MB):
       npm run download-model
  2. Test transcription with a sample file:
       npm run checkwhisper -- vendor/whisper.cpp/samples/jfk.wav
  3. Check that Claude works for this user:
       npm run checkclaude
  4. Start the bot (it also starts automatically after a reboot):
       sudo systemctl restart $SERVICE_NAME
  5. Watch the logs:
       journalctl -u $SERVICE_NAME -f
If 'npm' is not found in a new terminal, log out and in again (~/.local/bin is then on PATH).
EOF
