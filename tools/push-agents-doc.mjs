/**
 * 把平台身份说明书（packages/platform-agents/AGENTS.md）推给**已经在跑**的工作台实例。
 *
 * 为什么需要它：说明书只在实例**启动时**由平台写入（server/instances.mjs 的 seedAgentsDoc）。
 * 平台刚升级、而同学的工作台还开着的时候，他的 AI 看到的仍是旧版 —— 要么等下次开工作台，
 * 要么跑这个脚本立刻推过去。
 *
 * 规矩和 seedAgentsDoc 完全一致（别搞两套判断）：
 *   · 文件里有 `platform-agents v<N>` 标记 → 平台写的，可以覆盖成最新
 *   · 没有标记                        → 同学自己改过，绝不碰
 *
 * 为什么写成独立脚本而不是 ssh 一行命令：内容里全是 `$`、反斜杠、正则 ——
 * 塞进远程 shell 字符串必然被展开或转义错层（已经栽过两次，见 doc/工程经验-全文-20261002.md §30）。
 *
 * 用法：node tools/push-agents-doc.mjs [平台根目录，默认本脚本的上级目录]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const src = path.join(root, "packages", "platform-agents", "AGENTS.md");
const instances = path.join(root, "data", "instances");

if (!fs.existsSync(src)) { console.error("找不到 " + src); process.exit(2); }
const want = fs.readFileSync(src, "utf8");
const version = (want.match(/platform-agents v\d+/) ?? ["?"])[0];

const updated = [], already = [], skipped = [], missing = [];
for (const user of fs.existsSync(instances) ? fs.readdirSync(instances) : []) {
  if (!fs.statSync(path.join(instances, user)).isDirectory()) continue;   // running.json 这类文件跳过
  const file = path.join(instances, user, "dsh-home", "AGENTS.md");
  if (!fs.existsSync(file)) { missing.push(user); continue; }
  const cur = fs.readFileSync(file, "utf8");
  if (cur.includes(version)) { already.push(user); continue; }
  if (!/platform-agents v\d+/.test(cur)) { skipped.push(user); continue; }   // 同学自己改过
  const st = fs.statSync(file);
  fs.writeFileSync(file, want);
  try { fs.chownSync(file, st.uid, st.gid); } catch {}                      // 保持原属主，别留 root 文件
  updated.push(user);
}
console.log("说明书版本：" + version);
console.log("已更新：" + (updated.join(", ") || "（无）"));
console.log("本来最新：" + (already.join(", ") || "（无）"));
console.log("同学自己改过、跳过：" + (skipped.join(", ") || "（无）"));
if (missing.length) console.log("还没建过实例：" + missing.join(", "));
