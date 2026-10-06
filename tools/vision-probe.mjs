#!/usr/bin/env node
/**
 * 「这条通道真的能看图吗」—— 拿真钥匙、发一张**答案已知**的图，逐条量。
 *
 * 为什么要它（2026-10-03）：
 *   平台要给学生开「看图」能力，而**声明`input: [text, image]` 是有代价的** ——
 *   dsh 的源码注释写得明明白白（dsh-llm-pi-ai/lib/index.js 的 DEFAULT_INPUT）：
 *     · 少声明（under-claim）→ 图在贴上去之前就被拒，指名模型，学生看到"不支持图片"；
 *     · 多声明（over-claim）→ 图贴上去了、上游当场拒，消息已落盘，**会话会反复重试一个不可能成功的请求**。
 *   两种错都难受，所以"这条到底能不能看"必须**实测**，不能凭印象、不能看文档、不能看模型名像不像多模态。
 *
 * 怎么测：**现场用代码画一张图**（白底 + 一个黑色阿拉伯数字），问模型"图里是几"。
 *   · 真能看图的：答出那个数字；
 *   · 看不见的：要么说"我看不到图片"，要么**猜一个错的** —— 后者更危险，所以脚本把原话打出来给你看。
 *   不用现成图片文件的原因：答案得是"只有真看了才知道"的，而且不能依赖仓库里有没有这张图。
 *
 * 用法（服务器上跑；aiplatform 或 root 都行）：
 *   node tools/vision-probe.mjs              # 只测「有钥匙 + 填了模型名」的通道
 *   node tools/vision-probe.mjs --all        # 连没钥匙/没填模型名的也列出来（说明为什么不测）
 *   PLATFORM_PROBE_ROOT=/opt/ai-platform node tools/vision-probe.mjs
 *
 * 花费：每条通道一次极小请求（一张 160×160 的图 + 一句问话）。免费通道 0 元，
 *       付费通道（deepseek）不到一厘钱。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadPool, keyOf, buildUpstreamBody } from "../server/llm-gateway.mjs";

const ROOT = process.env.PLATFORM_PROBE_ROOT ?? "/opt/ai-platform";
const ALL = process.argv.includes("--all");
const DIGIT = process.env.PLATFORM_PROBE_DIGIT ?? "7";
// 只测某几条（逗号分隔的通道 id）。排查单条时用，免得每次都把所有通道轰一遍。
const ONLY = String(process.env.PLATFORM_PROBE_ONLY ?? "").split(",").map((x) => x.trim()).filter(Boolean);
// ⚠️ 这个数不能小（2026-10-03 踩到）：**思考型模型会把 max_tokens 全烧在思考上、正文回空字符串**，
//    看着就像"它看不见图"，其实是没轮到开口。space-bunny 就是这种，200 个 token 测出来是"空"。
//    所以给思考型通道重测时要显式调大（PLATFORM_PROBE_MAXTOK=1500）。
const MAXTOK = Number(process.env.PLATFORM_PROBE_MAXTOK ?? 200);

// ── 用代码画一张 PNG（零依赖：zlib + 自己算 CRC32）─────────────────────────
// 5×7 点阵数字（1 = 黑）。只画一位，够用且不会读错位。
const FONT = {
  "0": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** 白底 + 黑色数字的 PNG（RGB，无滤波）。返回 Buffer。 */
export function makeDigitPng(digit, scale = 20, pad = 10) {
  const rows = FONT[String(digit)] ?? FONT["7"];
  const gw = 5 * scale, gh = 7 * scale;
  const W = gw + pad * 2, H = gh + pad * 2;
  const raw = Buffer.alloc(H * (1 + W * 3), 0xff);      // 全白
  for (let y = 0; y < H; y++) raw[y * (1 + W * 3)] = 0; // 每行的滤波字节
  for (let gy = 0; gy < 7; gy++) {
    for (let gx = 0; gx < 5; gx++) {
      if (rows[gy][gx] !== "1") continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const x = pad + gx * scale + dx, y = pad + gy * scale + dy;
          const o = y * (1 + W * 3) + 1 + x * 3;
          raw[o] = 0; raw[o + 1] = 0; raw[o + 2] = 0;
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const askText = "这张图里画着一个阿拉伯数字。它是什么？只回答那一个数字，不要别的字。";

/** 探一条通道的看图能力 → { id, ok, kind, status, ms, said, why } */
export async function probeVision(root, ch, { pool = loadPool(root), timeoutMs = 60000, digit = DIGIT } = {}) {
  const base = { id: ch.id, ok: false, kind: "unknown", status: 0, ms: 0, said: "", why: "" };
  if (!ch.model) return { ...base, kind: "no-model", why: "还没填模型名" };
  const key = keyOf(root, ch);
  if (!key) return { ...base, kind: "no-key", why: "没有钥匙" };

  const dataUrl = "data:image/png;base64," + makeDigitPng(digit).toString("base64");
  // 走和网关**同一处**拼装（含"关思考"），测的才是真实链路
  const { body } = buildUpstreamBody(ch, {
    messages: [{
      role: "user",
      content: [
        { type: "text", text: askText },
        { type: "image_url", image_url: { url: dataUrl } },
      ],
    }],
    max_tokens: MAXTOK,
    temperature: 0,
  }, pool);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const r = await fetch(ch.baseURL.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST", signal: ac.signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    clearTimeout(timer);
    const ms = Date.now() - t0;
    let j = {}; try { j = JSON.parse(text); } catch {}
    if (r.status !== 200) {
      return { ...base, kind: "http-" + r.status, status: r.status, ms,
        why: String(j?.error?.message ?? j?.message ?? text).replace(/\s+/g, " ").slice(0, 160) || "（上游没给正文）" };
    }
    const said = String(j?.choices?.[0]?.message?.content ?? "").trim();
    // 判据：话里出现那个数字就算看见。**故意不看"像不像在描述图片"** —— 只看答对不对。
    const seen = new RegExp(digit).test(said);
    return { ...base, ok: seen, kind: seen ? "ok" : "blind", status: 200, ms, said: said.slice(0, 90).replace(/\s+/g, " ") || "（空）",
      why: seen ? "看见了" : "没答出 " + digit };
  } catch (e) {
    clearTimeout(timer);
    const aborted = e?.name === "AbortError";
    return { ...base, kind: aborted ? "timeout" : "network", ms: Date.now() - t0,
      why: aborted ? ("超过 " + Math.round(timeoutMs / 1000) + " 秒没回") : String(e?.message ?? e).slice(0, 150) };
  }
}

// ── 命令行 ────────────────────────────────────────────────────────────
if (import.meta.filename === process.argv[1]) {
  const pool = loadPool(ROOT);
  const targets = (ALL ? pool.channels : pool.channels.filter((c) => c.enabled !== false && c.model && keyOf(ROOT, c)))
    .filter((c) => !ONLY.length || ONLY.includes(c.id));
  console.log("看图能力实测 —— 图里画的是数字「" + DIGIT + "」，问模型是几（看不见图的只能瞎猜）");
  console.log("池子文件：" + pool.file + "\n");
  const out = [];
  for (const ch of targets) {                       // 串行：别一次轰上游
    const r = await probeVision(ROOT, ch, { pool });
    out.push({ ch, r });
    const mark = r.ok ? "✅ 能看" : (["no-key", "no-model"].includes(r.kind) ? "⬜ 没测" : "❌ 看不了");
    console.log("  " + mark.padEnd(9) + ch.id.padEnd(13) + String(r.ms).padStart(6) + "ms  " +
      ("[" + r.kind + "]").padEnd(14) + (r.said ? "它说：" + r.said : r.why));
  }
  const yes = out.filter((x) => x.r.ok).map((x) => x.ch.id);
  console.log("\n能看图的通道：" + (yes.length ? yes.join("、") : "（一条都没有）"));
  console.log("→ 只有这些通道可以在 llm-gateway.mjs 里标 `vision: true`。");
}
