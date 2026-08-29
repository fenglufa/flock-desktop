#!/bin/bash
# dev-restart-dsh.sh — 开发模式下同步 flock 后端插件到用户 profile 并重启 DSH。
#
# 用途：用 `tauri dev`（方案 A）开发时，改完 `plugins/flock-app` / `plugins/flock-runtime`
#       的后端代码后，运行本脚本同步到用户 profile；**再重启 `tauri dev` 进程**让 DSH 加载新后端。
#       **无需重新打包 / 重装应用**。
#
# 用法：
#   bash scripts/dev-restart-dsh.sh            # 同步插件 + kill 旧 DSH，然后提示重启 dev
#   bash scripts/dev-restart-dsh.sh --clean    # 同上，另删除 profile 强制下次 dev 从头重建
#
# 流程：
#   1. 把仓库 plugins/flock-app 与 plugins/flock-runtime 同步到
#      $DSH_HOME/profiles/flock/node_modules/@flock/*（用户共享 profile）。
#   2. 杀掉正在运行的 DSH（--profile flock）进程。
#   3. 提示：必须 Ctrl+C 停掉 `npm run dev` 再重跑（tauri dev 只在启动时拉一次 DSH；
#      不同步重启，运行中的 DSH 仍是旧后端，改动不生效 / 可能出现 id collision）。
#
# 注意：
#   - DSH_HOME 默认 = ~/Library/Application Support/Flock/dsh-home（与壳 paths.rs 一致）。
#   - 前端改动走 vite 热更新，不需要本脚本。
#   - 第一次 tauri dev 启动才会从 resources/runtime/flock-profile 创建 profile；
#     之后改后端只需本脚本同步 + 重启 dev，不再覆盖。
set -euo pipefail

CLEAN=0
[ "${1:-}" = "--clean" ] && CLEAN=1

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/Library/Application Support/Flock/dsh-home}"
PROFILE="$DSH_HOME/profiles/flock"
NM="$PROFILE/node_modules/@flock"

if [ "$CLEAN" = "1" ]; then
  echo "==> 删除 profile（下次 dev 从头重建）: $PROFILE"
  rm -rf "$PROFILE"
fi

if [ ! -d "$NM/dsh-app" ] || [ ! -d "$NM/dsh-runtime" ]; then
  echo "!! profile 尚未初始化（缺少 $NM/dsh-app | dsh-runtime）。" >&2
  echo "   请先跑一次 \`npm run dev\`（tauri dev）让壳创建 flock profile，再运行本脚本。" >&2
  exit 1
fi

echo "==> 同步 flock-app → $NM/dsh-app"
cp "$SCRIPT_DIR/plugins/flock-app/index.js"    "$NM/dsh-app/index.js"
cp "$SCRIPT_DIR/plugins/flock-app/db.js"       "$NM/dsh-app/db.js"

echo "==> 同步 flock-runtime → $NM/dsh-runtime"
cp "$SCRIPT_DIR/plugins/flock-runtime/index.js" "$NM/dsh-runtime/index.js"

echo "==> 重启 DSH"
# 杀掉所有 --profile flock 的 DSH（不同实例 / 旧端口）
pkill -f -- 'dsh/lib/bin.js --profile flock' 2>/dev/null && echo "    已终止旧 DSH 进程" || echo "    无运行中的 DSH"

echo
echo "✔ 后端插件已同步。"
echo "  ⚠ 必须重启 tauri dev 才能让新后端生效："
echo "    1) 在终端 Ctrl+C 停掉 \`npm run dev\`"
echo "    2) 重新 \`npm run dev\`（会重新拉起 DSH，加载最新的 flock 插件）"
echo "   （仅同步不重启 dev，运行中的 DSH 仍是旧代码，改动不生效 / 可能报 id collision）"
