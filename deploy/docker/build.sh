#!/bin/bash
# 在服务器上建「一台 dsh 电脑」的镜像。可重复执行（幂等）。
#   bash /opt/ai-platform/deploy/docker/build.sh            # 用平台目录里的 packages/
#   bash /opt/ai-platform/deploy/docker/build.sh /opt/ai-platform-src
# 设计见 doc/硬隔离-容器方案.md
set -eu
PLATFORM=${1:-/opt/ai-platform}
DOCKER_DIR="$PLATFORM/deploy/docker"
VERSION=$(sed -n 's/^ARG DSH_VERSION=//p' "$DOCKER_DIR/Dockerfile" | head -1)
[ -n "$VERSION" ] || { echo "读不到 Dockerfile 里的 DSH_VERSION"; exit 2; }

CTX=/root/dsh-image
rm -rf "$CTX"; mkdir -p "$CTX"
cp "$DOCKER_DIR/Dockerfile" "$DOCKER_DIR/entry.sh" "$DOCKER_DIR/forward.mjs" "$CTX/"
cp -a "$PLATFORM/packages" "$CTX/packages"
rm -rf "$CTX"/packages/*/node_modules          # 上下文尽量小，别把 node_modules 塞进去

cd "$CTX"
echo "构建 platform-dsh:${VERSION}（上下文 $(du -sh "$CTX" | cut -f1)）"
docker build -t "platform-dsh:$VERSION" .
echo
echo "== 自检 =="
# 注意：dsh 本体是**运行时挂进来的**（见 Dockerfile 注释），所以自检也要挂上那棵树，
# 否则会 MODULE_NOT_FOUND —— 这是第一次改完自检就报错的原因。
docker run --rm --entrypoint sh \
  -v /usr/lib/node_modules/@deepseek-ai/dsh:/usr/local/lib/node_modules/@deepseek-ai/dsh:ro \
  "platform-dsh:$VERSION" -lc '
  printf "  dsh: "; dsh --version | head -1
  printf "  node: "; node -v
  printf "  插件: "; ls /opt/ai-platform/packages | tr "\n" " "; echo
  printf "  用户: "; id -u; echo
  printf "  工具链: "; for c in pnpm git python3 curl node; do printf "%s=%s " "$c" "$(command -v $c >/dev/null && echo 有 || echo 缺)"; done; echo
  printf "  省 token 工具: "; printf "repomix=%s " "$(repomix --version 2>/dev/null | head -1 || echo 缺)"
  printf "rg=%s" "$(rg --version 2>/dev/null | head -1 | awk "{print \$2}" || echo 缺)"; echo
  printf "  转发层: "; test -f /usr/local/bin/forward.mjs && echo 在 || echo 缺
  printf "  平台目录里有没有 server/data（应为空）: "; ls /opt/ai-platform | tr "\n" " "; echo
'
