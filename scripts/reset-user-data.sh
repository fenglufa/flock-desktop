#!/bin/bash
# reset-user-data.sh — 清空 Flock 用户数据（会话/消息/DSH 会话日志），保留配置与凭据，重来一遍。
#
# 适用：会话数据异常（如 id collision、状态混乱）想“全新开始”。
#
# 会删除（重置后这些都从空开始）：
#   - flock.sqlite                 会话列表与消息历史（产品库）
#   - $DSH_HOME/sessions           各会话的 DSH 持久化日志（id collision 来源）
#   - $DSH_HOME/logs               运行日志
#   - runtime.json                 运行时状态（端口/pid）
#   - workspace/*                  工作区里的文件（可选）
# 保留（不会删）：
#   - $DSH_HOME/.credentials.yaml  DeepSeek API Key（重要！删了 DSH 会拒绝启动）
#   - $DSH_HOME/profiles/flock     flock profile（flock 插件）
#
# 用法：
#   bash scripts/reset-user-data.sh
# 执行前会把要删的目录/文件列出来并要你确认（y/N）。
#
# 之后重新开始：`npm run dev`。
set -uo pipefail

DATA_DIR="${FLOCK_DATA_DIR:-$HOME/Library/Application Support/Flock}"
DSH_HOME="$DATA_DIR/dsh-home"

# 要清理的项目
TARGETS=(
  "$DATA_DIR/flock.sqlite"
  "$DSH_HOME/sessions"
  "$DATA_DIR/logs"
  "$DATA_DIR/runtime.json"
  "$DATA_DIR/workspace"
)

echo "即将删除以下内容（恢复为全新）:"
for t in "${TARGETS[@]}"; do
  [ -e "$t" ] && echo "  - $t"
done
echo
echo "保留（不删除）:"
echo "  - $DSH_HOME/.credentials.yaml"
echo "  - $DSH_HOME/profiles/flock"
echo
read -r -p "确认清理这些数据？输入 y 继续，其它取消: " ans
[ "$ans" = "y" ] || { echo "已取消。"; exit 0; }

echo "==> 停止正在运行的 DSH（--profile flock）"
pkill -f -- 'dsh/lib/bin.js --profile flock' 2>/dev/null && echo "    已停止旧 DSH" || echo "    无运行中的 DSH"
sleep 1

echo "==> 清理数据"
for t in "${TARGETS[@]}"; do
  if [ -d "$t" ]; then
    rm -rf "$t" && echo "    已删目录: $t"
  elif [ -f "$t" ]; then
    rm -f "$t" && echo "    已删文件: $t"
  fi
done

# workspace 保留目录本身（很多逻辑假定存在），只清内容
mkdir -p "$DATA_DIR/workspace"

echo
echo "✔ 数据已重置。"
echo "  请重新运行 \`npm run dev\` 开始一个全新的 Flock（会话列表为空、DSH 会话日志为空）。"
echo "  （你的 API Key 与 flock profile 已保留，不会影响启动。）"
