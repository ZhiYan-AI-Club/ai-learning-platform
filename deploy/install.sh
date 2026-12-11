#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 学校服务器一键部署（bootstrap / "启动包"）
#
# 设计要点：**配置不靠拷贝，靠生成。**
#   dsh 是"零配置"的没错，但它装完必须知道"用哪个模型、密钥在哪"——
#   这一小份配置（约 10 行）由本脚本现写，不需要从任何人的电脑上拷文件。
#   所以：仓库里放脚本，服务器上跑一遍，配置就长出来了。
#
# 用法：
#   sudo DOMAIN=platform.example.com DSH_DOMAIN=dsh.platform.example.com \
#        MODEL_API_KEY=sk-xxx ./deploy/install.sh
#
#   ./deploy/install.sh --dry-run     # 只体检、不动手（macOS 上也能跑）
#
# ⚠️ 未在真实 Linux 服务器上验证过（本机是 macOS）。第一次上服务器请逐步执行、看每步输出。
# ─────────────────────────────────────────────────────────────
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREFIX="${PREFIX:-/opt/ai-platform}"
# 平台以这个用户跑；它起 dsh 实例时会从 "${SERVICE_HOME}/.dsh" 拷模型配置
SERVICE_USER="${SERVICE_USER:-aiplatform}"
SERVICE_HOME="${SERVICE_HOME:-/home/${SERVICE_USER}}"
DSH_HOME_DIR="${SERVICE_HOME}/.dsh"
INSTANCES_DIR="${INSTANCES_DIR:-${PREFIX}/data/instances}"
# 平台必须有账号才能登录 —— 部署时顺手建一个管理员
ADMIN_USER="${ADMIN_USER:-}"
ADMIN_PASS="${ADMIN_PASS:-}"
# 可选：直接拿自己电脑上那份 settings.yaml（想用 Kimi / zai 等就传它）
SETTINGS_SRC="${SETTINGS_SRC:-}"
DOMAIN="${DOMAIN:-}"
DSH_DOMAIN="${DSH_DOMAIN:-}"
MODEL_API_KEY="${MODEL_API_KEY:-}"
MODEL_PROVIDER="${MODEL_PROVIDER:-deepseek-official}"
MODEL_NAME="${MODEL_NAME:-deepseek-flash}"
# 公网 IP 与「子域名 + 单端口」对外方式：默认用 sslip.io 免费通配解析，
# 于是每人的工作台走 <账号>.<公网IP>.sslip.io（80 端口），手机不再依赖 3100-3199。
PUBLIC_IP="${PUBLIC_IP:-$(curl -s -m 5 https://api.ipify.org 2>/dev/null || true)}"
SUBDOMAIN_SUFFIX="${SUBDOMAIN_SUFFIX:-${PUBLIC_IP:+$PUBLIC_IP.sslip.io}}"
MAX_INSTANCES="${MAX_INSTANCES:-4}"
IDLE_MINUTES="${IDLE_MINUTES:-20}"
NGINX_BIN="$(command -v nginx || echo /usr/sbin/nginx)"
# 学校大概率没有梯子，所以默认走国内镜像（实测 registry.npmmirror.com 可直连）
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

say()  { printf '\033[36m[install]\033[0m %s\n' "$*"; }
ok()   { printf '\033[32m  ✅\033[0m %s\n' "$*"; }
warn() { printf '\033[33m  ⚠️\033[0m %s\n' "$*"; }
die()  { printf '\033[31m  ❌ %s\033[0m\n' "$*" >&2; exit 1; }
run()  { if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] $*"; else eval "$@"; fi; }

say "目标目录：$PREFIX   干跑模式：$DRY_RUN"

# ── 1. 环境体检 ────────────────────────────────────────────────
say "1/8 环境检查"
missing=()
for c in node pnpm nginx curl; do command -v "$c" >/dev/null 2>&1 || missing+=("$c"); done
[ "${#missing[@]}" -gt 0 ] && warn "缺少：${missing[*]}（服务器上需先装；dry-run 是 macOS 所以 nginx 路径等会不同）" || ok "node / pnpm / nginx / curl 都在"
command -v systemctl >/dev/null 2>&1 && ok "systemd 可用" || warn "没有 systemctl（macOS 上正常；服务器上必须有）"
[ -n "$DOMAIN" ] || warn "未设置 DOMAIN（正式部署必填）"
[ -n "$MODEL_API_KEY" ] || warn "未设置 MODEL_API_KEY（正式部署必填；这是'零配置 dsh'唯一必需的外部输入）"
if curl -s -o /dev/null -m 8 "$NPM_REGISTRY"; then
  ok "npm 镜像可达：$NPM_REGISTRY"
else
  warn "npm 镜像不可达 —— 这台机器可能内网隔离，请改用离线包（deploy/make-offline-bundle.sh 的产物）"
fi

say "1b 确保 dsh 可用"
if command -v dsh >/dev/null 2>&1; then
  ok "dsh 已安装：$(dsh --version 2>/dev/null | head -1)"
else
  warn "未装 dsh，用镜像安装：$NPM_REGISTRY"
  run "npm i -g @deepseek-ai/dsh --registry='$NPM_REGISTRY'"
fi

# ── 2. 目录骨架 + 运行用户 ─────────────────────────────────────
say "2/8 目录骨架与运行用户"
# 平台以独立用户跑，不拿 root。它要能：读代码、写实例数据、写自己的 ~/.dsh
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 建用户: $SERVICE_USER 家目录: $SERVICE_HOME"
else
  id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd -r -m -d "$SERVICE_HOME" -s /bin/bash "$SERVICE_USER"
fi
run "mkdir -p '$PREFIX/web' '$PREFIX/server' '$PREFIX/tools' '$PREFIX/packages' '$PREFIX/data' '$INSTANCES_DIR' '$PREFIX/workspace' '$PREFIX/nginx/instances.d' '$DSH_HOME_DIR'"
ok "$PREFIX/{web,server,tools,packages,data,workspace,nginx/instances.d} + $DSH_HOME_DIR"

# ── 3. 放代码 ──────────────────────────────────────────────────
say "3/8 放代码（静态站 + 平台后端 + 分析器 + 皮肤）"
run "cp -R '$REPO_ROOT/web/.' '$PREFIX/web/'"
# 平台后端 import 了 ../tools/*（会话解析、复盘、画像），
# instances.mjs 还会引用 packages/platform-skin 作为 --patch —— 缺一不可
run "mkdir -p '$PREFIX/server' '$PREFIX/tools' '$PREFIX/packages'"
run "cp -R '$REPO_ROOT/server/.' '$PREFIX/server/'"
run "cp -R '$REPO_ROOT/tools/.' '$PREFIX/tools/'"
run "cp -R '$REPO_ROOT/packages/.' '$PREFIX/packages/'"
ok "web/ server/ tools/ packages/ → $PREFIX"
# 属主给运行用户，否则它读不了代码、写不了 data/
run "chown -R $SERVICE_USER:$SERVICE_USER $PREFIX"
# nginx 以 www-data 跑：静态文件必须对其他用户可读。
# 从 macOS 拷过来的文件常是 600，不修就是主页 403（真踩过）。
run "chmod -R a+rX '$PREFIX/web'"
# 路由表目录归运行用户：平台起/停实例时要在这里写 nginx 配置片段
run "chown -R $SERVICE_USER:$SERVICE_USER '$PREFIX/nginx'"

# ── 4. 生成 dsh 配置（关键：生成，不是拷贝）─────────────────────
say "4/8 生成 dsh 的模型配置"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 写 $DSH_HOME_DIR/settings.yaml：agent-default-model=$MODEL_PROVIDER/$MODEL_NAME"
  echo "  [dry-run] 写 $DSH_HOME_DIR/.credentials.yaml（chmod 600，含 MODEL_API_KEY）"
else
  if [ -n "$SETTINGS_SRC" ]; then
# 想完全复刻自己电脑上那套（比如用 Kimi / zai），把本机 settings.yaml 传上来，指给它
    cp "$SETTINGS_SRC" "$DSH_HOME_DIR/settings.yaml"
    ok "settings.yaml 直接来自 $SETTINGS_SRC"
  else
    cat > "$DSH_HOME_DIR/settings.yaml" <<YAML
# 由 deploy/install.sh 生成。换模型改这里，或重跑脚本并传 MODEL_PROVIDER / MODEL_NAME。
agent-default-model:
  provider: $MODEL_PROVIDER
  model: $MODEL_NAME
  reasoningEffort: off
# 这一行必须有：它启用 dsh 内置的 DeepSeek provider。
# 少了它，agent-default-model 指向的 provider 不会被挂载 —— 实例能起来但没模型可用（真踩过）。
llm-deepseek: {}
YAML
  fi
  cat > "$DSH_HOME_DIR/.credentials.yaml" <<YAML
version: 1
refs:
  DEEPSEEK_API_KEY: $MODEL_API_KEY
YAML
  # 属主必须是服务用户：脚本是 root 跑的，不 chown 的话 aiplatform 读不到自己的配置（真踩过）
  chown -R "$SERVICE_USER:$SERVICE_USER" "$DSH_HOME_DIR"
  chmod 700 "$DSH_HOME_DIR"; chmod 600 "$DSH_HOME_DIR/.credentials.yaml"
fi
ok "settings.yaml + .credentials.yaml（密钥只在这台机器上，别提交、别外传）"

# ── 5. 登录这一层 ──────────────────────────────────────────────
say "5/8 登录由平台自己管"
# 平台自带账号体系（scrypt 存密码 + HMAC 签会话），页面上就是登录框。
# 所以 nginx 上**不要**再叠 basic auth —— 叠了会把 /api/login 一起挡住，
# 前端连登录都发不出去（浏览器会弹两次框，第二次必然失败）。
#
# 想再加一层「整个站要口令才能进」，就先在平台里建个账号、把注册入口关掉，
# 而不是在 nginx 上加 basic auth。
ok "登录由平台负责（无需 nginx basic auth）"

# ── 6. 敏感环境文件 ────────────────────────────────────────────
say "6/8 写 /etc/ai-platform.env"
run "printf 'DEEPSEEK_API_KEY=%s\n' '$MODEL_API_KEY' > /etc/ai-platform.env && chmod 600 /etc/ai-platform.env"
ok "systemd 从这里读密钥，不写进 unit 文件"

# ── 7. 平台服务 + 管理员账号 ───────────────────────────────────
say "7/8 安装平台服务并建管理员"
run "sed -e 's#/opt/ai-platform#$PREFIX#g' -e 's#/home/aiplatform#$SERVICE_HOME#g' -e 's#User=aiplatform#User=$SERVICE_USER#' -e 's#__SUFFIX__#$SUBDOMAIN_SUFFIX#g' -e 's#__PUBLIC_IP__#$PUBLIC_IP#g' -e 's#__NGINX_BIN__#$NGINX_BIN#g' '$REPO_ROOT/deploy/ai-platform.service' > /etc/systemd/system/ai-platform.service"
# 平台需要用 sudo 让 nginx 重载路由表（只放这一条命令，别给通配）
if [ "$DRY_RUN" = 0 ]; then
  echo "$SERVICE_USER ALL=(root) NOPASSWD: $NGINX_BIN -s reload" > /etc/sudoers.d/ai-platform
  chmod 440 /etc/sudoers.d/ai-platform
  visudo -c >/dev/null 2>&1 && ok "sudoers 已配置（仅允许 nginx -s reload）" || warn "sudoers 校验有告警，请手动检查 /etc/sudoers.d/ai-platform"
fi
run "systemctl daemon-reload && systemctl enable --now ai-platform"
if [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASS" ] && [ "$DRY_RUN" = 0 ]; then
  run "sudo -u $SERVICE_USER node '$PREFIX/server/init-user.mjs' '$ADMIN_USER' '$ADMIN_PASS' --role admin"
  ok "管理员 $ADMIN_USER 已建"
else
  warn "没建账号。手动建：sudo -u $SERVICE_USER node $PREFIX/server/init-user.mjs <用户名> <密码> --role admin"
fi
if [ "$DRY_RUN" = 0 ]; then
  if [ -n "$DOMAIN" ]; then
    sed -e "s/{{DOMAIN}}/$DOMAIN/g" -e "s#/opt/ai-platform#$PREFIX#g" \
        "$REPO_ROOT/deploy/nginx.prod.conf.template" > /etc/nginx/conf.d/ai-platform.conf
  else
    # 没有域名时用 IP + HTTP 版；平台会按 sslip.io 子域名对外提供工作台
    if [ -n "$PUBLIC_IP" ] && [ -n "$SUBDOMAIN_SUFFIX" ]; then
      # 裸 IP 访问 → 302 抬到子域站点（登录态 cookie 只在 .<suffix> 下有效，裸 IP 会被浏览器丢掉）
      sed -e "s#/opt/ai-platform#$PREFIX#g" \
          -e "s#__PUBLIC_IP__#$PUBLIC_IP#g" \
          -e "s#__SUFFIX__#$SUBDOMAIN_SUFFIX#g" \
          "$REPO_ROOT/deploy/nginx.http.conf" > /etc/nginx/conf.d/ai-platform.conf
    else
      warn "没拿到公网 IP 或子域后缀 → 不生成「裸 IP 跳转」那一节"
      sed -e "s#/opt/ai-platform#$PREFIX#g" -e '/# BEGIN-IP-REDIRECT/,/# END-IP-REDIRECT/d' \
          "$REPO_ROOT/deploy/nginx.http.conf" > /etc/nginx/conf.d/ai-platform.conf
    fi
  fi
  nginx -t && systemctl reload nginx && ok "nginx 配置已装载"
else
  echo "  [dry-run] 渲染 nginx 配置 → /etc/nginx/conf.d/ai-platform.conf"
fi

# ── 8. 自检 ────────────────────────────────────────────────────
say "8/8 自检"
if [ "$DRY_RUN" = 0 ]; then
  sleep 2
  curl -s -o /dev/null -w "  后端 http://127.0.0.1:9000 → %{http_code}\n" http://127.0.0.1:9000/ || true
  curl -s -o /dev/null -w "  平台 /api/me → %{http_code}（200 = 正常，未登录时返回 user:null）\n" http://127.0.0.1:9000/api/me || true
  systemctl is-active ai-platform && ok "ai-platform 在运行"
  echo "  日志： journalctl -u ai-platform -n 50  或  tail -f /var/log/ai-platform.log"
else
  echo "  [dry-run] 会检查 9000 的 /api/me 与 ai-platform 服务状态"
fi

if [ -n "$SUBDOMAIN_SUFFIX" ]; then
  ok "工作台对外地址：http://<账号>.$SUBDOMAIN_SUFFIX/（80 端口；平台主页也用 http://$SUBDOMAIN_SUFFIX/ 打开，同一个站点，登录态才通）"
  warn "平台主页请优先用 http://$SUBDOMAIN_SUFFIX/ 访问；用裸 IP 访问时会退回旧的 IP:端口 方式（需放行 3100-3199）"
fi
say "完成。手动收尾：① 把 DNS 的 A 记录指到本机（用了域名时）② certbot 申请证书 ③ 跑一遍浏览器验证"
