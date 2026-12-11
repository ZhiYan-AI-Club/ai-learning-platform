# 一台"dsh 电脑"的镜像 —— 设计见 doc/硬隔离-容器方案.md
#
# 三条硬要求（改这个文件前先读）：
#  1. **dsh 版本必须与线上宿主机一致**，否则插件/补丁行为会漂移（升级时两边一起改）。
#  2. **平台插件放在与宿主机相同的绝对路径** `/opt/ai-platform/packages/…`，
#     这样 skin.patch.yml 里那些 file:// 路径不用改写，两边共用同一份补丁生成逻辑。
#  3. 镜像里**不放** server/、data/、任何凭据 —— 学生只能看见挂进来的 dsh-home 与 workspace。
FROM node:22-bookworm-slim

ARG DSH_VERSION=0.2.1-rc.5
ARG PNPM_VERSION=12.4.2

# 工具链必须与宿主机对齐 —— 缺一样 dsh 可能就起不来：
#   pnpm 是**硬依赖**（dsh 用它建 profile 树：cordis.yml / pnpm-workspace.yaml），
#   缺了报 "plugin(s) failed to load: @deepseek-ai/dsh-sandbox-local"（第一次构建就踩了）。
#   git / python3 / curl 是给同学干活用的（宿主上都有），版本也照着宿主来。
#   ripgrep —— 2026-09-27 加。省 token 的**大头**其实是"少读"，不是"压缩"：
#     AI 找东西时常用 cat/grep 把整个文件或整份日志读进来，而 rg 能先把范围缩到"只要文件名"
#     （实测：读一个文件 6076 字节 vs `rg -l` 19 字节；整份日志 68481 字节 vs 相关几行 452 字节）。
#     它同时比 grep 快很多，默认跳过 .gitignore 与二进制文件。用法已写进 AI 工作规矩 v11。
RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-pip curl ca-certificates procps ripgrep \
 && rm -rf /var/lib/apt/lists/*
RUN npm i -g pnpm@${PNPM_VERSION} && npm cache clean --force

# 省 token 的全局小工具（2026-09-27 他："把一些轻量的、能省掉一些 token 的，直接装到服务器全局"）
#   repomix —— 把项目打包成一份"给 AI 看的摘要/结构图"：
#     repomix --no-files     只要目录树 + 每个文件的 token 数（实测整仓 1342 token，占全量的 0.3%）
#     repomix --compress     tree-sitter 只留类/函数/接口（实测 server/ 从 7.2 万 → 2.7 万 token，省 63%）
#   为什么装进**镜像**：学生的工作台跑在容器里，宿主机全局装的命令它看不见（容器只有挂进去的目录）。
#   为什么不装 ast-grep：它的二进制叫 `sg`，和系统自带的 `sg`（shadow 的切组命令）撞名，
#   硬装会覆盖系统命令 —— 不值当，AI 用 grep 大体能顶。
RUN npm i -g repomix@1.18.1 && npm cache clean --force

# dsh 本体**不打进镜像**：改成运行时把宿主那棵树只读挂进来
#   -v /usr/lib/node_modules/@deepseek-ai/dsh:/usr/local/lib/node_modules/@deepseek-ai/dsh:ro
# 为什么：`npm i -g @deepseek-ai/dsh` 在容器里只装出 ~120 个包，而宿主这棵树有 240 个
# （web profile 要用的 dsh-sandbox-local / dsh-client-ui-* / dsh-llm-* 会缺 → 启动即
#  "plugin(s) failed to load: @deepseek-ai/dsh-sandbox-local"）。挂宿主那棵树同时解决
# 两件事：插件一个不少，而且**版本永远和宿主一致**（不会出现镜像/宿主两套 dsh）。
# 这里放一个入口脚本，指向挂进来的位置。
RUN printf '#!/bin/sh\nexec node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"\n' > /usr/local/bin/dsh \
 && chmod 0755 /usr/local/bin/dsh

# 平台插件（皮肤 / 工作台 UI / 身份说明书 / 复盘工具）
COPY packages/ /opt/ai-platform/packages/

# 容器内非 root；/work 是学生的工作区挂载点。
# UID/GID 特意与宿主机的 aiplatform（999:988）对齐：挂载目录里的文件属主两边一致，
# 否则容器里写的文件在宿主上属于别人，平台（aiplatform）会读得到、改不了。
# 注意：这不是放宽隔离 —— 容器仍然没有 capability、看不到挂载之外的一切。
RUN groupadd -g 988 student \
 && useradd -m -u 999 -g 988 -s /bin/bash student \
 && mkdir -p /work \
 && chown -R student:student /work
# 容器内转发层：dsh 只肯绑回环，靠它在容器内把 0.0.0.0:3080 转到 127.0.0.1:3081。
# 注意顺序：这两行必须在 `USER student` **之前** —— 切了用户再 chmod /usr/local/bin 会 Operation not permitted。
# 别用 COPY --chmod=0755：那是 BuildKit 专有语法，经典构建器会报
# "the --chmod option requires BuildKit"。这里就用普通 COPY + root 身份 chmod。
COPY forward.mjs /usr/local/bin/forward.mjs
COPY entry.sh /usr/local/bin/entry.sh
RUN chmod 0755 /usr/local/bin/forward.mjs /usr/local/bin/entry.sh

USER student
WORKDIR /work
ENV HOME=/home/student \
    DSH_HOME=/home/student/.dsh \
    NODE_ENV=production

EXPOSE 3080

# 入口会先起转发层，再把参数交给 dsh（见 entry.sh 顶部的端口约定）
ENTRYPOINT ["/usr/local/bin/entry.sh"]
