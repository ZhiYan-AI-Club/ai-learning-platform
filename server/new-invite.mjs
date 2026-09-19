// 生成 / 查看邀请码
//   node server/new-invite.mjs            生成 1 个
//   node server/new-invite.mjs --count 5  生成 5 个
//   node server/new-invite.mjs --list     看已有哪些、谁用了
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadInvites, saveInvites, newCode } from "./invites.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILE = path.join(ROOT, "data", "platform", "invites.json");
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };

const data = loadInvites(FILE);

if (args.includes("--list")) {
  if (!data.codes.length) {
    console.log("还没有邀请码。跑：node server/new-invite.mjs");
    process.exit(0);
  }
  console.log("共 " + data.codes.length + " 个邀请码：");
  for (const c of data.codes) {
    const st = c.usedBy ? "已用（" + c.usedBy + "）" : "可用";
    console.log("  " + c.code + "   " + st + "   " + c.createdAt.slice(0, 10));
  }
  process.exit(0);
}

const count = Math.max(1, Math.min(50, Number(arg("--count", 1)) || 1));
const made = [];
for (let i = 0; i < count; i++) {
  const code = newCode();
  data.codes.push({ code, createdAt: new Date().toISOString(), usedBy: null, usedAt: null });
  made.push(code);
}
saveInvites(FILE, data);

console.log("生成 " + count + " 个邀请码，发给要注册的同学：");
for (const c of made) console.log("  " + c);
console.log("");
console.log("注册时填：用户名 + 密码 + 邀请码");
console.log("存于 " + FILE);
