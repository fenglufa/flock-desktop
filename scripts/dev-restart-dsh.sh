#!/bin/bash
# dev-restart-dsh.sh — 开发模式下同步 flock 后端插件到用户 profile 并重启 DSH。
#
# 用途：用 `tauri dev`（方案 A）开发时，改完 `plugins/flock-app` / `plugins/flock-runtime`
#       的后端代码后，运行本脚本即可让改动生效，**无需重新打包 / 重装应用**。
#
# 流程：
#   1. 把仓库 plugins/flock-app 与 plugins/flock-runtime 同步到
#      $DSH_HOME/profiles/flock/node_modules/@flock/*（用户共享 profile）。
#   2. 杀掉正在运行的 DSH（--profile flock）进程。
#   3. 提示重启：以 tauri dev 重新拉 DSH（或你已开着 vite，重进界面让壳重建）。
#
# 注意：
#   - DSH_HOME 默认 = ~/Library/Application Support/Flock/dsh-home（与壳 paths.rs 一致）。
#   - 前端改动走 vite 热更新，不需要本脚本。
#   - 第一次 tauri dev 启动才会从 resources/runtime/flock-profile 创建 profile；
#     之后改后端只需本脚本同步 + 重启，不再覆盖。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/Library/Application Support/Flock/dsh-home}"
PROFILE="$DSH_HOME/profiles/flock"
NM="$PROFILE/node_modules/@flock"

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
echo "✔ 后端插件已同步并重启信号已发。"
echo "  下一步（二选一）："
echo "    - 若 vite 仍在跑：让 tauri dev 重新拉起 DSH（Ctrl+C 重跑 \`npm run dev\` 最稳妥）。"
echo "    - 前端界面改动会自动热更新，无需本脚本。"
