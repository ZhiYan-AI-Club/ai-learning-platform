// tools/ws-compress-stats.mjs —— 看"工作台实时通道压缩中转"到底省了多少。
//
// 为什么要它：2026-09-26 加了压缩中转（server/ws-compress.mjs，见 doc/工程经验-全文-20261002.md §49）之后，
// "到底生效没有、省了几倍"只有两个地方能看出来，而且都不需要浏览器：
//   ① 平台日志里每次通道结束都会打一行 `[ws-compress] 端口3101 通道结束：上游 X → 发给浏览器 Y（省了 Nx）`
//   ② nginx access.log 里 `GET /api/remote.mux` 那一行的字节数（= 真正跨境搬过去的量）
// 这个脚本把两处一起打出来，发版后自查用：
//   node tools/ws-compress-stats.mjs            # 平台日志最近 10 条 + nginx 最近 6 条
//   node tools/ws-compress-stats.mjs 30         # 要看最近 30 条
import { execFileSync } from "node:child_process";

const HOST = process.env.PLATFORM_HOST || "root@43.128.43.12";
const KEY = process.env.PLATFORM_SSH_KEY || process.env.HOME + "/.ssh/id_ed25519";
const n = Number(process.argv[2] ?? 10) || 10;

const remote = `
echo "── 压缩中转日志（${n} 条）"
grep -h "\\[ws-compress\\]" /var/log/ai-platform.log 2>/dev/null | tail -${n} || true
echo
echo "── nginx 里这条通道实际搬过去的字节（最近 6 次）"
grep -h "remote.mux" /var/log/nginx/access.log 2>/dev/null | awk '{print $4, $6, $7, $9, $10}' | tail -6 || true
`;

let out = "";
try {
  out = execFileSync("ssh", ["-i", KEY, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", HOST, "bash -s"], {
    input: remote, encoding: "utf8", timeout: 60000,
  });
} catch (e) {
  console.error("ssh 失败:", String((e && e.message) || e));
  process.exit(2);
}
process.stdout.write(out);
if (!/端口\d+ 通道结束/.test(out)) {
  console.log("（还没有「通道结束」的记录 —— 开一次工作台、再刷新一次，让那条连接关掉，这里就会出现省了几倍）");
}
