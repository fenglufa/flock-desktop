#!/bin/sh
# Stage a self-contained Flock runtime into resources/runtime so the packaged
# app does not require `dsh` or `node` on the user's machine.
#
# Layout:
#   resources/runtime/
#     node (or node.exe on Windows)    -- standalone Node binary
#     dsh/node_modules/@deepseek-ai/dsh -- pinned dsh package + its deps
#     pin-dsh-version.txt              -- version pinned for reproducibility
#
# dsh is installed fresh with `npm install` (like dsh-desktop), so the bundle
# only contains dsh's declared dependencies and works on machines that never
# installed dsh before (not copied from anywhere).
#
# A plain `npm install` of dsh stalls: all metadata downloads finish, then npm's
# arborist hangs resolving dsh's large peer dependency graph (no tarball ever
# downloads, and it ignores registry/proxy changes). The fix is a two-step
# install — first `--legacy-peer-deps` (fast, bypasses the peer resolution),
# then a plain re-install (~1s) that adds the peer packages legacy skipped so
# dsh actually runs.
#
# Registry, override with NPM_REGISTRY:
#   NPM_REGISTRY=https://registry.npmjs.org ./scripts/bundle-runtime.sh
#
# Usage:
#   ./scripts/bundle-runtime.sh
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$ROOT/resources/runtime"
PIN_FILE="$ROOT/scripts/pin-dsh-version.txt"
DSH_VERSION="${DSH_VERSION:-$(cat "$PIN_FILE" 2>/dev/null || echo 0.1.2-alpha.2)}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found on PATH (needed to stage the runtime)." >&2
  exit 1
fi
NODE_BIN="$(node -e 'process.stdout.write(process.execPath)')"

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
echo "    registry: $NPM_REGISTRY"
mkdir -p "$STAGE/dsh"
cd "$STAGE/dsh"
npm init -y >/dev/null 2>&1
# Two-step install:
# 1) --legacy-peer-deps avoids npm's arborist stalling on dsh's large peer
#    graph (metadata downloads finish, then tree resolution hangs) — very fast.
# 2) a plain re-install then adds the ~25 peer dep packages legacy skipped
#    (small graph, ~1s), so dsh actually runs. Together: fast, complete, and
#    portable (no reliance on a locally pre-installed dsh).
npm install "@deepseek-ai/dsh@$DSH_VERSION" \
  --registry="$NPM_REGISTRY" \
  --no-audit --no-fund \
  --no-package-lock \
  --legacy-peer-deps \
  --fetch-timeout=60000 \
  --fetch-retries=2
npm install "@deepseek-ai/dsh@$DSH_VERSION" \
  --registry="$NPM_REGISTRY" \
  --no-audit --no-fund \
  --no-package-lock \
  --fetch-timeout=60000 \
  --fetch-retries=2
cd "$ROOT"

# Record the pinned version inside the stage for status/logs.
echo "$DSH_VERSION" > "$STAGE/pin-dsh-version.txt"

echo "==> verifying staged runtime"
"$STAGE/node" "$STAGE/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" --version

# Stage a self-contained flock profile template into resources/runtime so the
# shell can boot `--profile flock` on a fresh install (v2.0 §11.5). If our Flock
# plugins are absent from the repo, build-flock-profile.sh fails loudly here.
echo "==> building flock profile template"
DSH_VERSION="$DSH_VERSION" sh "$ROOT/scripts/build-flock-profile.sh" "$STAGE"

echo "==> staged runtime size:"
du -sh "$STAGE"
echo "done."
