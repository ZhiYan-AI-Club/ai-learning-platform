#!/bin/bash
# 在服务器上从一份 git checkout 发布 —— 不经过本机、不经过 SSH。
#
# 为什么不用 deploy/deploy.sh：那个脚本从发布机 SSH 推文件，要求那台机器上有一把
# 能登 root 的私钥。学校电脑是共享的，那把钥匙不该出现在那儿；而且学校网络可能
# 连 22 都不开。这个脚本只读本地 checkout，写 /opt/ai-platform。
#
# 默认只体检 + 报告要改什么，**加 --yes 才真动**。发布失败会从备份自动回滚。
#
# 用法：
#   bash deploy/publish-from-checkout.sh                 # 只报告，不动
#   bash deploy/publish-from-checkout.sh --yes           # 真发布（重启 + 健康检查）
#   bash deploy/publish-from-checkout.sh --yes --no-restart
# 本地自测（不碰线上）：
#   bash deploy/publish-from-checkout.sh --yes --skip-sync --allow-dirty --no-restart \
#        --root /tmp/fake-live --state /tmp/fake-state --owner "$(id -un):$(id -gn)" \
#        --from <旧提交>
#
# 退出码：0 成功或没有变化；1 门禁/发布失败（已回滚）；2 参数错。
set -euo pipefail
cd "$(dirname "$0")/.."

LIVE=/opt/ai-platform
STATE=/var/lib/ai-platform-deploy
SERVICE=ai-platform
OWNER=aiplatform:aiplatform
UPSTREAM=${UPSTREAM:-origin/main}
BAKROOT=${BAKROOT:-/root}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1/api/status}
ROOTS="web server packages tools deploy"
STAMP=$(date +%Y%m%d-%H%M%S)

YES=0
RESTART=1
SKIP_SYNC=0
ALLOW_DIRTY=0
FROM=""

while [ $# -gt 0 ]; do
  case "$1" in
    --yes)         YES=1 ;;
    --no-restart)  RESTART=0 ;;
    --skip-sync)   SKIP_SYNC=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --from)        FROM="${2:?--from 后面要给提交}"; shift ;;
    --root)        LIVE="${2:?--root 后面要给目录}"; shift ;;
    --state)       STATE="${2:?--state 后面要给目录}"; shift ;;
    --owner)       OWNER="${2:-}"; shift ;;
    -h|--help)     sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)             echo "不认识的参数：$1" >&2; exit 2 ;;
  esac
  shift
done

say() { echo "▸ $*"; }
die() { echo "⛔ $*" >&2; exit 1; }
hr()  { echo "──────────────────────────────────────────────"; }

# 回滚要 rm -rf 这些目录，先把“明显不是平台目录”的挡掉
case "$LIVE" in
  ""|"/"|"/opt"|"/opt/"|"/usr"|"/usr/"|"$HOME") die "LIVE 不像平台目录：$LIVE" ;;
esac
[ -d "$LIVE" ] || die "目录不存在：$LIVE"
git rev-parse --git-dir >/dev/null 2>&1 || die "不在 git 仓库里"

# ── 前提：main、干净、并且就是远端最新 ──────────────────────────────
BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$BRANCH" = main ] || die "当前分支是 ${BRANCH}，只允许从 main 发布"
if [ "$ALLOW_DIRTY" = 0 ]; then
  DIRTY=$(git status --porcelain | head -5)
  [ -z "$DIRTY" ] || die "工作树不干净（会漏文件/装错版本）：
$DIRTY"
fi
if [ "$SKIP_SYNC" = 0 ]; then
  REMOTE=${UPSTREAM%%/*}
  git fetch --quiet "$REMOTE" || die "fetch $REMOTE 失败（网络或部署公钥）"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse "$UPSTREAM")" ] ||
    die "HEAD 不是 $UPSTREAM 最新 —— 先 pull，别拿旧代码覆盖线上"
fi

# ── 门禁：只跑不依赖线上状态的那几项（完整 preflight 留在开发机）──────
hr
say "门禁"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

: > "$TMP/js-bad"
git ls-files server tools packages | grep -E '\.(mjs|js)$' | while IFS= read -r f; do
  node --check "$f" >/dev/null 2>&1 || echo "$f" >> "$TMP/js-bad"
done
if [ -s "$TMP/js-bad" ]; then
  echo "  ❌ JS 语法错："
  sed 's/^/     /' "$TMP/js-bad"
  die "门禁不过"
fi
say "  ① JS 语法 OK"

HTML=$(git ls-files web | grep '\.html$' || true)
[ -n "$HTML" ] || die "web/ 下没有 HTML，清单不对"
node .runtime/check-html-js.mjs $HTML >/dev/null || die "网页内联脚本语法错"
say "  ② 网页内联脚本 OK"

node .runtime/check-generated-html.mjs >/dev/null || die "服务端生成的页面脚本语法错"
say "  ③ 服务端生成页面 OK"

node .runtime/test-subdomain.mjs >/dev/null || die "子域自检失败"
say "  ④ 子域 OK"

if command -v nginx >/dev/null 2>&1; then
  node .runtime/render-routes-once.mjs > "$TMP/routes.conf"
  mkdir -p "$TMP/body" "$TMP/proxy"
  printf 'user www-data;\nworker_processes 1;\nerror_log %s/error.log;\npid %s/nginx.pid;\nevents { worker_connections 64; }\nhttp {\n  access_log off;\n  client_body_temp_path %s/body;\n  proxy_temp_path %s/proxy;\n  include %s/routes.conf;\n}\n' \
    "$TMP" "$TMP" "$TMP" "$TMP" "$TMP" > "$TMP/nginx.conf"
  if nginx -t -c "$TMP/nginx.conf" >"$TMP/out" 2>&1; then
    say "  ⑤ nginx 路由 OK"
  else
    sed 's/^/     /' "$TMP/out"
    die "nginx 不认这份路由表"
  fi
else
  say "  · 没装 nginx，跳过路由检查"
fi

# ── 要装哪些、删哪些（以上次成功发布的提交为基准）────────────────────
FROM=${FROM:-$(cat "$STATE/last-commit" 2>/dev/null || true)}
if [ -n "$FROM" ]; then
  git cat-file -e "${FROM}^{commit}" 2>/dev/null || die "找不到上次发布的提交：$FROM"
  FROM=$(git rev-parse "$FROM")   # 记全 sha，别把 HEAD~1 这种相对写法写进状态文件
  CHANGED=$(git diff --name-only --diff-filter=AM "$FROM" HEAD -- $ROOTS || true)
  DELETED=$(git diff --name-only --diff-filter=D "$FROM" HEAD -- $ROOTS || true)
else
  CHANGED=$(git ls-files -- $ROOTS)
  DELETED=""
  say "没有上次发布的记录 —— 按第一次发布处理，全量装"
fi

NCH=$(printf '%s\n' "$CHANGED" | sed '/^$/d' | wc -l | tr -d ' ')
NDEL=$(printf '%s\n' "$DELETED" | sed '/^$/d' | wc -l | tr -d ' ')
echo
say "改动 $NCH 个文件，删除 $NDEL 个（基准：${FROM:-无}）"
if [ -n "$CHANGED" ]; then printf '%s\n' "$CHANGED" | sed 's/^/     /' | head -20; [ "$NCH" -gt 20 ] && echo "     …还有 $((NCH-20)) 个"; fi
if [ -n "$DELETED" ]; then printf '%s\n' "$DELETED" | sed 's/^/     删 /' | head -10; fi

# 只动了 web/ 就不用重启：nginx 直出，刷新即生效（和 deploy.sh --static 同一条路）。
# 这样在学校改文案/样式不会把全班的工作台打断。
NONWEB=$(printf '%s\n%s\n' "$CHANGED" "$DELETED" | sed '/^$/d' | grep -v '^web/' || true)
if [ "$RESTART" = 1 ] && [ -z "$NONWEB" ] && [ $((NCH + NDEL)) -gt 0 ]; then
  RESTART=0
  say "只改了前端 —— 不重启，刷新即生效"
fi

if [ "$NCH" = 0 ] && [ "$NDEL" = 0 ]; then
  mkdir -p "$STATE"
  echo "$(git rev-parse HEAD)" > "$STATE/last-commit"
  say "没有变化，什么都没动"
  exit 0
fi

if [ "$YES" = 0 ]; then
  echo
  say "只是报告，没有动。确认无误加 --yes 才会发布。"
  exit 0
fi

# ── 备份 → 装 → 删 ────────────────────────────────────────────────
hr
mkdir -p "$STATE" "$BAKROOT" || die "建状态/备份目录失败（要 root）"
BAK="$BAKROOT/bak-$STAMP"
mkdir -p "$BAK"
DIRS=""
for d in $ROOTS; do [ -d "$LIVE/$d" ] && DIRS="$DIRS $d"; done
if [ -n "$DIRS" ]; then
  tar czf "$BAK/tree.tgz" -C "$LIVE" $DIRS || die "备份失败"
  say "备份 → $BAK/tree.tgz（$(du -h "$BAK/tree.tgz" | cut -f1)）"
else
  say "线上还没有这几个目录，跳过备份"
fi

for f in $CHANGED; do
  [ -f "$f" ] || continue
  mkdir -p "$LIVE/$(dirname "$f")"
  if [ -n "$OWNER" ]; then
    install -m 644 -o "${OWNER%%:*}" -g "${OWNER##*:}" "$f" "$LIVE/$f"
  else
    install -m 644 "$f" "$LIVE/$f"
  fi
done
for f in $DELETED; do rm -f "$LIVE/$f"; done
say "装好了"

write_status() {
  printf '{"ok":%s,"commit":"%s","from":"%s","at":"%s","stamp":"%s"}\n' \
    "$1" "$(git rev-parse HEAD)" "${FROM:-none}" "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$STAMP" \
    > "$STATE/status.json"
}

rollback() {
  say "回滚到 $BAK/tree.tgz"
  for d in $DIRS; do rm -rf "${LIVE:?}/$d"; done
  [ -f "$BAK/tree.tgz" ] && tar xzf "$BAK/tree.tgz" -C "$LIVE"
  if [ "$RESTART" = 1 ]; then systemctl restart "$SERVICE" || true; fi
  write_status false
  exit 1
}

# ── 重启 + 健康检查（失败就回滚）────────────────────────────────────
if [ "$RESTART" = 1 ]; then
  hr
  say "重启 $SERVICE"
  systemctl restart "$SERVICE" || { say "重启命令失败"; rollback; }
  code=000
  for _ in $(seq 1 15); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -m 3 "$HEALTH_URL" 2>/dev/null || echo 000)
    [ "$code" = 200 ] && break
    sleep 1
  done
  state=$(systemctl is-active "$SERVICE" 2>/dev/null || true)
  if [ "$code" != 200 ] || [ "$state" != active ]; then
    say "健康检查失败：HTTP $code / 服务 $state"
    rollback
  fi
  say "健康检查 OK（HTTP 200）"
fi

write_status true
echo "$(git rev-parse HEAD)" > "$STATE/last-commit"
echo "$(date '+%Y-%m-%dT%H:%M:%S%z') ok commit=$(git rev-parse --short HEAD) from=${FROM:-none} changed=$NCH deleted=$NDEL" >> "$STATE/publish.log"
hr
say "发布完成：$(git rev-parse --short HEAD)，$NCH 个文件"
[ -n "${BAK:-}" ] && say "回滚：tar xzf $BAK/tree.tgz -C $LIVE && systemctl restart $SERVICE"
