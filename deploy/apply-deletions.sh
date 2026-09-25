#!/bin/bash
# 在【服务器上】执行：按"上一次上线清单"删除本地已经下线的文件。
#
# 为什么单独成一个文件、而不是内联在 deploy.sh 的 ssh "…" 里：
# 内联要同时穿越本地 shell、ssh、远程 shell 三层引号，还要处理 $ 与 $$ ——
# 2026-09-26 连着写错三次（$ 被展开、\d 被转义、内层引号把字符串提前闭合）。
# 独立文件没有这一层，本地只管把它喂给远程 bash。
#
# 调用（由 deploy/deploy.sh 负责）：
#   printf '%s\n' $FILES | ssh … "cat > /tmp/deploy-<stamp>.manifest"
#   ssh … "bash -s -- $LIVE $STAMP /tmp/deploy-<stamp>.manifest $ROOTS" < deploy/apply-deletions.sh
#
# 规矩：只删"上一次清单里有、这一次清单里没有"的文件。
# 服务器上有一些不经过 git 的文件（例如手工安装的 web/preview/demo.mp4），
# 绝不能用"git 里没有就删"的规则 —— 那会把它们误删（真踩过）。
set -eu

LIVE=${1:?用法: apply-deletions.sh <平台目录> <备份时间戳> <清单文件> [根目录…]}
STAMP=${2:?}
MANIFEST=${3:?}
shift 3
[ $# -gt 0 ] || { echo "  · 没有指定根目录，跳过删除同步"; exit 0; }
[ -f "$MANIFEST" ] || { echo "  · 没找到清单 ${MANIFEST}，跳过删除同步"; exit 0; }

cd "$LIVE"
for R in "$@"; do
  MAN="$LIVE/.deploy-manifest-$R"
  want=/tmp/want-$STAMP-$R
  grep "^$R/" "$MANIFEST" | sort > "$want"
  if [ -f "$MAN" ]; then
    sort "$MAN" > /tmp/prev-$STAMP-$R
    comm -23 /tmp/prev-$STAMP-$R "$want" > /tmp/gone-$STAMP-$R
    while read -r f; do
      [ -n "$f" ] || continue
      [ -e "$LIVE/$f" ] || continue
      mkdir -p "/root/bak-$STAMP/opt/$(dirname "$f")"
      cp -a "$LIVE/$f" "/root/bak-$STAMP/opt/$f"      # 删之前一定留备份
      rm -f "$LIVE/$f"
      echo "  🗑  线上删除（这次不再包含）：$f"
    done < /tmp/gone-$STAMP-$R
    find "$R" -type d -empty -delete 2>/dev/null || true
    rm -f /tmp/prev-$STAMP-$R /tmp/gone-$STAMP-$R
  else
    echo "  · $R 还没有上线清单（第一次），这次不做删除"
  fi
  install -o aiplatform -g aiplatform -m 644 "$want" "$MAN"
  rm -f "$want"
done
