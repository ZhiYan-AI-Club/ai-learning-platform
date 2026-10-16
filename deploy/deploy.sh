#!/bin/bash
# 平台上线脚本 —— 默认"有人在用就先不上"，把更新推迟到空档（2026-09-25 起）
#
# 为什么需要它：平台每次重启都会重建实例表；虽然现在会**认领**还活着的工作台（不会踢人），
# 但改了实例启动参数、或者要所有人重开时，还是得挑没人的时候上。
# 所以默认行为是：**看 running.json，有人就跑，不硬上**。
#
# 用法：
#   bash deploy/deploy.sh                 # 有人在用 → 直接拒绝（不阻塞），告诉你用哪个参数
#   bash deploy/deploy.sh --when-idle     # 等到没人用再上（最多等 --max-wait 分钟，默认 120）
#   bash deploy/deploy.sh --at 07:00      # 等到 07:00，然后再等空档
#   bash deploy/deploy.sh --max-wait 30    # 配合上面两个，改等待上限（分钟）
#   bash deploy/deploy.sh --now           # 现在立刻上（会认领活着的实例；要强杀加 PLATFORM_RESTART_REAPS）
#   bash deploy/deploy.sh --static        # 只更新前端静态文件：nginx 直出，刷新即生效，不重启不打扰
#   bash deploy/deploy.sh --dry-run       # 只报告：现在有没有人在用、会上哪些文件、不会动任何东西
set -euo pipefail
cd "$(dirname "$0")/.."

KEY=~/.ssh/id_ed25519
HOST=root@43.128.43.12
SSH="ssh -i $KEY -o BatchMode=yes $HOST"
LIVE=/opt/ai-platform
SRC=/opt/ai-platform-src
RUNNING=$LIVE/data/instances/running.json

MODE=guard          # guard | idle | now | static
MAXWAIT=120
AT=""
DRYRUN=0
SKIP_PRE=0

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --when-idle) MODE=idle ;;
    --now)       MODE=now ;;
    --static)    MODE=static ;;
    --at)        AT="${2:-}"; shift ;;
    --max-wait)  MAXWAIT="${2:-}"; shift ;;
    --dry-run)   DRYRUN=1 ;;
    --no-preflight) SKIP_PRE=1 ;;
    -h|--help)   usage; exit 0 ;;
    *) echo "不认识的参数：$1"; echo; usage; exit 2 ;;
  esac
  shift
done

# ── 要上哪些文件：仓库里跟踪的源码（不碰 node_modules / 数据目录）──
# ⚠️ 必须加 -c core.quotepath=false（2026-10-05 踩的坑）：
#   git 默认把**非 ASCII 文件名**做 C 风格转义输出（中文名会变成 \345\271\263…），
#   于是后面 `tar czf - $FILES` 找不到文件 —— 报 "Cannot stat: No such file or directory"，
#   而**代码文件已经装了一半**（半成品上线，最难查）。这个仓库的路径全是中文，必踩。
#   关掉转义后 git 输出真实文件名，tar / 远端循环才能对上。
GIT="git -c core.quotepath=false"
STATIC_FILES=$($GIT ls-files -- web | grep -v node_modules || true)
CODE_FILES=$($GIT ls-files -- server tools packages deploy | grep -v node_modules || true)
if [ "$MODE" = static ]; then FILES="$STATIC_FILES"; else FILES="$STATIC_FILES
$CODE_FILES"; fi
FILES=$(echo "$FILES" | sed '/^$/d' | tr '\n' ' ' | sed 's/ *$//')   # 空格分隔：要塞进 ssh 里的 for 循环
# 删除同步的范围：只在本轮真正上传的根目录里做（--static 就不能删 server/ 下的东西）
if [ "$MODE" = static ]; then ROOTS="web"; else ROOTS="web server tools packages deploy"; fi
COUNT=$(echo "$FILES" | wc -w | tr -d ' ')

# ── 自检 0：新文件必须先 git add ──
# 为什么加这条：这个脚本用 `git ls-files` 挑要传的文件，**没进 git 的新文件根本不会上线**。
# 2026-09-25 真踩过：server/projects.mjs 是新文件没 add，平台重启后 import 不到，
# 直接 crash-loop，主页 502（日志里只有一句 ERR_MODULE_NOT_FOUND）。
UNTRACKED=$(git ls-files --others --exclude-standard -- server tools packages web 2>/dev/null || true)
if [ -n "$UNTRACKED" ]; then
  echo "──────────────────────────────────────────────"
  echo "⛔ 有没进 git 的新文件，它们不会被上线（这个脚本按 git ls-files 挑文件）："
  echo "$UNTRACKED" | sed 's/^/    /'
  echo "  先 git add 它们，再跑部署（--dry-run 也一样拦，免得白跑一次）。"
  exit 4
fi

# ── 有没有人在用 ──
runners() {
  $SSH "python3 -c \"
import json
try:
    d = json.load(open('$RUNNING'))
except Exception:
    d = []
print(' '.join(u.get('username','?') for u in d))
\"" 2>/dev/null | tr -d '\r'
}

say()  { echo "  $*"; }
hr()   { echo "──────────────────────────────────────────────"; }

hr
echo "上线计划"
say "模式：$MODE$([ -n "$AT" ] && echo "（等到 ${AT}）")"
say "文件：$COUNT 个$([ "$MODE" = static ] && echo "（只有前端静态文件）")"
NOW_RUNNERS=$(runners || true)
say "现在在跑：${NOW_RUNNERS:-（没有人）}"
if [ "$DRYRUN" = 1 ]; then
  say "dry-run，到此为止，什么都没动"
  exit 0
fi
hr

# ── 等到指定时刻 ──
if [ -n "$AT" ]; then
  target=$(date -j -f "%H:%M" "$AT" "+%s" 2>/dev/null || date -d "$AT" "+%s")
  now=$(date "+%s")
  [ "$target" -le "$now" ] && target=$((target + 86400))   # 今天已过 → 放到明天
  say "等到 $(date -r "$target" "+%m-%d %H:%M") 再上（现在 $(date "+%m-%d %H:%M")，还有 $(( (target - now) / 60 )) 分钟）"
  while [ "$(date +%s)" -lt "$target" ]; do sleep 30; done
fi

# ── 空档闸门 ──
wait_idle() {
  local deadline=$(( $(date +%s) + MAXWAIT * 60 ))
  while true; do
    local who; who=$(runners || true)
    if [ -z "$who" ]; then say "现在没人用，开始上"; return 0; fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      say "等了 $MAXWAIT 分钟还有人在用（${who}）—— 这次不上，什么都没改。"
      say "要么等下一轮，要么明确用 --now（会认领活着的实例，但改实例参数的话它们要等自己重开才生效）"
      return 1
    fi
    say "有人在用：$who —— 等 30 秒再看（最多等到 $(date -r "$deadline" "+%H:%M")）"
    sleep 30
  done
}

case "$MODE" in
  guard)
    if [ -n "$NOW_RUNNERS" ]; then
      say "有人正在用（${NOW_RUNNERS}），按默认策略**不上**。三个选择："
      say "  --when-idle   等没人了自动上（推荐）"
      say "  --static      只更前端页面（立刻就生效，不重启、不打扰任何人）"
      say "  --now         现在上（会认领活着的实例，不会把人踢下线）"
      exit 3
    fi
    say "现在没人用，开始上"
    ;;
  idle) wait_idle ;;
  now|static) say "模式 ${MODE}：不等待" ;;
esac

# ── 自检 ──
if [ "$SKIP_PRE" = 0 ]; then
  hr
  if [ "$MODE" = static ]; then
    node .runtime/check-html-js.mjs $STATIC_FILES | sed 's/^/  /'
  else
    bash .runtime/preflight.sh || { echo "自检没过，停止上线（要跳过加 --no-preflight）"; exit 1; }
  fi
fi

# ── 备份 → 传 → 装 ──
hr
STAMP=$(date +%Y%m%d-%H%M%S)
say "备份现有文件 → /root/bak-$STAMP"
$SSH "mkdir -p /root/bak-$STAMP/opt /root/bak-$STAMP/src
for f in $FILES; do
  if [ -e $LIVE/\$f ]; then mkdir -p /root/bak-$STAMP/opt/\$(dirname \$f); cp -a $LIVE/\$f /root/bak-$STAMP/opt/\$f; fi
  if [ -e $SRC/\$f ]; then mkdir -p /root/bak-$STAMP/src/\$(dirname \$f); cp -a $SRC/\$f /root/bak-$STAMP/src/\$f; fi
done
find /root/bak-$STAMP -type f | wc -l | xargs echo '  备份了（保留目录结构）'"

say "传输 + 安装"
$SSH "rm -rf /tmp/deploy-$STAMP; mkdir -p /tmp/deploy-$STAMP"
tar czf - $FILES | $SSH "tar xzf - -C /tmp/deploy-$STAMP"
$SSH "set -e
for f in $FILES; do
  mkdir -p \$(dirname $LIVE/\$f)
  if [ -e $LIVE/\$f ]; then o=\$(stat -c '%u:%g' $LIVE/\$f); else o=aiplatform:aiplatform; fi
  install -o \${o%%:*} -g \${o##*:} -m 644 /tmp/deploy-$STAMP/\$f $LIVE/\$f
done
for f in $FILES; do
  if [ -e $SRC/\$f ]; then
    o=\$(stat -c '%u:%g' $SRC/\$f)
    install -o \${o%%:*} -g \${o##*:} -m 644 /tmp/deploy-$STAMP/\$f $SRC/\$f
  fi
done
echo '  装好了'"

# ── 删除同步：只删"上一次上线清单里有、这次清单里没有"的文件 ──
# 逻辑写在 deploy/apply-deletions.sh（在服务器上执行），清单从 stdin 喂过去 ——
# 内联在 ssh "…" 里的写法要穿越三层引号，已经连续写错三次，不再内联。
printf '%s\n' $FILES | $SSH "cat > /tmp/deploy-$STAMP.manifest"
$SSH "bash -s -- $LIVE $STAMP /tmp/deploy-$STAMP.manifest $ROOTS" < deploy/apply-deletions.sh

if [ "$MODE" = static ]; then
  hr
  say "静态文件已上线 —— nginx 直出，同学刷新就是新版，没有重启、没人被打断"
  say "回滚：cp -a /root/bak-$STAMP/opt/. $LIVE/"
  exit 0
fi

# ── 重启 + 验证 ──
hr
say "重启平台（活着的实例会被认领，不会踢人）"
$SSH "systemctl restart ai-platform; sleep 3; echo -n '  服务：'; systemctl is-active ai-platform
echo '  启动日志：'; grep -E '认领了|已回收' /var/log/ai-platform.log | tail -3 | sed 's/^/    /'
echo -n '  主页 → '; curl -s -o /dev/null -w '%{http_code}\n' -m 8 http://127.0.0.1/api/status"
hr
say "回滚：cp -a /root/bak-$STAMP/opt/. $LIVE/ （再加 $SRC/），然后 systemctl restart ai-platform"
