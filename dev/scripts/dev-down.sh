#!/usr/bin/env bash
# 停掉本地开发链路
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
CONF="$ROOT/dev/nginx/nginx.dev.conf"

if [ -f .runtime/nginx.pid ]; then
  nginx -p .runtime -c "$CONF" -s stop 2>/dev/null && echo "[dev-down] nginx 已停止" || echo "[dev-down] nginx 未在运行"
fi
if [ -f .runtime/hello.pid ]; then
  kill "$(cat .runtime/hello.pid)" 2>/dev/null && echo "[dev-down] 后端已停止" || echo "[dev-down] 后端未在运行"
  rm -f .runtime/hello.pid
fi
