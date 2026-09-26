#!/usr/bin/env node
/**
 * 免费通道到底行不行 —— 拿**真任务**量一遍，而不是凭感觉说"免费的就是笨一点"。
 *
 * 为什么要它：学生默认走「省钱模式」（免费通道）。要回答"现在免费模型的能力如何"，
 * 必须走**学生真正走的那条路**（平台网关 → model: pool → 免费优先），否则测的是别的东西。
 * 所以这个脚本不直连各家 API，而是打网关；每道题的答案都用代码判对错，不看模型自我感觉。
 *
 * 用法（服务器上跑，aiplatform 或 root 都行）：
 *   node tools/free-probe.mjs                # 免费通道（学生路径）+ 付费兜底做对照
 *   node tools/free-probe.mjs --free         # 只测免费，一分钱不花
 *   node tools/free-probe.mjs --cap 60000    # 长文那题用的填充长度（默认 40000 字）
 *
 * 钥匙：默认读 data/instances/<PLATFORM_PROBE_USER>/dsh-home/platform.token（不发新钥匙、不轮换）。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const GW = process.env.PLATFORM_PROBE_GW ?? "http://127.0.0.1:9002";
const USER = process.env.PLATFORM_PROBE_USER ?? "again";
const ONLY_FREE = process.argv.includes("--free");
const FILLER = Number(process.env.PLATFORM_PROBE_FILLER ?? 40000);

function token() {
  if (process.env.PLATFORM_PROBE_TOKEN) return process.env.PLATFORM_PROBE_TOKEN.trim();
  const f = path.join(ROOT, "data", "instances", USER, "dsh-home", "platform.token");
  return fs.readFileSync(f, "utf8").trim();
}

const TOOLS = [{ type: "function", function: { name: "get_time", description: "取当前时间", parameters: { type: "object", properties: {} } } }];

/** 造一段"长到必须换泳道"的填充文本，并在中间埋一句暗号 */
function makeLong(mid) {
  const one = (i) => "第 " + i + " 段：" + (i === mid
    ? "这一段里写着暗号 4271。"
    : "这一段是用来占地方的说明文字，讲的是平台怎么把每一轮的开销记在当天那本账上，方便以后回头看。");
  let s = "", i = 0;
  while (s.length < FILLER) { i++; s += one(i) + "\n"; }
  return { text: s, paras: i, mid };
}

const TASKS = [
  {
    id: "T1 工具调用",
    why: "agent 能不能干活，第一步就是敢不敢调工具（免费模型最常见的就是这块不行）",
    body: () => ({
      messages: [{ role: "user", content: "只做一件事：调用 get_time 工具。不要自己回答时间。" }],
      tools: TOOLS, tool_choice: "required", max_tokens: 200,
    }),
    check: (j) => {
      const tc = j?.choices?.[0]?.message?.tool_calls;
      return { ok: Array.isArray(tc) && tc.length > 0, detail: tc?.length ? "调了 " + tc[0].function?.name : "没有 tool_calls" };
    },
  },
  {
    id: "T2 多步推理",
    why: "学生日常问的题就是这个难度（可精确比对：3×(2^6−1)=189）",
    body: () => ({
      messages: [{ role: "user", content: "一个等比数列首项是 3、公比是 2。它的前 6 项和是多少？最后一行只写这一个数字。" }],
      max_tokens: 800,
    }),
    check: (j) => {
      const t = j?.choices?.[0]?.message?.content ?? "";
      return { ok: /\b189\b/.test(t), detail: t.trim().slice(-40).replace(/\s+/g, " ") || "（空）" };
    },
  },
  {
    id: "T3 写代码",
    why: "学生主要用 AI 写小程序/网页，代码题答错就是白干",
    body: () => ({
      messages: [{ role: "user", content: "写一个判断质数的函数 isPrime(n)。然后用它判断 [7, 9, 25, 2] 这四个数，" +
        "最后单独一行按这个格式给结果：7=结果, 9=结果, 25=结果, 2=结果（结果写 true 或 false）。" }],
      max_tokens: 900,
    }),
    check: (j) => {
      const t = j?.choices?.[0]?.message?.content ?? "";
      const want = [[7, true], [9, false], [25, false], [2, true]];
      const got = want.map(([n]) => {
        const m = new RegExp("\\b" + n + "\\s*=\\s*(true|false)", "i").exec(t);
        return m ? m[1].toLowerCase() === "true" : null;
      });
      const ok = want.every(([, v], i) => got[i] === v);
      return { ok, detail: "得到 " + JSON.stringify(got) + "（要 [true,false,false,true]）" };
    },
  },
  {
    id: "T4 严格 JSON",
    why: "工具链全靠它出结构化结果；多一句废话就解析失败",
    body: () => ({
      messages: [{ role: "user", content: "只输出一个 JSON 对象，不要任何解释、不要代码块：计算 1 到 100 的整数和（键名 sum），" +
        "以及其中奇数的个数（键名 odd_count）。" }],
      max_tokens: 600,
    }),
    check: (j) => {
      const t = (j?.choices?.[0]?.message?.content ?? "").trim();
      let o = null;
      try { o = JSON.parse(t); } catch {
        const m = /\{[\s\S]*\}/.exec(t); if (m) { try { o = JSON.parse(m[0]); } catch {} }
      }
      return { ok: !!o && o.sum === 5050 && o.odd_count === 50, detail: t.slice(0, 60).replace(/\s+/g, " ") || "（空）" };
    },
  },
  {
    id: "T5 长文定位",
    why: "长会话/大文件全靠这个；免费通道扛不住长提示词会自动落到付费（这条顺便量出分界线）",
    cap: true,
    body: () => {
      const L = makeLong(137);
      return {
        messages: [{ role: "user", content: L.text + "\n问题：上面第 137 段里写的暗号是多少？只回答那 4 个数字。" }],
        max_tokens: 400,
        _note: "填充 " + L.paras + " 段 / " + L.text.length + " 字",
      };
    },
    check: (j) => {
      const t = j?.choices?.[0]?.message?.content ?? "";
      return { ok: /\b4271\b/.test(t), detail: t.trim().slice(0, 40).replace(/\s+/g, " ") || "（空）" };
    },
  },
];

async function run(model, task) {
  const body = task.body();
  const note = body._note; delete body._note;
  const t0 = Date.now();
  let r;
  try {
    r = await fetch(GW + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token() },
      body: JSON.stringify({ model, stream: false, ...body }),
      signal: AbortSignal.timeout(120000),
    });
  } catch (e) {
    return { ms: Date.now() - t0, channel: "-", err: String(e.message).slice(0, 60) };
  }
  const ms = Date.now() - t0;
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  const channel = r.headers.get("x-pool-channel") ?? "-";
  if (r.status !== 200 || !j) return { ms, channel, err: "HTTP " + r.status + " " + text.slice(0, 80) };
  const c = task.check(j);
  const u = j.usage ?? {};
  return { ms, channel, ok: c.ok, detail: c.detail, note,
    tok: (u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0) + (u.prompt_cache_miss_tokens ?? 0) + (u.completion_tokens ?? 0) };
}

const modes = ONLY_FREE ? [["pool-free", "免费（学生默认）"]] : [["pool-free", "免费（学生默认）"], ["pool-paid", "付费兜底（对照）"]];
const summary = {};
for (const [model, label] of modes) {
  console.log("\n═══ " + label + "（model=" + model + "）═══");
  for (const task of TASKS) {
    const r = await run(model, task);
    const mark = r.err ? "⬜" : (r.ok ? "✅" : "❌");
    console.log("  " + mark + " " + task.id.padEnd(12) + String(r.ms).padStart(6) + "ms  " +
      ("channel=" + r.channel).padEnd(22) + (r.note ? r.note.padEnd(22) : "") +
      (r.err ? "  " + r.err : "  " + (r.detail ?? "")));
    const key = model === "pool-free" ? (r.channel || "-") : model;
    summary[key] = summary[key] || { pass: 0, total: 0 };
    summary[key].total++;
    if (r.ok) summary[key].pass++;
  }
}

console.log("\n═══ 汇总（按实际应答的通道）═══");
for (const [k, v] of Object.entries(summary)) console.log("  " + k.padEnd(14) + v.pass + "/" + v.total + " 道题对");
console.log("\n（免费通道花 0 元；付费对照那几道只花几厘钱）");
