#!/bin/sh
# Build a self-contained flock profile template into a stage directory.
#
# The packaged Flock app boots `dsh --profile flock`, which requires the flock
# profile to exist under the user's DSH_HOME/profiles/flock. This script stages
# that profile (official dsh-base + dsh-web-app + the Flock host plugins) into
# the runtime directory so the shell can copy it to the user's DSH_HOME on first
# run (v2.0 §11.5: "不现场 plugin add，把 profile 目录和已构建 bundle 打进
# DSH_HOME 模板或资源目录").
#
# The staged profile must be SELF-CONTAINED: our plugins (@flock/dsh-app,
# @flock/dsh-runtime) are added as pnpm links to this repo, which a packaged
# app cannot resolve. After `dsh plugin add`, this script replaces those links
# with real copies so the profile works with no dependency on this repo or the
# network at runtime.
#
# Usage:
#   DSH_VERSION=0.1.2-alpha.2 \
#   NPM_REGISTRY=https://registry.npmmirror.com \
#   sh scripts/build-flock-profile.sh <runtime_dir> <out_dir>
#     runtime_dir  : resources/runtime (must contain node + dsh)
#     out_dir      : where to write flock-profile/ (default <runtime_dir>)
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="${1:?usage: build-flock-profile.sh <runtime_dir> [out_dir]}"
OUT_DIR="${2:-$RUNTIME_DIR}"
DSH_VERSION="${DSH_VERSION:-0.1.2-alpha.2}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"

NODE_BIN="$RUNTIME_DIR/node"
DSH_BIN="$RUNTIME_DIR/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
PORTAL="/tmp/flock-profile-build-$$"
PROFILE_TMP="$PORTAL/home"
PLUGINS="plugins/flock-app plugins/flock-runtime"

[ -x "$NODE_BIN" ] || { echo "error: no node in runtime ($NODE_BIN)" >&2; exit 1; }
[ -f "$DSH_BIN" ] || { echo "error: no dsh bin in runtime ($DSH_BIN)" >&2; exit 1; }

dsh() {
  DSH_HOME="$PROFILE_TMP" "$NODE_BIN" "$DSH_BIN" "$@"
}

cleanup() { rm -rf "$PORTAL"; }
trap cleanup EXIT

echo "==> building flock profile template ($DSH_VERSION) into $OUT_DIR/flock-profile"
mkdir -p "$PROFILE_TMP"

echo "==> dsh plugin --profile flock add @deepseek-ai/dsh-web-app@$DSH_VERSION"
dsh plugin --profile flock add "@deepseek-ai/dsh-web-app@$DSH_VERSION" \
  || { echo "error: add dsh-web-app failed" >&2; exit 1; }

for p in $PLUGINS; do
  echo "==> dsh plugin --profile flock add $ROOT/$p"
  dsh plugin --profile flock add "$ROOT/$p" \
    || { echo "error: add $p failed" >&2; exit 1; }
done

# Install the official dsh-base server plugin set that `dsh web` ships but which
# is NOT part of dsh-web-app's minimal dependency closure. Without these the
# agent runtime has no tool scheduler: ctx.tools[TOOL_RUNTIME_SCHEDULER] is
# undefined and every agent run crashes with
# `Cannot read properties of undefined (reading 'prepare')`.
# (Known-good set, mirroring the official web profile's dsh-base layer.)
DASH_BASE_PLUGINS="
dsh-agent-loop dsh-agent-instructions dsh-system-prompt
dsh-tool-fs dsh-tool-fs-search dsh-tool-bash dsh-tool-str-replace-editor dsh-tool-jobs
dsh-tool-subagent dsh-tool-subagent-control dsh-tool-subagent-report
dsh-tool-todo dsh-tool-goal dsh-tool-ralph dsh-tool-workflow dsh-tool-web
dsh-sandbox-local dsh-sandbox-policy dsh-fs-sandbox dsh-fs-observation-policy
dsh-subprocess-local dsh-shell-env dsh-bash-sandbox dsh-pwsh-sandbox
dsh-permission-presets dsh-user-approval dsh-tool-ask-user dsh-user-questions dsh-llm-retry dsh-llm-deepseek
dsh-command-feedback dsh-command-goal dsh-command-compact
dsh-plan-mode dsh-goal-round-driver dsh-compaction-basic
dsh-compaction-tool-result-pruner dsh-repeat-tool-reminder
dsh-session-persistence-jsonl dsh-session-query-sqlite
dsh-session-title-first-prompt-llm dsh-session-telemetry-otel
dsh-session-checkpoint-policy dsh-spill-local dsh-spill-policy
dsh-token-meter dsh-skill dsh-skill-badge dsh-skill-filesystem dsh-jobs-local
dsh-attachment-local dsh-credentials-local dsh-settings-file
dsh-subagent-spawn-in-process dsh-subagent-fork-in-process
dsh-workflow-worker-thread
"
for p in $DASH_BASE_PLUGINS; do
  echo "==> dsh plugin --profile flock add @deepseek-ai/$p@$DSH_VERSION"
  dsh plugin --profile flock add "@deepseek-ai/$p@$DSH_VERSION" \
    || { echo "error: add $p failed" >&2; exit 1; }
done

# Disable the official /api RPC gateway (dsh-host-apiproxy) in the flock profile:
# it installs its own per-agent model selection, which would conflict with the
# flock-runtime one (our self-built UI speaks /flock/v1 only, not /api). Overlay
# on the profile's own cordis.patch.yml (a later load order than dsh-web-app's).
PATCH_APP="$PROFILE_TMP/profiles/flock/cordis.patch.yml"
# dsh 默认生成一个 `[]` 空 patch；去掉它，把我们的 patch（含注释）写成顶层 list，
# 否则 `[]` + `- id:` 会产生两个顶层文档导致 YAML 解析失败。
if [ -f "$PATCH_APP" ]; then
  sed -i.bak '/^\[\]$/d' "$PATCH_APP"
  rm -f "$PATCH_APP.bak"
fi
printf '# Disable official /api gateway: Flock speaks /flock/v1 only.\n- id: api-gateway\n  disabled: true\n' >> "$PATCH_APP"

# Activate the model-facing ask_user_question tool (dsh-tool-ask-user) so the
# agent can pause for a human decision (decision window). dsh-web-app's bundle
# knows this tool but does not include it; the service layer (dsh-user-questions)
# is already active via the profile.
printf '# Activate ask_user_question tool (decision window).\n- insert:\n    - id: tool-ask-user\n      name: "@deepseek-ai/dsh-tool-ask-user"\n' >> "$PATCH_APP"

# Make the Flock plugins self-contained: replace pnpm links with real copies.
FLOCK_NM="$PROFILE_TMP/profiles/flock/node_modules/@flock"
for d in dsh-app dsh-runtime; do
  if [ -L "$FLOCK_NM/$d" ]; then
    target="$(readlink "$FLOCK_NM/$d")"
    echo "==> materializing $FLOCK_NM/$d (was link -> $target)"
    rm -f "$FLOCK_NM/$d"
    cp -R "$target" "$FLOCK_NM/$d"
  fi
done

# Record a marker so the shell knows a self-contained flock profile is staged.
echo "==> staging profile to $OUT_DIR/flock-profile"
mkdir -p "$OUT_DIR"
rm -rf "$OUT_DIR/flock-profile"
cp -R "$PROFILE_TMP/profiles/flock" "$OUT_DIR/flock-profile"

echo "==> flock profile template size:"
du -sh "$OUT_DIR/flock-profile"
echo "done."
