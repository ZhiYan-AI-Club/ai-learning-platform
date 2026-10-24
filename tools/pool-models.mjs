#!/usr/bin/env node
/**
 * 看某条通道「上游现在到底有哪些模型」—— 加通道时用来**抄模型名**，不靠猜。
 *
 * 为什么要有它（2026-10-23）：
 *   NVIDIA / 硅基流动 这两条通道代码里早就留了位置，但 `model` 一直是空的 ——
 *   "现在叫什么名字"只有控制台知道。以前只能登控制台翻，或者凭印象填一个（然后 404）。
 *   这个脚本用**平台自己那套钥匙查找**（环境变量 → data/platform/llm-keys.json）发一次 GET /models，
 *   把 id 原样打出来；填进 llm-pool.json 的 `model` 即可（代码留空的字段现在允许文件填）。
 *
 * 用法（在服务器上、平台根目录跑）：
 *   node tools/pool-models.mjs nvidia
 *   node tools/pool-models.mjs siliconflow
 *   node tools/pool-models.mjs            # 不带参数：列出所有通道 + 有没有钥匙 + 当前 model
 *
 * ⚠️ 它只读：不写配置、不发对话请求、不花钱。
 * ⚠️ 有些家（OpenRouter / 智谱）的 /models 不需要钥匙也回，别把"能列出来"当成"能用" ——
 *    能不能用要拿真 key 发一次对话（管理页「测试线路」）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPool, keyOf } from "../server/llm-gateway.mjs";

// 默认 = 脚本所在仓库的根；运维要指向别处时用 PLATFORM_ROOT（测试也用它）
const ROOT = path.resolve(process.env.PLATFORM_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const argv = process.argv.slice(2);
const want = argv.find((a) => !a.startsWith("-")) || "";
const pool = loadPool(ROOT);

function statusOf(c) {
  if (c.enabled === false) return "配置里关着";
  if (!c.model) return "还没填模型名";
  if (!keyOf(ROOT, c)) return "没有钥匙（" + c.apiKeyEnv + " 或 data/platform/llm-keys.json 的 " + (c.keyId || c.id) + "）";
  return "可用";
}

if (!want) {
  console.log("通道（" + pool.channels.length + " 条）：\n");
  for (const c of pool.channels) {
    console.log("  " + c.id.padEnd(14) + " " + String(c.kind).padEnd(5) + " " + String(c.model || "（空）").padEnd(42) + " " + statusOf(c));
  }
  console.log("\n用法：node tools/pool-models.mjs <通道id>");
  process.exit(0);
}

const ch = pool.channels.find((c) => c.id === want);
if (!ch) {
  console.error("没有这条通道：" + want + "（现有：" + pool.channels.map((c) => c.id).join(" / ") + "）");
  process.exit(2);
}
console.log("通道：" + ch.id + "（" + ch.kind + "）" + (ch.label ? " · " + ch.label : ""));
console.log("地址：" + ch.baseURL);
console.log("模型：" + (ch.model || "（空）"));
console.log("状态：" + statusOf(ch));
const key = keyOf(ROOT, ch);
if (!key) {
  console.error("\n没有钥匙，列不了。先把它放进环境变量 " + ch.apiKeyEnv +
    " 或 data/platform/llm-keys.json 的 \"" + (ch.keyId || ch.id) + "\"（文件每次请求现读，不用重启）。");
  process.exit(3);
}
if (ch.freeOnly === true && !/\/models$/.test(ch.baseURL)) {
  // 只是提示：/models 不产生费用，freeOnly 的限制只针对对话模型
}

const url = String(ch.baseURL).replace(/\/+$/, "") + "/models";
let r;
try {
  r = await fetch(url, { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(20000) });
} catch (e) {
  console.error("\n连不上 " + url + "：" + String(e?.message ?? e));
  process.exit(4);
}
const text = await r.text();
console.log("\nGET " + url + " → HTTP " + r.status);
if (!r.ok) {
  console.error(text.slice(0, 500));
  console.error("\n上游回的不是 200：先确认钥匙对不对、这条地址是不是 OpenAI 兼容的 /v1。");
  process.exit(5);
}
let j = null;
try { j = JSON.parse(text); } catch { /* 有些家回 HTML */ }
const ids = Array.isArray(j?.data) ? j.data.map((m) => m?.id).filter(Boolean)
  : Array.isArray(j?.models) ? j.models.map((m) => m?.id ?? m?.name).filter(Boolean)
  : [];
if (!ids.length) {
  console.log("没解析出模型列表。上游原文前 800 字：\n" + text.slice(0, 800));
  process.exit(6);
}
ids.sort();
console.log("共 " + ids.length + " 个模型：\n");
for (const id of ids) console.log("  " + id);
console.log("\n把要用的那个原样填进 data/platform/llm-pool.json 对应通道的 \"model\" 字段，" +
  "然后到管理页点「测试线路」发一次真请求（工具调用也要试：model 能列出来 ≠ 它会调工具）。");
