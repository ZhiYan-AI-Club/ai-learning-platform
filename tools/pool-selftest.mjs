#!/usr/bin/env node
/**
 * 用**某个账号**实测模型池（整条链路，不是单测某一家）。
 *
 * 验四件事：
 *   ① 三条「路由名」各自的行为：pool（免费优先→付费兜底）/ pool-free（只走免费）/ pool-paid（只走付费）
 *   ② 真的调得动工具吗（agent 的硬门槛；用 tool_choice=required 强制，模型拒了就说明不能用）
 *   ③ 免费池在"主力挂了"时能不能顶上（临时把主力钥匙挪走，看它是否换到下一家免费）
 *   ④ 如果这台实例在跑，再从**容器里**发一次（验服务器 → 容器 这条真实路径）
 *
 * 用法：sudo -u aiplatform -H node tools/pool-selftest.mjs again
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ensureToken } from "/opt/ai-platform/server/platform-token.mjs";   // 不要用 issueToken：它会轮换，把正在跑的工作台打死

const ROOT = "/opt/ai-platform", PORT = Number(process.env.PLATFORM_LLM_PORT ?? 9002);
const U = process.argv[2] ?? "again";
const KEYS = path.join(ROOT, "data", "platform", "llm-keys.json");
const GW = "http://127.0.0.1:" + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, w) => { if (c) { pass++; console.log("  ✅ " + w); } else { fail++; console.log("  ❌ " + w); } };
const tk = () => fs.readFileSync(ensureToken(ROOT, U, path.join(ROOT, "data", "instances", U, "dsh-home")), "utf8").trim();
const sh = (cmd, args) => new Promise((res) => {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  let o = "", e = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (e += d));
  c.on("close", (code) => res({ code, out: o, err: e }));
});

const TOOLS = [{ type: "function", function: { name: "get_time", description: "取当前时间", parameters: { type: "object", properties: {} } } }];
async function call(base, token, model, { withTools = true } = {}) {
  const t0 = Date.now();
  const r = await fetch(base + "/v1/chat/completions", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({
      model, messages: [{ role: "user", content: withTools ? "只做一件事：调用 get_time 工具。" : "只回一个字：好" }],
      // 用 auto 而不是 required：DeepSeek 思考模式不认 required（真踩过，见 pool-selftest 注释）
      ...(withTools ? { tools: TOOLS, tool_choice: "auto" } : {}),
      max_tokens: 32,
    }),
    signal: AbortSignal.timeout(60000),
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch {}
  const msg = j?.choices?.[0]?.message ?? {};
  return {
    status: r.status, ms: Date.now() - t0,
    channel: r.headers.get("x-pool-channel"), fallback: r.headers.get("x-pool-fallback"),
    tool: Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0,
    text: (msg.content ?? "").slice(0, 40), err: j?.error ? JSON.stringify(j.error).slice(0, 90) : null,
    note: r.headers.get("x-pool-note") ?? null,
  };
}

console.log("账号：" + U);
const token = tk();

console.log("\n① pool（免费优先 → 付费兜底）");
const r1 = await call(GW, token, "pool");
ok(r1.status === 200, "HTTP " + r1.status + "  " + r1.ms + "ms  通道=" + r1.channel + (r1.fallback ? "（从 " + r1.fallback + " 换过来）" : "") + (r1.err ? "  " + r1.err : ""));
ok(r1.tool, "这条路上真能调工具（agent 的硬门槛）");

console.log("\n② pool-free（只走免费，不许偷偷花钱）");
const r2 = await call(GW, token, "pool-free");
const freeChannels = ["zhipu", "openrouter", "modelscope"];
ok(r2.status === 200, "HTTP " + r2.status + "  " + r2.ms + "ms  通道=" + r2.channel);
ok(freeChannels.includes(r2.channel), "落在免费通道上：" + r2.channel + "（不是付费）");

console.log("\n③ pool-paid（只走付费，给「要稳」的时候用）");
const r3 = await call(GW, token, "pool-paid");
ok(r3.status === 200 && r3.channel === "deepseek", "HTTP " + r3.status + "  通道=" + r3.channel + "  " + r3.ms + "ms");

console.log("\n④ 免费池的「顶上」能力：临时把主力（zhipu）钥匙挪走，看是否换到下一家免费");
const keys = JSON.parse(fs.readFileSync(KEYS, "utf8"));
const backup = keys.zhipu;
delete keys.zhipu;
fs.writeFileSync(KEYS, JSON.stringify(keys, null, 2), { mode: 0o600 });
try {
  const r4 = await call(GW, token, "pool-free");
  console.log("   HTTP " + r4.status + "  " + r4.ms + "ms  通道=" + r4.channel + "（主力没了之后实际用的）");
  ok(r4.status === 200, "主力挂了，免费池仍然给出 200（不是直接报错）");
  ok(r4.channel !== "zhipu" && freeChannels.includes(r4.channel), "确实换到了另一条免费通道：" + r4.channel);
} finally {
  keys.zhipu = backup;                                   // 立刻还原，别耽误他用
  fs.writeFileSync(KEYS, JSON.stringify(keys, null, 2), { mode: 0o600 });
  console.log("   （主力钥匙已还原）");
}

console.log("\n⑤ 容器里的真实路径（他那台在跑才测）");
const running = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "instances", "running.json"), "utf8")).some((x) => x.username === U);
if (!running) console.log("   （这台没在跑，跳过；打开工作台后 AI 走的就是 ① 那条路）");
else {
  const cname = "platform-" + U.toLowerCase();
  const js = 'const fs=require("fs");const t=fs.readFileSync("/home/student/.dsh/platform.token","utf8").trim();' +
    'fetch("http://host.docker.internal:' + PORT + '/v1/chat/completions",{method:"POST",headers:{authorization:"Bearer "+t,"content-type":"application/json"},' +
    'body:JSON.stringify({model:"pool",messages:[{role:"user",content:"只回一个字：好"}],max_tokens:8})})' +
    '.then(async r=>console.log("HTTP "+r.status+" channel="+r.headers.get("x-pool-channel")+" "+(await r.text()).slice(0,60))).catch(e=>console.log("ERR "+e.message))';
  const r5 = await sh("docker", ["exec", cname, "node", "-e", js]);
  console.log("   " + r5.out.trim());
  ok(/HTTP 200/.test(r5.out), "容器 → 网关 → 模型 全通（工作台里 AI 用的就是这条）");
}

console.log("\n⑥ 这个账号今天在池子上的账");
await sleep(300);
const led = path.join(ROOT, "data", "usage", U, new Date().toISOString().slice(0, 10) + ".jsonl");
const rows = fs.existsSync(led) ? fs.readFileSync(led, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const byCh = {};
for (const r of rows) { const k = r.channel ?? "失败"; byCh[k] = (byCh[k] ?? 0) + 1; }
console.log("   共 " + rows.length + " 条：" + JSON.stringify(byCh) +
  "  点数合计 " + rows.reduce((a, r) => a + (r.points ?? 0), 0) +
  "  估算花费 $" + rows.reduce((a, r) => a + (r.cost ?? 0), 0).toFixed(5));
ok(rows.length > 0, "账记到了他的账号名下（页面上也能看到）");

console.log("\n通过 " + pass + " 项，失败 " + fail + " 项");
process.exit(fail ? 1 : 0);
