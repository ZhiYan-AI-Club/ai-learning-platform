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
#   sudo DOMAIN=againqai.888.moe DSH_DOMAIN=dsh.againqai.888.moe \
#        MODEL_API_KEY=sk-xxx ./deploy/install.sh
#
#   ./deploy/install.sh --dry-run     # 只体检、不动手（macOS 上也能跑）
#
# ⚠️ 未在真实 Linux 服务器上验证过（本机是 macOS）。第一次上服务器请逐步执行、看每步输出。
# ─────────────────────────────────────────────────────────────
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREFIX="${PREFIX:-/opt/ai-platform}"
DSH_HOME_DIR="$PREFIX/dsh-home"
DOMAIN="${DOMAIN:-}"
DSH_DOMAIN="${DSH_DOMAIN:-}"
MODEL_API_KEY="${MODEL_API_KEY:-}"
MODEL_PROVIDER="${MODEL_PROVIDER:-deepseek-official}"
MODEL_NAME="${MODEL_NAME:-deepseek-flash}"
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

# ── 2. 目录骨架 ────────────────────────────────────────────────
say "2/8 目录骨架"
run "mkdir -p '$PREFIX/web' '$DSH_HOME_DIR/profiles' '$PREFIX/workspace'"
ok "$PREFIX/{web,dsh-home,workspace}"

# ── 3. 静态站 ──────────────────────────────────────────────────
say "3/8 部署静态站"
run "cp -R '$REPO_ROOT/web/.' '$PREFIX/web/'"
ok "web/ → $PREFIX/web"

# ── 4. 生成 dsh 配置（关键：生成，不是拷贝）─────────────────────
say "4/8 生成 dsh 的模型配置"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 写 $DSH_HOME_DIR/settings.yaml：agent-default-model=$MODEL_PROVIDER/$MODEL_NAME"
  echo "  [dry-run] 写 $DSH_HOME_DIR/.credentials.yaml（chmod 600，含 MODEL_API_KEY）"
else
  cat > "$DSH_HOME_DIR/settings.yaml" <<YAML
# 由 deploy/install.sh 生成。换模型改这里，或重跑脚本并传 MODEL_PROVIDER / MODEL_NAME。
agent-default-model:
  provider: $MODEL_PROVIDER
  model: $MODEL_NAME
llm-pi-ai:
  providers:
    platform:
      apiKeyEnv: DEEPSEEK_API_KEY
YAML
  cat > "$DSH_HOME_DIR/.credentials.yaml" <<YAML
version: 1
refs:
  DEEPSEEK_API_KEY: $MODEL_API_KEY
YAML
  chmod 700 "$DSH_HOME_DIR"; chmod 600 "$DSH_HOME_DIR/.credentials.yaml"
fi
ok "settings.yaml + .credentials.yaml（密钥只在这台机器上，别提交、别外传）"

# ── 5. 入口密码 ────────────────────────────────────────────────
say "5/8 生成入口密码"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 生成随机密码 → /etc/nginx/.htpasswd-aiplatform（用户名 ai）"
else
  PASS="$(openssl rand -hex 4)"
  printf 'ai:%s\n' "$(openssl passwd -apr1 "$PASS")" > /etc/nginx/.htpasswd-aiplatform
  chmod 640 /etc/nginx/.htpasswd-aiplatform
  warn "入口密码（请立刻记下，只显示这一次）：$PASS"
fi

# ── 6. 敏感环境文件 ────────────────────────────────────────────
say "6/8 写 /etc/ai-platform.env"
run "printf 'DEEPSEEK_API_KEY=%s\n' '$MODEL_API_KEY' > /etc/ai-platform.env && chmod 600 /etc/ai-platform.env"
ok "systemd 从这里读密钥，不写进 unit 文件"

# ── 7. systemd + nginx ─────────────────────────────────────────
say "7/8 安装服务与站点"
run "sed 's#/opt/ai-platform#$PREFIX#g' '$REPO_ROOT/deploy/dsh-web.service' > /etc/systemd/system/dsh-web.service"
run "systemctl daemon-reload && systemctl enable --now dsh-web"
if [ -n "$DOMAIN" ] && [ "$DRY_RUN" = 0 ]; then
  sed -e "s/{{DOMAIN}}/$DOMAIN/g" -e "s#/opt/ai-platform#$PREFIX#g" \
      "$REPO_ROOT/deploy/nginx.prod.conf.template" > /etc/nginx/conf.d/ai-platform.conf
  nginx -t && systemctl reload nginx && ok "nginx 配置已装载"
else
  echo "  [dry-run] 渲染 nginx 模板 → /etc/nginx/conf.d/ai-platform.conf（需先有 DOMAIN 与证书）"
fi

# ── 8. 自检 ────────────────────────────────────────────────────
say "8/8 自检"
if [ "$DRY_RUN" = 0 ]; then
  sleep 2
  curl -s -o /dev/null -w "  后端 http://127.0.0.1:9000 → %{http_code}\n" http://127.0.0.1:9000/ || true
  curl -s -o /dev/null -w "  dsh   http://127.0.0.1:3080 → %{http_code}（401 = 正常，它自己要求登录）\n" http://127.0.0.1:3080/ || true
  systemctl is-active dsh-web && ok "dsh-web 在运行"
else
  echo "  [dry-run] 会检查 9000 / 3080 端口与 dsh-web 服务状态"
fi

say "完成。手动收尾：① 把 DNS 的 A 记录指到本机 ② certbot 申请证书 ③ 跑一遍浏览器验证"
