// tools/instance-page.mjs —— 看【线上工作台首页的 HTML】里到底有没有某个东西。
//
// 为什么要有它（2026-09-26 复盘出来的）：
//   改皮肤 / 改 index 注入（platform-skin 的 tapIndex）之后，"改生效了吗"只有一条真路 ——
//   把**用户真拿到的那个首页 HTML** 抓下来看。这一轮我为了这件事手搓了三四遍管道
//   （docker logs 取实例 token → curl -L 带 cookie jar → grep），还先走错了两次：
//   一次以为域名能从服务器自己解析（curl 超时），一次没有 token（401）。
//   按"同一探测重复 ≥2 次就沉淀成脚本"的规矩，固化成这个文件。
//
// 它只输出「状态码 + 字节数 + 各关键字出现次数」，不打印页面内容（页面里有学生自己的数据）。
//
// 用法:
//   node tools/instance-page.mjs <账号> [关键字...]
//   node tools/instance-page.mjs again data-turn-process-hidden data-platform-skin
// 退出码: 0 = 全部关键字都命中; 1 = 有没命中的（可以直接拿来当发版后的门禁）
import { execFileSync } from "node:child_process";

const HOST = process.env.PLATFORM_HOST || "root@43.128.43.12";
const KEY = process.env.PLATFORM_SSH_KEY || process.env.HOME + "/.ssh/id_ed25519";

const [account, ...keywords] = process.argv.slice(2);
if (!account) {
  console.error("用法: node tools/instance-page.mjs <账号> [关键字...]");
  process.exit(2);
}

// 远端做四件事：容器名 → 端口 → 实例 token（docker logs 里那行 dsh web:）→ curl。
// 为什么 token 从 docker logs 拿：实例每次冷启动会换 token，instance.log 是平台侧写的（不跟 docker restart）。
const remote = `
set -u
C="platform-${account}"
docker inspect "$C" >/dev/null 2>&1 || { echo '{"error":"没有容器 '"$C"'"}' ; exit 0; }
PORT=$(docker ps --format '{{.Names}} {{.Ports}}' | awk -v c="$C" '$1==c {print $2}' | grep -o '127.0.0.1:[0-9]*' | head -1 | cut -d: -f2)
[ -n "$PORT" ] || { echo '{"error":"容器在跑但没找到映射端口"}'; exit 0; }
T=$(docker logs --tail 120 "$C" 2>&1 | grep -o 'token=[A-Za-z0-9_-]*' | tail -1 | cut -d= -f2)
[ -n "$T" ] || { echo '{"error":"docker logs 里没找到实例 token"}'; exit 0; }
J=/tmp/instance-page-$$.html; CJ=/tmp/instance-page-$$.jar
CODE=$(curl -sL -m 15 -c "$CJ" -b "$CJ" -o "$J" -w '%{http_code}' "http://127.0.0.1:$PORT/?token=$T")
BYTES=$(wc -c < "$J")
printf '{"container":"%s","port":"%s","code":"%s","bytes":%s' "$C" "$PORT" "$CODE" "$BYTES"
for K in ${keywords.map((k) => "'" + k.replace(/'/g, "") + "'").join(" ")}; do
  N=$(grep -c -- "$K" "$J" 2>/dev/null || true)
  printf ',"%s":%s' "$K" "\${N:-0}"
done
printf '}\\n'
rm -f "$J" "$CJ"
`;

let out = "";
try {
  out = execFileSync("ssh", ["-i", KEY, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", HOST, "bash -s"], {
    input: remote,
    encoding: "utf8",
    timeout: 60000,
  });
} catch (e) {
  console.error("ssh 失败:", String((e && e.message) || e));
  process.exit(2);
}

const line = out.split("\n").filter((l) => l.trim().startsWith("{")).pop();
if (!line) {
  console.error("远端没给出结果，原始输出:", out.trim().slice(0, 400));
  process.exit(2);
}
const r = JSON.parse(line);
if (r.error) {
  console.error("❌", r.error);
  process.exit(2);
}

console.log(`${r.container}  端口 ${r.port}  首页 HTTP ${r.code}  ${r.bytes} 字节`);
let missing = 0;
for (const k of keywords) {
  const n = r[k] ?? 0;
  if (n > 0) console.log(`  ✅ ${k} × ${n}`);
  else {
    console.log(`  ❌ ${k} × 0（首页 HTML 里没有）`);
    missing += 1;
  }
}
if (r.code !== "200") {
  console.log("  ⚠️ 首页不是 200 —— 上面的关键字计数不可信（可能拿到的是登录/错误页）");
}
process.exit(missing > 0 || r.code !== "200" ? 1 : 0);
