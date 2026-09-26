#!/usr/bin/env node
/**
 * 给模型池加/换一把钥匙（自助，不用重启平台）。
 *
 * 用法（服务器上，aiplatform 身份）：
 *   node tools/pool-key.mjs                      # 看看现在每条通道啥状态（不需要参数）
 *   node tools/pool-key.mjs groq gsk_xxxxx       # 加一把 Groq 的
 *   node tools/pool-key.mjs zhipu <key>          # 换智谱的
 *
 * 加进去之后：**下一次请求就生效**（钥匙文件每次请求现读）。
 * 想让它真的被用到，还需要两步（脚本会提醒）：
 *   ① 该通道在 data/platform/llm-pool.json 里 enabled 不是 false、且填了模型名；
 *   ② 工作台**重开一次**（模型列表是打开工作台时读的）。
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_POOL, loadPool, keyOf, liveChannels } from "../server/llm-gateway.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const KEYS = path.join(ROOT, "data", "platform", "llm-keys.json");
const [channel, ...rest] = process.argv.slice(2);
const value = rest.join(" ").trim();

function readKeys() {
  try { return JSON.parse(fs.readFileSync(KEYS, "utf8")); } catch { return {}; }
}
function show() {
  const pool = loadPool(ROOT);
  const live = liveChannels(pool, ROOT);
  console.log("通道状态（✅=现在就能用）：");
  for (const c of pool.channels) {
    const ready = live.includes(c);
    console.log("  " + (ready ? "✅" : "⬜") + " " + c.id.padEnd(11) + (c.model || "(没填模型)").padEnd(20) +
      (ready ? "" : (c.enabled === false ? "配置里关着" : (!c.model ? "还没填模型名" : "没有钥匙")) +
        (c.applyUrl ? "  申请：" + c.applyUrl : "")));
  }
  console.log("\n钥匙文件：" + KEYS + "（已配 " + Object.keys(readKeys()).join(", ") + "）");
}

if (!channel) { show(); process.exit(0); }

const known = DEFAULT_POOL.channels.some((c) => c.id === channel);
if (!known) {
  console.log("⛔ 不认识的通道：" + channel);
  console.log("   可选：" + DEFAULT_POOL.channels.map((c) => c.id).join(", "));
  process.exit(2);
}
if (!value) {
  console.log("用法：node tools/pool-key.mjs " + channel + " <钥匙>");
  console.log("（只想看状态就不带参数跑）");
  process.exit(2);
}

const keys = readKeys();
keys[channel] = value;
fs.mkdirSync(path.dirname(KEYS), { recursive: true });
fs.writeFileSync(KEYS, JSON.stringify(keys, null, 2), { mode: 0o600 });
try { fs.chmodSync(KEYS, 0o600); } catch {}
console.log("✅ 已写入 " + channel + " 的钥匙（文件 600，不进 git、不打印内容）");

// 若这条通道在配置里还关着/没填模型名，给出下一步提示（不擅自改配置：模型名要以对方控制台为准）
const pool = loadPool(ROOT);
const ch = pool.channels.find((c) => c.id === channel);
if (ch && (ch.enabled === false || !ch.model)) {
  console.log("⚠️ 这条通道在 " + pool.file + " 里还是「" + (ch.enabled === false ? "关着" : "没填模型名") + "」，");
  console.log("   所以暂时还不会被用到。两个办法：");
  console.log("   · 让我来（我知道怎么用它的 /models 接口查当前真实模型名，再实测延迟和工具调用）；");
  console.log("   · 或你自己改那个文件：models 那一栏填 'enabled: true' 和 'model: <模型名>'。");
}
console.log("\n下面看现在的状态：");
show();
