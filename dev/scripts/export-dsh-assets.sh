#!/usr/bin/env bash
# 打包"迁移时必须带走、但不在 git 里"的 dsh 个人资产。
#
# 为什么需要它：代码都在 git 里，但 dsh 的模型配置、记忆、自建 skill 全在 ~/.dsh，
# 换机器时最容易漏的就是这些 —— 漏了就得从头配一遍。
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DSH_DIR="${DSH_HOME:-$HOME/.dsh}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/.runtime/dsh-assets-$STAMP.tar.gz"
mkdir -p "$ROOT/.runtime"

ITEMS=()
for item in settings.yaml memories skills profiles .anonymous-user-id; do
  [ -e "$DSH_DIR/$item" ] && ITEMS+=("$item")
done

echo "[export] DSH_HOME = $DSH_DIR"
echo "[export] 打包内容：${ITEMS[*]}"
echo "[export] 跳过 node_modules（体积大、可重装）"
echo "[export] ⚠️  故意不含 .credentials.yaml（里面有 API Key）—— 请单独手工拷贝，"
echo "[export]     不要放进任何压缩包、不要进 git、不要发到聊天工具里。"

tar --exclude='node_modules' --exclude='*/node_modules' \
    -czf "$OUT" -C "$DSH_DIR" "${ITEMS[@]}" 2>/dev/null

if [ -s "$OUT" ]; then
  echo "[export] ✅ 已生成：$OUT"
  ls -lh "$OUT" | awk '{print "         大小:", $5}'
else
  echo "[export] ❌ 打包失败"; exit 1
fi
