// tools/slow-requests.mjs —— "很慢，先定位"用：把 nginx 访问日志里**真正慢的请求**挑出来。
//
// 前提：nginx 里加了耗时字段（2026-09-26 加，见 deploy/nginx.http.conf 的 log_format platform_rt）：
//   rt=$request_time      这条请求从收完请求到发完响应的总耗时（含等客户端收数据）
//   urt=$upstream_response_time  后端（平台/dsh）花了多久
// 判读：
//   rt 大 + urt 小  → 慢在网络/客户端（典型：跨境传大文件、上传 3MB 附件）
//   rt 大 + urt 大  → 慢在后端（平台/dsh 本身，或者 dsh 在等模型返回）
//   两个都小        → 服务端没问题，用户感知的"慢"在前端渲染或模型端
//
// 用法：node tools/slow-requests.mjs [条数=15] [只看这个 IP/子串]
import { execFileSync } from "node:child_process";

const HOST = process.env.PLATFORM_HOST || "root@43.128.43.12";
const KEY = process.env.PLATFORM_SSH_KEY || process.env.HOME + "/.ssh/id_ed25519";
const limit = Number(process.argv[2] ?? 15) || 15;
const filter = process.argv[3] ?? "";

const remote = `
grep "rt=" /var/log/nginx/access.log | ${filter ? `grep -- "${filter}" |` : ""} tail -4000
`;

let out = "";
try {
  out = execFileSync("ssh", ["-i", KEY, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", HOST, "bash -s"], {
    input: remote, encoding: "utf8", timeout: 60000, maxBuffer: 64 * 1024 * 1024,
  });
} catch (e) {
  console.error("ssh 失败:", String((e && e.message) || e));
  process.exit(2);
}

const rows = [];
for (const line of out.split("\n")) {
  const m = line.match(/^(\S+) - \S+ \[([^\]]+)\] "(\S+) ([^"]*?)[^"]*" (\d+) (\d+) "[^"]*" "[^"]*" rt=([\d.]+) urt=([^\s]*)/);
  if (!m) continue;
  rows.push({
    ip: m[1], time: m[2].replace(/ \+0800\]$/, ""), method: m[3], path: m[4].split(" ")[0],
    status: Number(m[5]), bytes: Number(m[6]), rt: Number(m[7]), urt: m[8] === "-" ? null : Number(m[8]),
  });
}
if (!rows.length) {
  console.log("没解析到带 rt= 的日志行 —— 先确认 nginx 用了 platform_rt 这个 log_format（见 doc/工程经验-全文-20261002.md §52）");
  process.exit(1);
}

const slow = [...rows].sort((a, b) => b.rt - a.rt).slice(0, limit);
console.log("最近 " + rows.length + " 条请求里最慢的 " + slow.length + " 条：");
for (const r of slow) {
  const where = r.urt === null ? "（后端未记录）" : (r.rt - r.urt > 1 ? "慢在网络/客户端" : "慢在后端");
  console.log("  " + r.rt.toFixed(1) + "s  urt=" + (r.urt === null ? "-" : r.urt.toFixed(1) + "s") + "  " +
    r.method + " " + r.path.slice(0, 46) + "  " + r.status + " " + (r.bytes / 1048576).toFixed(2) + "MB  " +
    r.ip.padEnd(16) + "  " + where);
}
// 按路径前缀汇总（谁在拖后腿）
const byPrefix = new Map();
for (const r of rows) {
  const k = "/" + (r.path.split("/")[1] ?? "");
  const cur = byPrefix.get(k) ?? { n: 0, sum: 0, max: 0, bytes: 0 };
  cur.n++; cur.sum += r.rt; cur.max = Math.max(cur.max, r.rt); cur.bytes += r.bytes;
  byPrefix.set(k, cur);
}
console.log("\n按路径前缀（次数 / 平均 rt / 最大 rt / 累计字节）：");
for (const [k, v] of [...byPrefix].sort((a, b) => b[1].sum - a[1].sum).slice(0, 8)) {
  console.log("  " + k.padEnd(24) + v.n + " 次  平均 " + (v.sum / v.n).toFixed(2) + "s  最大 " + v.max.toFixed(1) + "s  " + (v.bytes / 1048576).toFixed(1) + "MB");
}
