#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 打一个"零外网也能部署"的离线包（拷到 U 盘带进学校）。
#
# 为什么需要：学校网络不一定能上 GitHub，甚至可能整个内网隔离。
# 这个包把「代码」和「dsh 的完整安装（含依赖）」都装进去，
# 现场只需要一台机器和一个 U 盘。
#
# 用法：  dev/scripts/../deploy/make-offline-bundle.sh        # 在本机（有网）跑
#         tar -xzf 产物 → 按包里的 README 在服务器上装
# ─────────────────────────────────────────────────────────────
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAMP="$(date +%Y%m%d)"
WORK="$ROOT/.runtime/offline-bundle"
OUT="$ROOT/.runtime/ai-platform-offline-$STAMP.tar.gz"
GLOBAL_ROOT="$(npm root -g)"
DSH_PKG="$GLOBAL_ROOT/@deepseek-ai/dsh"

echo "[bundle] 工作目录：$WORK"
[ -d "$DSH_PKG" ] || { echo "  ❌ 找不到全局 dsh：$DSH_PKG"; exit 1; }

rm -rf "$WORK"; mkdir -p "$WORK/code" "$WORK/dsh-npm"

echo "[bundle] 1/4 打包代码（只取 git 已提交的内容，干净）"
if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$ROOT" archive --format=tar HEAD | tar -x -C "$WORK/code"
else
  tar -C "$ROOT" --exclude=.git --exclude=.runtime -cf - . | tar -x -C "$WORK/code"
fi
echo "        $(find "$WORK/code" -type f | wc -l | tr -d " ") 个文件"

echo "[bundle] 2/4 拷贝 dsh 完整安装（含 240 个依赖，约 271MB）"
# 用 tar 管道而不是 cp -R：保 symlink，且不受沙箱丢文件的坑影响
tar -C "$DSH_PKG" -cf - . | tar -x -C "$WORK/dsh-npm"
echo "        $(du -sh "$WORK/dsh-npm" | cut -f1)"

echo "[bundle] 3/4 写现场说明"
cat > "$WORK/README-先读我.md" <<GUIDE
# 离线部署包（AI 学习平台）

这个包不依赖任何外网。步骤：

1. 装 Node.js（服务器上如果没有）：把 node 也放进 U 盘，或用系统包管理器装。

2. 把 dsh 装成全局命令：
   mkdir -p ~/.npm-global/lib/node_modules/@deepseek-ai
   cp -R dsh-npm ~/.npm-global/lib/node_modules/@deepseek-ai/dsh
   ln -sf ~/.npm-global/lib/node_modules/@deepseek-ai/dsh/lib/bin.js ~/.npm-global/bin/dsh
   chmod +x ~/.npm-global/bin/dsh
   export PATH="$HOME/.npm-global/bin:$PATH"
   dsh --version        # 能打印版本就成功

3. 跑部署脚本：
   cd code
   sudo DOMAIN=你的域名 MODEL_API_KEY=学校给的key ./deploy/install.sh

## 注意
- dsh-npm 里有 node-pty 的全平台预编译（linux-x64 / linux-arm64 都在），拷过来可直接用。
- 前提是新机器的 Node 主版本与本机相近（本机是 v24）。差太多建议改用 npm 镜像重装。
- 包里**没有任何密钥**。模型密钥由学校提供，运行时通过环境变量传入。
GUIDE
echo "        README-先读我.md"

echo "[bundle] 4/4 压缩（约需 1 分钟）"
tar -czf "$OUT" -C "$WORK" .
echo "[bundle] ✅ $OUT"
ls -lh "$OUT" | awk '{print "        大小:", $5}'
echo "[bundle] 校验和（拷到 U 盘后核对，防拷贝损坏）："
shasum -a 256 "$OUT" | awk '{print "        "$1}'
