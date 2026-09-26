// tools/token-audit.mjs —— 把一条 dsh 会话的 token 去向算清楚（"怎么省 token"必须先看这个）。
//
// 为什么要它：Agent 会话的 token 不是"用户说了多少字"决定的，而是**每一步都把整套上下文重发一遍**：
//   固定开销（工具 schema + 系统提示/AGENTS.md）+ 历史重放（每一步的对话越来越长）+ 输出（含思考）。
//   这个脚本把这三块分开算，并给出"按 DeepSeek 价目折算花了多少钱"。
//
// 用法：node tools/token-audit.mjs <session.v3.jsonl.zstd> [--agents <实例的 AGENTS.md>] [--json]
// 服务器上跑：node tools/token-audit.mjs /opt/ai-platform/data/instances/<账号>/dsh-home/sessions/<项目>/<会话>/session.v3.jsonl.zstd --agents /opt/ai-platform/data/instances/<账号>/dsh-home/AGENTS.md
import fs from "node:fs";
import { decodeFrames, parseEvents } from "./dsh-session-export.mjs";

// DeepSeek 官方价（美元/百万 token，与 data/platform/llm-pool.json 里的 prices 一致）
const PRICE = { hit: 0.003, miss: 0.15, out: 0.6 };

const file = process.argv[2];
if (!file) { console.error("用法: node tools/token-audit.mjs <session.v3.jsonl.zstd> [--agents <AGENTS.md>] [--json]"); process.exit(2); }
const agentsIdx = process.argv.indexOf("--agents");
const agentsFile = agentsIdx > 0 ? process.argv[agentsIdx + 1] : null;

const { events } = parseEvents(decodeFrames(fs.readFileSync(file)));
const kb = (n) => (n / 1024).toFixed(1) + "KB";
const num = (n) => Number(n || 0).toLocaleString("en-US");
// JSON schema（英文+符号）≈ 3.8 字符/token；中文 ≈ 1.5 字符/token
const tokJson = (chars) => Math.round(chars / 3.8);
const tokCn = (chars) => Math.round(chars / 1.5);

const calls = events.filter((e) => e.type === "assistant/message" && e.data?.usage);
const sum = (k) => calls.reduce((a, e) => a + (e.data.usage[k] ?? 0), 0);
const input = sum("inputTokens"), output = sum("outputTokens"), cache = sum("cacheReadTokens"), reasoning = sum("reasoningTokens");
// dsh 的 usage：inputTokens + cacheReadTokens + outputTokens = totalTokens（2026-09-26 对着样本逐字核过）
// 所以**每次请求的上下文规模 = inputTokens + cacheReadTokens**，cacheReadTokens 是命中缓存的那部分。
const ctxs = calls.map((e) => (e.data.usage.inputTokens ?? 0) + (e.data.usage.cacheReadTokens ?? 0));
const first = ctxs[0] ?? 0, min = Math.min(...ctxs), max = Math.max(...ctxs);
const avgCtx = Math.round(ctxs.reduce((a, b) => a + b, 0) / Math.max(1, ctxs.length));

const header = events.find((e) => e.type === "request/header")?.data?.header;
const toolsChars = header ? JSON.stringify(header.tools ?? []).length : 0;
const toolsCount = header ? (header.tools ?? []).length : 0;
const agentsChars = agentsFile && fs.existsSync(agentsFile) ? fs.readFileSync(agentsFile, "utf8").length : 0;

const miss = input;   // inputTokens 本身就是"未命中缓存"的那部分
const cost = (miss * PRICE.miss + cache * PRICE.hit + output * PRICE.out) / 1e6;
const fixedPerCall = toolsChars ? tokJson(toolsChars) + (agentsChars ? tokCn(agentsChars) : 0) : 0;
const fixedTotal = fixedPerCall * calls.length;

const report = {
  文件: file.split("/").slice(-3, -1).join("/"),
  LLM请求次数: calls.length,
  输入token合计: input + cache, 其中命中缓存: cache, 未命中: input,
  输出token合计: output, 其中思考: reasoning,
  缓存命中率: (input + cache) ? +(cache / (input + cache) * 100).toFixed(1) : 0,
  固定开销: {
    工具schema字符: toolsChars, 工具个数: toolsCount, 估算token每次: tokJson(toolsChars),
    AGENTS字符: agentsChars, 估算token每次: agentsChars ? tokCn(agentsChars) : 0,
    每次固定合计: fixedPerCall, 全session固定合计: fixedTotal,
    占输入比例: (input + cache) ? +(fixedTotal / (input + cache) * 100).toFixed(1) : 0,
  },
  每次请求的上下文token: { 第一次: first, 平均: avgCtx, 最小: min, 最大: max },
  估算花费美元: +cost.toFixed(4),
};


// ── 可选：按上下文大小分桶看「模型这一步花多久」（--latency）──
// 为什么要它：用户说「那边跑起来很慢」时，最常见的解释是「上下文越大，模型越慢」。
// 这里用 step/start → 该步 assistant/message（带 usage 的那条）的间隔当模型耗时，并按上下文大小分桶。
if (process.argv.includes("--latency")) {
  const starts = new Map();
  for (const e of events) if (e.type === "step/start") starts.set((e.data?.turn ?? 0) + ":" + (e.data?.step ?? 0), e.time);
  const buckets = new Map();
  for (const e of calls) {
    const key = (e.data?.turn ?? 0) + ":" + (e.data?.step ?? 0);
    const t0 = starts.get(key); if (t0 === undefined) continue;
    const ms = e.time - t0;
    const ctx = (e.data.usage.inputTokens ?? 0) + (e.data.usage.cacheReadTokens ?? 0);
    const band = ctx < 50000 ? "<5万" : ctx < 150000 ? "5-15万" : ctx < 250000 ? "15-25万" : "25万+";
    const b = buckets.get(band) ?? { n: 0, sum: 0, max: 0 };
    b.n++; b.sum += ms; b.max = Math.max(b.max, ms); buckets.set(band, b);
  }
  console.log("\n【按上下文大小看模型这一步花多久】");
  for (const band of ["<5万", "5-15万", "15-25万", "25万+"]) {
    const b = buckets.get(band); if (!b) continue;
    console.log("  上下文 " + band.padEnd(7) + b.n + " 步  平均 " + (b.sum / b.n / 1000).toFixed(1) + "s  最慢 " + (b.max / 1000).toFixed(1) + "s");
  }
  process.exit(0);
}
if (process.argv.includes("--json")) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

console.log("会话：" + report.文件);
console.log("LLM 请求（每一步都是一次）：" + num(calls.length));
console.log("输入合计 " + num(input + cache) + " token（命中缓存 " + num(cache) + " / 未命中 " + num(input) + "，命中率 " + report.缓存命中率 + "%）");
console.log("输出 " + num(output) + " token，其中思考 " + num(reasoning));
console.log("");
console.log("【固定开销：每一次请求都要重发一遍】");
console.log("  工具 schema：" + toolsCount + " 个工具 / " + kb(toolsChars) + " 字符 ≈ " + num(tokJson(toolsChars)) + " token/次");
if (agentsChars) console.log("  AGENTS.md：" + kb(agentsChars) + " 字符 ≈ " + num(tokCn(agentsChars)) + " token/次");
console.log("  → 每次约 " + num(fixedPerCall) + " token；整条会话累计 " + num(fixedTotal) +
  " token（占全部输入 " + report.固定开销.占输入比例 + "%）");
console.log("");
console.log("【历史重放：上下文越长，每步越贵】");
console.log("  每次请求的上下文：第一次 " + num(first) + " → 平均 " + num(avgCtx) + " → 最大 " + num(max) + " token");
console.log("");
console.log("【估算花费】$" + report.估算花费美元 + "（按 DeepSeek 价目：命中 $0.003/M、未命中 $0.15/M、输出 $0.6/M）");
