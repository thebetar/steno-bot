#!/usr/bin/env bash
# Fetch whisper.cpp at a pinned release and build whisper-cli.
# Result: native/build/bin/whisper-cli
# Needs: git, cmake, a C++ compiler (apt: build-essential cmake git).
set -euo pipefail

WHISPER_TAG="v1.9.6"
WHISPER_COMMIT="96ec4d9823e9d0211944172da35f9f29134af990"
WHISPER_REPO="https://github.com/ggml-org/whisper.cpp"

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$PROJECT_DIR/vendor/whisper.cpp"
BUILD="$PROJECT_DIR/native/build"

if [[ -d "$SRC/.git" ]]; then
    current="$(git -C "$SRC" rev-parse HEAD)"
    if [[ "$current" != "$WHISPER_COMMIT" ]]; then
        echo "==> Updating whisper.cpp to $WHISPER_TAG"
        git -C "$SRC" fetch --depth 1 origin "refs/tags/$WHISPER_TAG:refs/tags/$WHISPER_TAG"
        git -C "$SRC" checkout -q "$WHISPER_TAG"
    fi
else
    echo "==> Downloading whisper.cpp $WHISPER_TAG"
    mkdir -p "$PROJECT_DIR/vendor"
    git clone -q --depth 1 --branch "$WHISPER_TAG" "$WHISPER_REPO" "$SRC"
fi

actual="$(git -C "$SRC" rev-parse HEAD)"
if [[ "$actual" != "$WHISPER_COMMIT" ]]; then
    echo "whisper.cpp $WHISPER_TAG is at commit $actual, expected $WHISPER_COMMIT. Refusing to build." >&2
    exit 1
fi

jobs="$(nproc 2>/dev/null || echo 2)"
echo "==> Building (this takes a while on a Pi; $jobs parallel jobs)"
# A build directory configured for another source directory cannot be reused.
if [[ -f "$BUILD/CMakeCache.txt" ]] && ! grep -qxF "CMAKE_HOME_DIRECTORY:INTERNAL=$SRC" "$BUILD/CMakeCache.txt"; then
    rm -rf "$BUILD"
fi
cmake -S "$SRC" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF >/dev/null
cmake --build "$BUILD" --config Release -j "$jobs" --target whisper-cli

echo "==> Built:"
ls -l "$BUILD/bin/whisper-cli"
