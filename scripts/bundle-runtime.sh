#!/bin/sh
# Stage a self-contained Flock runtime into resources/runtime so the packaged
# app does not require `dsh` or `node` on the user's machine.
#
# Layout:
#   resources/runtime/
#     node (or node.exe on Windows)   -- standalone Node binary
#     dsh/node_modules/@deepseek-ai/dsh -- pinned dsh package
#     pin-dsh-version.txt            -- version pinned for reproducibility
#
# Fast path: if a complete dsh install already exists on this machine (an npx
# cache, or DSH_NODE_MODULES), its node_modules is copied locally — no network.
# Otherwise it falls back to `npm install` of the pinned version.
#
# Usage:
#   ./scripts/bundle-runtime.sh                          # auto-detect or npm install
#   DSH_NODE_MODULES=/path/to/node_modules ./scripts/bundle-runtime.sh
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$ROOT/resources/runtime"
PIN_FILE="$ROOT/scripts/pin-dsh-version.txt"
DSH_VERSION="${DSH_VERSION:-$(cat "$PIN_FILE" 2>/dev/null || echo 0.1.0-rc.7)}"

# Local npm cache/logs to avoid the root-owned ~/.npm cache (EPERM on some CI).
export npm_config_cache="$ROOT/.npm-cache"
export npm_config_logs_dir="$ROOT/.npm-logs"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found on PATH (needed to stage the runtime)." >&2
  exit 1
fi
NODE_BIN="$(node -e 'process.stdout.write(process.execPath)')"

# A cached/global install is only reusable when it is the exact pinned version,
# so the bundled runtime and pin-dsh-version.txt always agree (reproducibility,
# PRD §8.4). Mismatched caches fall through to a clean `npm install` of the pin.
#
# Search order: DSH_NODE_MODULES override → npm global install → npx caches.
node_dsh_version() {
  node -p "require('$1/@deepseek-ai/dsh/package.json').version" 2>/dev/null
}

try_reuse() {
  # $1 is a node_modules-style directory that directly contains `@deepseek-ai/`.
  [ -f "$1/@deepseek-ai/dsh/lib/bin.js" ] || return 1
  # The web frontend may be a flat sibling, or nested inside the dsh package's
  # own node_modules (npm global/nested install layout). Accept either.
  if [ ! -f "$1/@deepseek-ai/dsh-web-frontend/dist/index.html" ] \
     && [ ! -f "$1/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html" ]; then
    return 1
  fi
  local actual
  actual="$(node_dsh_version "$1")"
  if [ -z "$actual" ]; then
    return 1
  fi
  if [ "$actual" = "$DSH_VERSION" ]; then
    echo "$1"
    return 0
  fi
  echo "note: found dsh v$actual but pinned v$DSH_VERSION; ignoring cache." >&2
  return 1
}

find_existing_node_modules() {
  if [ -n "$DSH_NODE_MODULES" ]; then
    if out="$(try_reuse "$DSH_NODE_MODULES")"; then
      echo "$out"
      return 0
    fi
    return 1
  fi
  # npm global install (e.g. `npm i -g @deepseek-ai/dsh`).
  if command -v npm >/dev/null 2>&1; then
    local g
    g="$(npm root -g 2>/dev/null)"
    if [ -n "$g" ] && [ -f "$g/@deepseek-ai/dsh/lib/bin.js" ]; then
      if out="$(try_reuse "$g")"; then
        echo "$out"
        return 0
      fi
    fi
  fi
  # npx caches.
  for d in "$HOME"/.npm/_npx/*/node_modules; do
    if out="$(try_reuse "$d")"; then
      echo "$out"
      return 0
    fi
  done
  return 1
}

echo "==> staging Flock runtime into $STAGE"
rm -rf "$STAGE"
mkdir -p "$STAGE"

echo "==> copying node binary: $NODE_BIN"
# Name it `node` on Unix, `node.exe` on Windows.
if [ "$(uname -s)" = "MINGW"* ] || [ "$(uname -s)" = "MSYS"* ]; then
  cp "$NODE_BIN" "$STAGE/node.exe"
else
  cp "$NODE_BIN" "$STAGE/node"
  # Re-sign ad-hoc: macOS arm64 refuses to run binaries without a valid
  # signature, and copying can invalidate the original one.
  if command -v codesign >/dev/null 2>&1; then
    codesign --force --sign - "$STAGE/node" 2>/dev/null || true
  fi
fi

echo "==> installing @deepseek-ai/dsh@$DSH_VERSION into $STAGE/dsh"
mkdir -p "$STAGE/dsh"
cd "$STAGE/dsh"

if EXISTING="$(find_existing_node_modules)"; then
  echo "==> reusing existing dsh install: $EXISTING"
  ditto "$EXISTING" "$STAGE/dsh/node_modules"
else
  echo "==> no existing dsh install found; npm-installing pinned version"
  npm init -y >/dev/null 2>&1
  npm install "@deepseek-ai/dsh@$DSH_VERSION" 2>&1 | tail -8
fi
cd "$ROOT"

# Record the pinned version inside the stage for status/logs (best effort).
echo "$DSH_VERSION" > "$STAGE/pin-dsh-version.txt"

echo "==> verifying staged runtime"
"$STAGE/node" "$STAGE/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" --version

echo "==> staged runtime size:"
du -sh "$STAGE"
echo "done."
