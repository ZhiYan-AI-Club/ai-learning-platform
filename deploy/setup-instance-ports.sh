#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 让浏览器能直接打开 dsh 实例（3100-3199 这段端口）。
#
# 背景（这是部署到服务器上最容易卡住的一步）：
#   dsh 只监听 127.0.0.1，官方不允许 --host 0.0.0.0。
#   本机开发时没事 —— 浏览器和 dsh 在同一台机器，127.0.0.1 就是它。
#   放到服务器上就不行了：你浏览器里的 127.0.0.1 指**你自己的电脑**。
#
# 做法：把外面打到 3100-3199 的连接 DNAT 到本机同端口。
#   等价于「让这段端口对外可见」，但不碰 dsh 本身。
#
# 用法：  sudo deploy/setup-instance-ports.sh
# 撤销：  sudo deploy/setup-instance-ports.sh --remove
#
# ⚠️ 还要在**云控制台的安全组**里放开同一段端口，否则包根本到不了这台机器。
# ─────────────────────────────────────────────────────────────
set -euo pipefail
FROM="${FROM:-3100}"
TO="${TO:-3199}"
RULE_DESC="let dsh instances be reachable"

[ "$(id -u)" = "0" ] || { echo "需要 root：sudo $0 $*"; exit 1; }

if [ "${1:-}" = "--remove" ]; then
  iptables -t nat -D PREROUTING -p tcp --dport "$FROM:$TO" -j DNAT --to-destination 127.0.0.1 2>/dev/null || true
  echo "已撤销 $FROM-$TO 的转发"
  exit 0
fi

# DNAT 到 127.0.0.1 必须打开 route_localnet（否则内核认为这是伪造源、直接丢）
sysctl -w net.ipv4.conf.all.route_localnet=1 >/dev/null
grep -q route_localnet /etc/sysctl.conf 2>/dev/null || echo "net.ipv4.conf.all.route_localnet=1" >> /etc/sysctl.conf

# 幂等：已有同规则就不重复加
if iptables -t nat -C PREROUTING -p tcp --dport "$FROM:$TO" -j DNAT --to-destination 127.0.0.1 2>/dev/null; then
  echo "规则已存在"
else
  iptables -t nat -A PREROUTING -p tcp --dport "$FROM:$TO" -j DNAT --to-destination 127.0.0.1 \
    -m comment --comment "$RULE_DESC"
  echo "已加上转发规则 $FROM-$TO → 127.0.0.1"
fi

# 重启别丢
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null && echo "规则已持久化（netfilter-persistent）"
else
  mkdir -p /etc/iptables && iptables-save > /etc/iptables/rules.v4
  echo "规则已存到 /etc/iptables/rules.v4"
  echo "  想开机自动恢复：sudo apt install iptables-persistent"
fi

echo ""
echo "✅ 完成。两步自检："
echo "   1) 服务器上： ss -lntp | grep -E '3100|3199'   （实例起来后能看到）"
echo "   2) 云安全组： 放行 TCP $FROM-${TO}（源 0.0.0.0/0）"
echo "   然后打开工作台，iframe 会指向 http://<公网IP>:<端口>/"
