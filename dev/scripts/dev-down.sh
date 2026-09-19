#!/usr/bin/env bash
# 停掉本地开发链路
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
CONF="$ROOT/dev/nginx/nginx.dev.conf"

if [ -f .runtime/nginx.pid ]; then
  nginx -p .runtime -c "$CONF" -s stop 2>/dev/null && echo "[dev-down] nginx 已停止" || echo "[dev-down] nginx 未在运行"
fi
PORT="${PORT:-9000}"
# 只杀"工作目录是本项目"的进程，避免误杀同端口的其他服务。
# 坑：不能把 awk 的单引号脚本嵌在双引号里 —— 那样 $4 会被外层 shell 先展开，
#     awk 拿到的是空模式，函数恒为假（已踩过）。必须先取值再比较。
owned_by_us() {
  local pid="${1:-}" cwd=""
  [ -n "$pid" ] || return 1
  cwd=$(lsof -p "$pid" 2>/dev/null | awk '$4=="cwd"{print $NF}')
  [ "$cwd" = "$ROOT" ]
}

STOPPED=0
# ① pid 文件 ② 端口反查 —— 两条都试，因为 pid 文件随时可能过期
for pid in "$(cat .runtime/hello.pid 2>/dev/null || true)" \
           "$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1)"; do
  [ -z "$pid" ] && continue
  if ! kill -0 "$pid" 2>/dev/null; then
    continue                        # 进程已经没了（旧的 pid 文件 / 上一轮已杀），不用管
  elif owned_by_us "$pid"; then
    kill "$pid" 2>/dev/null && STOPPED=1
  else
    echo "[dev-down] 跳过 pid ${pid}（不是本项目的进程）"
  fi
done
rm -f .runtime/hello.pid
[ "$STOPPED" = 1 ] && echo "[dev-down] 后端已停止" || echo "[dev-down] 后端未在运行"
