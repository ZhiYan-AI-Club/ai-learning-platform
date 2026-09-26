#!/usr/bin/env node
/**
 * 给池子里的每条通道实测排名：**哪个模型最快、支不支持工具调用**。
 *
 * 为什么要有它：选免费模型最怕"我以为它快/它能调工具"（智谱那把你已经看到：
 * 4.7-flash 直接 429、5.3-flash 要钱、250414 才 270ms）。有了这个，选型就是**测出来的**，
 * 不是猜出来的。
 *
 * 用法（服务器上，aiplatform 身份）：
 *   node tools/pool-bench.mjs              # 给所有"有钥匙"的通道跑一遍，按快慢排名
 *   node tools/pool-bench.mjs zhipu        # 只看某一条
 *   node tools/pool-bench.mjs zhipu --all  # 该通道所有候选模型都测（默认最多 8 个）
 *
 * 钥匙从 data/platform/llm-keys.json 或环境变量读，**绝不打印内容**。
 */
import fs from "node:fs";
import path from "node:path";
import { loadPool, keyOf } from "../server/llm-gateway.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const only = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : null;
const ALL = process.argv.includes("--all");
const MAX_CANDIDATES = ALL ? 40 : 8;
// 明显不是聊天模型的（省时间、也避免误判）
const SKIP = /embed|whisper|tts|rerank|moderation|dall|stable-diffusion|image|ocr|vision-only|codex-mini/i;
// 名字里带这些的优先测（便宜/快的常见命名）
const LIKELY = /flash|mini|instant|fast|small|lite|air|8b|7b|4b|turbo/i;

const tools = [{ type: "function", function: { name: "get_time", description: "取当前时间", parameters: { type: "object", properties: {} } } }];

async function listModels(ch) {
  const url = ch.baseURL.replace(/\/+$/, "") + "/models";
  try {
    const r = await fetch(url, { headers: { authorization: "Bearer " + keyOf(ROOT, ch) } });
    if (!r.ok) return { error: "HTTP " + r.status };
    const j = await r.json();
    const ids = (j?.data ?? j?.models ?? []).map((m) => m.id ?? m.name).filter(Boolean);
    return { ids };
  } catch (e) { return { error: String(e.message).slice(0, 60) }; }
}

async function tryModel(ch, model, force = true) {
  const t0 = Date.now();
  try {
    const r = await fetch(ch.baseURL.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + keyOf(ROOT, ch) },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "只做一件事：调用 get_time 工具。不要自己回答。" }],
        tools,
        // tool_choice=required 才是**决定性**的测法：能调就必须调，不支持的会报错或拒绝。
        // 只用提示词说"请用工具"，模型可以不理你 —— 那样测出来是"没触发"，说明不了问题（我第一版就这么含糊）。
        ...(force ? { tool_choice: "required" } : {}),
        max_tokens: 32, stream: false,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const ms = Date.now() - t0;
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch {}
    if (r.status !== 200) {
      const msg = JSON.stringify(j?.error ?? j ?? t);
      // 有些实现不认 tool_choice：降级成"只给提示词"再试一次，并在结果里标注
      if (force && r.status === 400 && /tool_choice/i.test(msg)) {
        const r2 = await tryModel(ch, model, false);
        return { ...r2, note: "该家不认 tool_choice（已降级测）" };
      }
      return { ms, bad: "HTTP " + r.status + " " + msg.slice(0, 70) };
    }
    const msg = j?.choices?.[0]?.message ?? {};
    return { ms, tool: Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0, usage: j?.usage ?? null };
  } catch (e) {
    return { ms: Date.now() - t0, bad: String(e.name === "TimeoutError" ? "超时(30s)" : e.message).slice(0, 60) };
  }
}

const pool = loadPool(ROOT);
const targets = pool.channels.filter((c) => (!only || c.id === only) && keyOf(ROOT, c));
if (!targets.length) {
  console.log("没有「有钥匙」的通道可测。先加一把：node tools/pool-key.mjs <通道> <钥匙>");
  console.log("可选通道：" + pool.channels.map((c) => c.id).join(", "));
  process.exit(0);
}

const rows = [];
for (const ch of targets) {
  console.log("\n=== " + ch.id + "（" + ch.kind + "，" + ch.label + "）===");
  const list = await listModels(ch);
  let cand = [];
  if (list.ids?.length) {
    console.log("  列模型：/models 里有 " + list.ids.length + " 个（配置里那个也一并测，它可能不在这个列表里）");
    // ⚠️ 一定要把**配置里填的那个**也塞进来：实测智谱的 /models 列了 11 个收费模型，
    // 而免费的那两个（glm-4-flash / glm-4-flash-250414）**根本不在列表里** ——
    // 只按 /models 测，会把真正能用的那个漏掉（我第一版就这么漏了）。
    // freeOnly 的通道（OpenRouter 那种）：只测 :free，别去碰收费模型（会真扣钱）
    const ids2 = list.ids.filter((id) => !SKIP.test(id) && (!ch.freeOnly || /:free$/.test(id)));
    cand = Array.from(new Set([ch.model, ...ids2].filter(Boolean)));
    // 配置里指定的永远排第一；其余名字像「轻量/快」的靠前
    cand.sort((a, b) => (b === ch.model ? 1 : 0) - (a === ch.model ? 1 : 0) || (LIKELY.test(b) ? 1 : 0) - (LIKELY.test(a) ? 1 : 0));
    cand = cand.slice(0, MAX_CANDIDATES);
  } else {
    console.log("  （没有 /models 接口：" + (list.error ?? "?") + " → 只测配置里填的那个）");
    cand = ch.model ? [ch.model] : [];
  }
  if (!cand.length) { console.log("  ⛔ 没有可测的模型名（可以自己填进 llm-pool.json）"); continue; }
  for (const m of cand) {
    const r = await tryModel(ch, m);
    const tag = r.bad ? "⬜ " + r.bad : (r.tool ? "✅ 工具调用（强制也调了）" : "⚠️ 拒绝/不会调工具") + (r.note ? "  " + r.note : "");
    console.log("  " + (r.bad ? "⬜" : "✅") + " " + m.padEnd(34) + String(r.ms).padStart(6) + "ms  " + tag);
    if (!r.bad) rows.push({ ch: ch.id, kind: ch.kind, model: m, ms: r.ms, tool: r.tool });
  }
}

console.log("\n=== 排名（能调工具的优先，然后按快慢）===");
rows.sort((a, b) => (b.tool ? 1 : 0) - (a.tool ? 1 : 0) || a.ms - b.ms);
for (const r of rows) console.log("  " + (r.tool ? "✅" : "⚠️") + " " + String(r.ms).padStart(6) + "ms  " + r.ch.padEnd(11) + r.model);
console.log("\n建议：把最快且支持工具调用的那个填进 data/platform/llm-pool.json 的对应通道 model 字段。");
