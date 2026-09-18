#!/usr/bin/env bash
# 一键拉起本地开发链路：node 后端 + nginx 反代
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
mkdir -p .runtime
PORT="${PORT:-9000}"

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[dev-up] 端口 $PORT 已被占用，跳过后端启动"
else
  # 不能只用 nohup：在"调用结束就清理整个进程组"的环境里（工具调用 / CI），
  # 后台进程会被连带杀掉。setsid 新建会话让它真正脱离。
  # exec 替换进程映像，所以 $! 记下的 pid 就是 node 自己的 pid。
  PORT="$PORT" perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec failed"' \
    node dev/server/hello.mjs >> .runtime/hello.log 2>&1 &
  echo $! > .runtime/hello.pid
  echo "[dev-up] 后端已启动 pid=$(cat .runtime/hello.pid)"
fi

CONF="$ROOT/dev/nginx/nginx.dev.conf"
nginx -p .runtime -c "$CONF" -t
nginx -p .runtime -c "$CONF"
echo "[dev-up] nginx 已启动 pid=$(cat .runtime/nginx.pid 2>/dev/null || echo '?')"
echo "[dev-up] 验证： curl --resolve ai.test:8080:127.0.0.1 http://ai.test:8080/"
