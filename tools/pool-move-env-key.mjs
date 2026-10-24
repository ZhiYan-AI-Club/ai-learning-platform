#!/usr/bin/env node
/**
 * 把"环境变量里的钥匙"搬进 `data/platform/llm-keys.json`（2026-10-25 加）。
 *
 * 为什么需要它：他 2026-10-25 定「三把 Agnes 钥匙都写进钥匙文件」。
 * 而第三把（平台从 2026-10-04 就在用的那把）**一直是 `/etc/ai-platform.env` 里的
 * `AGNES_API_KEY`** —— 那台机器上的值我没见过，也不该让它出现在聊天记录/日志里。
 * 所以做成工具：**在服务器上跑一次**，让钥匙自己从环境搬进文件，全程不打印内容。
 *
 * 用法（服务器上，aiplatform 身份）：
 *   node tools/pool-move-env-key.mjs agnes          # 看要做什么 + 真做
 *   node tools/pool-move-env-key.mjs agnes --dry-run # 只看，不动文件
 *   node tools/pool-move-env-key.mjs agnes-2        # 换一条通道搬
 *
 * 它做三件事：
 *   ① 从 `process.env[apiKeyEnv]` 或 `/etc/ai-platform.env` 里取出这条通道的钥匙；
 *   ② 写进钥匙文件（600），键名用通道的 `keyId || id`（和 `keySourceOf` 的查找顺序一致）；
 *   ③ 打印**指纹**（sha256 前 12 位）和长度，让你能和别处对得上，**不打印钥匙本身**。
 *
 * ⚠️ 搬过去之后环境变量**不会**被删：要不要删是运维决定（删之前先确认文件已写好）。
 *    这条通道的 `keysFromFile: true` 会让"文件优先"，所以即使环境变量还在，用的也是文件里那把。
 * ⚠️ 写完不用重启：钥匙文件每次请求现读（见 keySourceOf）。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DEFAULT_POOL, loadPool } from "../server/llm-gateway.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const KEYS = path.join(ROOT, "data", "platform", "llm-keys.json");
const ENV_FILE = "/etc/ai-platform.env";

const [channelId, ...flags] = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");

if (!channelId) {
  console.log("用法：node tools/pool-move-env-key.mjs <通道id> [--dry-run]");
  console.log("可选通道：\n  " + DEFAULT_POOL.channels.filter((c) => c.id.startsWith("agnes")).map((c) => c.id).join(", "));
  process.exit(2);
}

const pool = loadPool(ROOT);
const ch = pool.channels.find((c) => c.id === channelId);
if (!ch) {
  console.log("⛔ 不认识的通道：" + channelId);
  process.exit(2);
}

/** 读钥匙：先看进程环境，再看 /etc/ai-platform.env（服务器上那个文件） */
function readEnvKey(name) {
  if (process.env[name]) return { value: String(process.env[name]).trim(), where: "进程环境变量" };
  try {
    const txt = fs.readFileSync(ENV_FILE, "utf8");
    for (const line of txt.split("\n")) {
      const m = new RegExp("^\\s*(?:export\\s+)?" + name + "\\s*=\\s*(.*)$").exec(line);
      if (m) {
        const v = m[1].trim().replace(/^['"]|['"]$/g, "");
        if (v) return { value: v, where: ENV_FILE };
      }
    }
  } catch { /* 文件不存在/没权限：走下面的"找不到"分支 */ }
  return null;
}

const fp = (v) => createHash("sha256").update(v).digest("hex").slice(0, 12);
const keyName = ch.keyId != null ? ch.keyId : ch.id;

const found = readEnvKey(ch.apiKeyEnv);
if (!found) {
  console.log("⛔ 没找到这条通道的钥匙：环境变量 " + ch.apiKeyEnv + "（进程环境与 " + ENV_FILE + " 里都没有）");
  console.log("   如果它本来就在钥匙文件里，用这个看现在是什么状态：node tools/pool-key.mjs");
  process.exit(1);
}

let keys = {};
try { keys = JSON.parse(fs.readFileSync(KEYS, "utf8")) || {}; } catch { keys = {}; }
const before = keys[keyName];

console.log("通道          : " + ch.id + "（" + (ch.label || "") + "）");
console.log("环境变量      : " + ch.apiKeyEnv + "（来源：" + found.where + "）");
console.log("写进文件的位置: " + KEYS + " → \"" + keyName + "\"");
console.log("钥匙指纹      : " + fp(found.value) + "（长度 " + found.value.length + "，内容不打印）");
if (before) {
  const same = Array.isArray(before) ? before.length === 1 && before[0] === found.value : before === found.value;
  console.log("文件里已有    : 是" + (same ? "（和这次要写的一样）" : "（**不一样**，会被覆盖）") +
    (!same && !Array.isArray(before) ? "，旧指纹 " + fp(String(before)) : ""));
}

if (dryRun) {
  console.log("\n--dry-run：什么都没改。");
  process.exit(0);
}

keys[keyName] = found.value;
fs.mkdirSync(path.dirname(KEYS), { recursive: true });
fs.writeFileSync(KEYS, JSON.stringify(keys, null, 2), { mode: 0o600 });
try { fs.chmodSync(KEYS, 0o600); } catch {}

console.log("\n✅ 已写入（文件权限 600，不进 git）。");
console.log("   · 不用重启：钥匙文件每次请求现读。");
console.log("   · 这条通道的 keysFromFile=" + (ch.keysFromFile === true) + "，所以**文件里的说了算**" +
  (ch.keysFromFile === true ? "（环境变量里那份已经不参与）" : "（⚠️ 这条没开 keysFromFile，环境变量仍会盖住文件）"));
console.log("   · 想确认线上真的在用这把：node tools/pool-key.mjs  然后看 /v1/pool 的通道状态。");
