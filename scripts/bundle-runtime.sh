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

# A cached install is only reusable when it is the exact pinned version, so the
# bundled runtime and pin-dsh-version.txt always agree (reproducibility, PRD
# §8.4). Mismatched caches fall through to a clean `npm install` of the pin.
find_existing_node_modules() {
  if [ -n "$DSH_NODE_MODULES" ] && [ -f "$DSH_NODE_MODULES/@deepseek-ai/dsh/lib/bin.js" ]; then
    if [ "$(node -p "require('$DSH_NODE_MODULES/@deepseek-ai/dsh/package.json').version")" = "$DSH_VERSION" ]; then
      echo "$DSH_NODE_MODULES"
      return 0
    fi
    echo "note: DSH_NODE_MODULES is v$(node -p "require('$DSH_NODE_MODULES/@deepseek-ai/dsh/package.json').version") (need $DSH_VERSION); ignoring." >&2
    return 1
  fi
  for d in "$HOME"/.npm/_npx/*/node_modules; do
    if [ -f "$d/@deepseek-ai/dsh/lib/bin.js" ] \
       && [ -f "$d/@deepseek-ai/dsh-web-frontend/dist/index.html" ]; then
      if [ "$(node -p "require('$d/@deepseek-ai/dsh/package.json').version")" = "$DSH_VERSION" ]; then
        echo "$d"
        return 0
      fi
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
