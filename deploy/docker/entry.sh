#!/bin/sh
# 容器入口：先起容器内的转发层，再把参数原样交给 dsh。
#
# 端口约定（平台侧必须照着传）：
#   dsh  听 127.0.0.1:${DSH_PORT}（默认 3081）—— 它自己只肯绑回环
#   转发层听 0.0.0.0:${FORWARD_PORT}（默认 3080）—— 宿主把 127.0.0.1:<平台端口> 发布到这里
#
# 为什么这么绕：见 deploy/docker/forward.mjs 顶部注释（dsh 硬拒绝 0.0.0.0）。
set -e

DSH_PORT="${DSH_PORT:-3081}"
FORWARD_PORT="${FORWARD_PORT:-3080}"

if [ -f /usr/local/bin/forward.mjs ]; then
  node /usr/local/bin/forward.mjs "$FORWARD_PORT" "127.0.0.1:$DSH_PORT" &
fi

# 参数由平台拼（--profile / --patch / --host / --port / --trusted-host / --no-open）
exec dsh "$@"
