#!/bin/bash
# 把仓库里的 nginx 主配置渲染并应用到 /etc/nginx/conf.d/ai-platform.conf。
#
# 为什么不放进 publish-from-checkout.sh：这份配置写错就是整站 502，
# 而且它不在 /opt/ai-platform 里面。所以单独一条命令、默认只 diff、--yes 才装。
#
# 用法：
#   bash deploy/apply-nginx.sh                # 渲染 + 和线上 diff，不动
#   bash deploy/apply-nginx.sh --yes          # 备份 → 装 → nginx -t → reload
#   bash deploy/apply-nginx.sh --out /tmp/x   # 只渲染到别处（自测）
#
# 两个占位符的值从 systemd 的 Environment 读；自测时用同名环境变量覆盖。
set -euo pipefail
cd "$(dirname "$0")/.."

LIVE=/etc/nginx/conf.d/ai-platform.conf
SRC=deploy/nginx.http.conf
YES=0
OUT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES=1 ;;
    --out) OUT="${2:?--out 后面要给文件}"; shift ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "不认识的参数：$1" >&2; exit 2 ;;
  esac
  shift
done

say() { echo "▸ $*"; }

IP=${PLATFORM_PUBLIC_IP:-}
SUFFIX=${PLATFORM_SUBDOMAIN_SUFFIX:-}
if [ -z "$IP" ] || [ -z "$SUFFIX" ]; then
  LINE=$(systemctl show -p Environment ai-platform 2>/dev/null | sed 's/^Environment=//' || true)
  for kv in $LINE; do
    k=${kv%%=*}; v=${kv#*=}; v=${v%\"}; v=${v#\"}
    case "$k" in
      PLATFORM_PUBLIC_IP) IP=${IP:-$v} ;;
      PLATFORM_SUBDOMAIN_SUFFIX) SUFFIX=${SUFFIX:-$v} ;;
    esac
  done
fi
[ -n "$IP" ] && [ -n "$SUFFIX" ] || { echo "⛔ 取不到公网 IP / 子域后缀" >&2; exit 1; }

TMP=$(mktemp); trap 'rm -f "$TMP"' EXIT
sed -e "s#__PUBLIC_IP__#$IP#g" -e "s#__SUFFIX__#$SUFFIX#g" "$SRC" > "$TMP"

if [ -n "$OUT" ]; then cp "$TMP" "$OUT"; say "渲染到 $OUT"; exit 0; fi

[ -f "$LIVE" ] || { echo "⛔ 线上配置不存在：$LIVE" >&2; exit 1; }
if diff -q "$TMP" "$LIVE" >/dev/null; then say "和线上一样，不用装"; exit 0; fi

say "和线上的差异（线上 → 仓库渲染后）："
diff -u "$LIVE" "$TMP" | sed -n '3,40p' | sed 's/^/  /'

if [ "$YES" = 0 ]; then
  echo; say "只是预览。确认无误加 --yes 才会装。"
  exit 0
fi

STAMP=$(date +%Y%m%d-%H%M%S)
BAK=/root/bak-$STAMP
mkdir -p "$BAK"; cp -a "$LIVE" "$BAK/ai-platform.conf"
say "备份 → $BAK/ai-platform.conf"

install -m 644 -o root -g root "$TMP" "$LIVE"
if ! nginx -t > /tmp/nginx-t.$$ 2>&1; then
  say "nginx -t 不过，回滚"
  sed 's/^/  /' /tmp/nginx-t.$$
  cp -a "$BAK/ai-platform.conf" "$LIVE"
  rm -f /tmp/nginx-t.$$
  exit 1
fi
rm -f /tmp/nginx-t.$$
systemctl reload nginx
say "已生效（reload，不中断已有连接）"
