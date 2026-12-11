#!/bin/sh
# qiao 安装器 —— 一条命令装成 `qiao`，之后不用再写 node qiao.mjs
#
# 用法：
#   curl -fsSL http://平台地址/cli/install.sh | sh -s -- http://平台地址
#
# 装到 ~/.local/bin/qiao（可用 QIAO_BIN_DIR 改）；需要 Node 18+ 和 git。
set -eu
BASE=${1:-http://43.128.43.12.sslip.io}
BASE=${BASE%/}
DIR=${QIAO_BIN_DIR:-$HOME/.local/bin}

if ! command -v node >/dev/null 2>&1; then
  echo "✗ 先装 Node 18+：https://nodejs.org/（装完重开终端）"
  exit 1
fi
command -v git >/dev/null 2>&1 || echo "（提示：没装 git，仓库相关命令会用不了）"

mkdir -p "$DIR"
tmp="$DIR/.qiao.download"
curl -fsSL "$BASE/cli/qiao.mjs" -o "$tmp"
chmod +x "$tmp"
mv "$tmp" "$DIR/qiao"
echo "✓ 已安装：$DIR/qiao"

case ":$PATH:" in
  *":$DIR:"*) ;;
  *) echo "把下面这行加进 ~/.zshrc 或 ~/.bashrc，然后重开终端："
     echo "  export PATH=\"$DIR:\$PATH\"" ;;
esac

echo ""
"$DIR/qiao" status 2>/dev/null || true
echo "下一步：qiao login"
