#!/usr/bin/env bash
# 给某个 URL 截图，用来验证页面渲染。
#
# 为什么要有这个脚本：这一轮里截图连续踩了两个坑，与其每次手敲，不如固定下来。
#   坑 1：headless 首次启动很慢，且　chromium 的日志走 stderr —— 用管道 tail 会把它吞掉，
#         于是"命令没输出"看起来像失败，其实是还在初始化。→ 日志落盘 + 轮询产物。
#   坑 2：默认 2x 缩放会让 980x4700 变成 1960x9400，超过读图工具单边 8192px 的上限。
#         → 强制 --force-device-scale-factor=1。
#
# 用法： dev/scripts/shot.sh <url> [宽] [高] [输出文件名]
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
URL="${1:?用法: shot.sh <url> [宽] [高] [输出名]}"
W="${2:-980}"
H="${3:-4700}"
OUT="${4:-shot.png}"

# 版本号会变（chromium-1161 → …），所以取最新一个
CHROME="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium 2>/dev/null | tail -1)"
if [ -z "$CHROME" ]; then echo "[shot] ❌ 找不到 chromium（ms-playwright 缓存里没有）"; exit 1; fi

mkdir -p "$ROOT/.runtime"
rm -f "$ROOT/.runtime/$OUT" "$ROOT/.runtime/shot.log"

"$CHROME" --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
  --force-device-scale-factor=1 --virtual-time-budget=8000 \
  --user-data-dir="$ROOT/.runtime/chrome-shot" \
  --window-size="$W,$H" \
  --screenshot="$ROOT/.runtime/$OUT" \
  "$URL" > "$ROOT/.runtime/shot.log" 2>&1 &
PID=$!

for _ in $(seq 1 120); do   # 之前是 40 秒 —— 加载带 iframe/WebSocket 的页面会超时（踩过）
  [ -s "$ROOT/.runtime/$OUT" ] && break
  sleep 1
done
# 等 chromium 自己退出：(1) 让 cookie/会话真正落盘（否则下一个用同一 profile 的截图看不到登录态）
#                          (2) 截图任务完成后 headless 会自行结束，最多等 8 秒
for _ in $(seq 1 8); do
  kill -0 "$PID" 2>/dev/null || break
  sleep 1
done
kill "$PID" 2>/dev/null

if [ -s "$ROOT/.runtime/$OUT" ]; then
  echo "[shot] ✅ .runtime/$OUT"
  sips -g pixelWidth -g pixelHeight "$ROOT/.runtime/$OUT" 2>/dev/null | tail -2
else
  echo "[shot] ❌ 没出图，chromium 日志尾部："
  tail -12 "$ROOT/.runtime/shot.log"
  exit 1
fi
