#!/usr/bin/env bash
# 一键拉起本地开发链路：node 后端 + nginx 反代
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
mkdir -p .runtime
PORT="${PORT:-9000}"
CONF="$ROOT/dev/nginx/nginx.dev.conf"
# 子域名 + 单端口模式（本地用 sslip.io：127.0.0.1.sslip.io 与 <账号>.127.0.0.1.sslip.io 都解析到本机）
export PLATFORM_SUBDOMAIN_SUFFIX="${PLATFORM_SUBDOMAIN_SUFFIX:-127.0.0.1.sslip.io}"
export NGINX_ROUTES_FILE="$ROOT/.runtime/instances.d/instances.conf"
export NGINX_RELOAD_CMD="nginx -p $ROOT/.runtime -c $CONF -s reload"
export NGINX_INSTANCE_LISTEN="${NGINX_INSTANCE_LISTEN:-8080}"


# 端口才是事实：hello.pid 可能是过期的（进程被换掉、或上次启动中途失败）。
# 所以每次都用端口反查真实 pid 并回写 —— 保证 dev-down.sh 永远杀得掉。
listen_pid() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1; }

LIVE="$(listen_pid || true)"
if [ -n "$LIVE" ]; then
  echo "[dev-up] 端口 $PORT 已被 pid $LIVE 占用，跳过后端启动（已校准 pid 文件）"
  echo "$LIVE" > .runtime/hello.pid
else
  # 不能只用 nohup：在"调用结束就清理整个进程组"的环境里（工具调用 / CI），
  # 后台进程会被连带杀掉。setsid 新建会话让它真正脱离。
  # exec 替换进程映像，所以 $! 记下的 pid 就是 node 自己的 pid。
  PORT="$PORT" PLATFORM_SUBDOMAIN_SUFFIX="$PLATFORM_SUBDOMAIN_SUFFIX" \
    NGINX_ROUTES_FILE="$NGINX_ROUTES_FILE" NGINX_RELOAD_CMD="$NGINX_RELOAD_CMD" \
    NGINX_INSTANCE_LISTEN="$NGINX_INSTANCE_LISTEN" \
    perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec failed"' \
    node server/app.mjs >> .runtime/api.log 2>&1 &
  echo $! > .runtime/hello.pid
  echo "[dev-up] 后端已启动 pid=$(cat .runtime/hello.pid)"
fi


# 校验配置（nginx 会先尝试写编译期默认日志，那行告警无害，过滤掉）
if nginx -p .runtime -c "$CONF" -t 2>&1 | grep -q "test is successful"; then
  echo "[dev-up] nginx 配置校验通过"
else
  echo "[dev-up] ❌ nginx 配置校验失败，已中止"
  nginx -p .runtime -c "$CONF" -t
  exit 1
fi

# 已在运行就重载，否则启动（这样反复跑 dev-up.sh 是幂等的）
if [ -f .runtime/nginx.pid ] && kill -0 "$(cat .runtime/nginx.pid)" 2>/dev/null; then
  nginx -p .runtime -c "$CONF" -s reload
  echo "[dev-up] nginx 已在运行，已重载配置（pid $(cat .runtime/nginx.pid)）"
else
  nginx -p .runtime -c "$CONF"
  echo "[dev-up] nginx 已启动 pid=$(cat .runtime/nginx.pid 2>/dev/null || echo '?')"
fi
echo "[dev-up] 平台主页： http://127.0.0.1.sslip.io:8080/"
echo "[dev-up] 工作台将是： http://<账号>.127.0.0.1.sslip.io:8080/"
echo "[dev-up] 验证域名链路： curl --resolve 127.0.0.1.sslip.io:8080:127.0.0.1 http://127.0.0.1.sslip.io:8080/"
