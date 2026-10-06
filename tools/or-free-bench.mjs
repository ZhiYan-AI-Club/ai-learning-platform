#!/usr/bin/env node
/**
 * OpenRouter 上那些免费模型，到底哪个能用 —— 实测（2026-10-04）。
 *
 * 为什么要有这个：他要求"把 openrouter 其他几个免费模型都测一下"。
 * 挑免费模型**不能看名字/参数/上下文**，只有三件事决定它能不能进池子：
 *   ① 会不会调工具 —— 不会调工具的模型，agent 里等于废的（这是最先筛掉的一批）；
 *   ② 多快 —— 免费通道慢是学生最直接的体感；
 *   ③ 答得对不对 —— 用代码判对错，不看模型自我感觉。
 * 另外还要看它**会不会返回空正文**（有些推理模型把预算烧在思考上，正文是空的，
 * 学生看到的就是"AI 回了我一片空白"—— 这是真实踩过的坑）。
 *
 * 用法（服务器上跑）：
 *   node tools/or-free-bench.mjs            # 全测
 *   node tools/or-free-bench.mjs --only X   # 只测 id 含 X 的
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const ONLY = (() => { const i = process.argv.indexOf("--only"); return i >= 0 ? process.argv[i + 1] : ""; })();

// 钥匙：优先环境变量，其次平台的 llm-keys.json
function orKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  const f = path.join(ROOT, "data", "platform", "llm-keys.json");
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  return String(j.openrouter ?? "").trim();
}
const KEY = orKey();
if (!KEY) { console.error("没有 OpenRouter 钥匙"); process.exit(1); }

const BASE = "https://openrouter.ai/api/v1/chat/completions";
const TIMEOUT = Number(process.env.OR_TIMEOUT ?? 90) * 1000;

const TOOLS = [{ type: "function", function: { name: "get_weather", description: "查天气",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }];

async function ask(model, body) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT);
  const t0 = Date.now();
  try {
    const r = await fetch(BASE, { method: "POST", signal: ac.signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + KEY },
      body: JSON.stringify({ model, max_tokens: 400, ...body }) });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, ms: Date.now() - t0, j, raw: text };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, j: null, raw: String(e?.name === "AbortError" ? "超时" : (e?.message ?? e)) };
  } finally { clearTimeout(timer); }
}

// ── 三道题：工具 / 算术 / 简短问答 ──
const CASES = [
  { id: "工具", body: { messages: [{ role: "user", content: "调用 get_weather 查北京天气，不要自己编。" }],
      tools: TOOLS, tool_choice: "required" },
    check: (j) => {
      const tc = j?.choices?.[0]?.message?.tool_calls;
      return Array.isArray(tc) && tc.length > 0 && tc[0]?.function?.name === "get_weather";
    } },
  { id: "算术", body: { messages: [{ role: "user", content: "(17*23+91)/2 等于多少？只回数字。" }] },
    check: (j) => {
      const c = String(j?.choices?.[0]?.message?.content ?? "");
      return c.includes("241");    // (391+91)/2 = 241
    } },
  { id: "指令", body: { messages: [{ role: "user", content: "只回复两个字：在线" }] },
    check: (j) => {
      const c = String(j?.choices?.[0]?.message?.content ?? "").trim();
      return c.length > 0 && c.length <= 12;   // 非空且没啰嗦
    } },
];

async function probe(id) {
  const row = { id, tool: null, math: null, instr: null, ms: [], empty: 0, err: null };
  for (const c of CASES) {
    const r = await ask(id, c.body);
    row.ms.push(r.ms);
    if (r.status !== 200 || !r.j) {
      const why = r.j?.error?.message ?? r.raw.slice(0, 90);
      if (c.id === "工具") row.tool = false;
      if (c.id === "算术") row.math = false;
      if (c.id === "指令") row.instr = false;
      if (!row.err) row.err = r.status + " " + String(why).slice(0, 80);
      continue;
    }
    const ok = c.check(r.j);
    if (c.id === "工具") row.tool = ok;
    if (c.id === "算术") row.math = ok;
    if (c.id === "指令") { row.instr = ok; if (!String(r.j?.choices?.[0]?.message?.content ?? "").trim()) row.empty++; }
  }
  row.avg = Math.round(row.ms.reduce((a, b) => a + b, 0) / row.ms.length);
  row.max = Math.max(...row.ms);
  return row;
}

// ── 清单：从 OpenRouter 拉，只要 prompt/completion 都为 0 的 ──
const cat = await (await fetch("https://openrouter.ai/api/v1/models")).json();
const free = cat.data.filter((m) => String((m.pricing ?? {}).prompt) === "0" && String((m.pricing ?? {}).completion) === "0");
// 跳过明显不是 chat 的（图像生成之类）
const SKIP = /lyria|content-safety|north-mini-code/;
const list = free.filter((m) => !SKIP.test(m.id)).filter((m) => !ONLY || m.id.includes(ONLY));

console.log("要测的免费模型:", list.length, "个");
console.log("");
console.log(["模型".padEnd(52), "工具".padEnd(6), "算术".padEnd(6), "指令".padEnd(6), "平均ms".padStart(8), "最慢ms".padStart(8)].join(" "));
console.log("-".repeat(96));
const rows = [];
for (const m of list) {
  const r = await probe(m.id);
  rows.push(r);
  const f = (v) => v === null ? "?" : (v ? "✅" : "❌");
  console.log([r.id.slice(0, 52).padEnd(52), f(r.tool).padEnd(6), f(r.math).padEnd(6), f(r.instr).padEnd(6), String(r.avg).padStart(8), String(r.max).padStart(8)].join(" ") + (r.err ? "  ⚠️ " + r.err.slice(0, 40) : ""));
}
console.log("");
const good = rows.filter((r) => r.tool && r.math && r.instr);
console.log("三项全过的:", good.length, "个");
for (const g of good.sort((a, b) => a.avg - b.avg)) console.log("   " + String(g.avg).padStart(6) + "ms  " + g.id);
