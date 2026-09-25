#!/usr/bin/env node
// 按"内容锚点"改文件的工具 —— 专治一类反复出现的失误：
//   我凭记忆/凭猜写 old_string（缩进数错、行号过期、文件被别的东西改过）→ edit 报 not found / 改错地方。
// 这个工具自己读文件、按内容找位置，**不接受行号、不接受缩进**，找不到或有歧义就拒绝动手。
//
// 用法：
//   node tools/edit-lines.mjs <文件> sub "<旧的>" "<新的>"                 行内子串替换（全部）
//   node tools/edit-lines.mjs <文件> block "<起>" "<止>" [--with 内容文件]  删掉/替换一段（含两端）
//   node tools/edit-lines.mjs <文件> after "<锚点>" "<新内容>"              在锚点行后面插入
//   node tools/edit-lines.mjs <文件> before "<锚点>" "<新内容>"             在锚点行前面插入
// 任何模式都可以加 --dry 只看不写。
import fs from "node:fs";

const [file, mode, ...rest] = process.argv.slice(2);
const dry = rest.includes("--dry");
const args = rest.filter((x) => x !== "--dry");
const withIdx = args.indexOf("--with");
const withFile = withIdx >= 0 ? args[withIdx + 1] : null;
// 只有真的给了 --with 才过滤掉它；否则 i !== withIdx+1 会把第一个位置参数也吃掉
const pos = withIdx >= 0 ? args.filter((_, i) => i !== withIdx && i !== withIdx + 1) : args;

if (!file || !mode) {
  console.error(fs.readFileSync(new URL(import.meta.url)).toString().split("\n").slice(2, 14).join("\n"));
  process.exit(2);
}

// 关键：每次自己读，绝不用记忆里的内容
const src = fs.readFileSync(file, "utf8");
const lines = src.split("\n");
let out = src;
const hits = (s, needle) => s.split(needle).length - 1;

if (mode === "sub") {
  const [a, b] = pos;
  if (!a || b === undefined) { console.error("sub 需要：<旧的> <新的>"); process.exit(2); }
  const n = hits(out, a);
  if (!n) { console.error("❌ 没找到这段文字（文件已变？）：" + a.slice(0, 60)); process.exit(1); }
  out = out.split(a).join(b);
  console.log("✅ 替换 " + n + " 处: " + a.slice(0, 50) + " → " + b.slice(0, 50));
} else if (mode === "block") {
  const [from, to] = pos;
  const i = lines.findIndex((l) => l.includes(from));
  const j = lines.findIndex((l) => l.includes(to));
  if (i < 0) { console.error("❌ 找不到起始锚点：" + from); process.exit(1); }
  if (j < 0) { console.error("❌ 找不到结束锚点：" + to); process.exit(1); }
  if (j < i) { console.error("❌ 结束锚点在起始锚点之前（顺序反了？）"); process.exit(1); }
  const removed = lines.slice(i, j + 1);
  const replacement = withFile ? fs.readFileSync(withFile, "utf8").replace(/\n$/, "").split("\n") : [];
  console.log("删除 " + removed.length + " 行（" + (i + 1) + "~" + (j + 1) + "）：");
  removed.slice(0, 4).forEach((l) => console.log("   - " + l.trim().slice(0, 80)));
  if (removed.length > 4) console.log("   - …（还有 " + (removed.length - 4) + " 行）");
  if (replacement.length) {
    console.log("换成 " + replacement.length + " 行：");
    replacement.slice(0, 4).forEach((l) => console.log("   + " + l.trim().slice(0, 80)));
  }
  out = lines.slice(0, i).concat(replacement, lines.slice(j + 1)).join("\n");
} else if (mode === "after" || mode === "before") {
  const [anchor, text] = pos;
  const idx = [];
  lines.forEach((l, k) => { if (l.includes(anchor)) idx.push(k); });
  if (!idx.length) { console.error("❌ 找不到锚点：" + anchor); process.exit(1); }
  if (idx.length > 1) { console.error("❌ 锚点出现 " + idx.length + " 次，会改错地方，请写得更具体：" + anchor); process.exit(1); }
  const at = mode === "after" ? idx[0] + 1 : idx[0];
  const add = String(text).split("\n");
  console.log("✅ 在 " + (at + 1) + " 行" + (mode === "after" ? "后" : "前") + "插入 " + add.length + " 行");
  out = lines.slice(0, at).concat(add, lines.slice(at)).join("\n");
} else {
  console.error("不认识的模式：" + mode);
  process.exit(2);
}

if (dry) { console.log("（--dry：没有写盘）"); process.exit(0); }
fs.writeFileSync(file, out);
console.log("已写回 " + file + "（" + src.split("\n").length + " → " + out.split("\n").length + " 行）");
