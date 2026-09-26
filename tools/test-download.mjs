// 打包下载的自检脚本 —— 不需要起服务、不需要浏览器，一个命令验完核心行为。
//   node tools/test-download.mjs
// 为什么要有它：zip 是二进制格式，写错了肉眼看不出来（"文件下下来了"不等于"能解开、里面是对的"）。
// 这里用 node:zlib 解不出 zip，所以自己**读回**中央目录 + CRC 校验，等价于解压软件的 testzip。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildZip, collectEntries, crc32, contentDisposition, zipName, safeZipBase } from "../server/workspace-download.mjs";

let pass = 0, fail = 0;
const ok = (cond, label, extra = "") => { if (cond) { pass++; console.log("  ✔ " + label); } else { fail++; console.log("  ✘ " + label + (extra ? "  ← " + extra : "")); } };

// ── 造一棵真树 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dl-test-"));
const ws = path.join(tmp, "workspace");
fs.mkdirSync(path.join(ws, "海龟汤", "img"), { recursive: true });
fs.mkdirSync(path.join(ws, "空文件夹"), { recursive: true });
const files = {
  "海龟汤/index.html": "<!doctype html><h1>汤</h1>",
  "海龟汤/style.css": "body{color:red}",
  "海龟汤/img/汤.png": "PNGBYTES",
  "readme.md": "# 说明",
  ".secret": "不该进包",
};
for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(ws, rel), text);
try { fs.symlinkSync("/etc/passwd", path.join(ws, "海龟汤", "evil.txt")); } catch {}

console.log("\n【1】路径规范化 / 防穿越");
ok(safeZipBase("海龟汤")?.join("/") === "海龟汤", "普通中文路径原样通过");
ok(safeZipBase("海龟汤/")?.join("/") === "海龟汤", "末尾斜杠被容忍");
ok(safeZipBase("../etc/passwd") === null, "../ 被拒绝");
ok(safeZipBase("a/../../b") === null, "中间夹 .. 被拒绝");
ok(safeZipBase("")?.length === 0, "空路径 = 整个工作区");

console.log("\n【2】收集：白名单 / 软链接 / 空目录");
const whole = collectEntries({ base: ws });
const names = whole.entries.map((e) => e.name);
ok(names.some((n) => n.endsWith("readme.md")), "普通文件进包");
ok(!names.some((n) => n.includes(".secret")), "隐藏文件不进包");
ok(!names.some((n) => n.includes("evil.txt")), "软链接不进包（防「指向外面把别人文件打包走」）");
ok(names.includes("我的文件/空文件夹/"), "空文件夹保留");
const folder = collectEntries({ base: ws, segs: ["海龟汤"] });
ok(folder.entries.every((e) => e.name.startsWith("海龟汤")), "只打包指定的那个文件夹");
ok(folder.entries.every((e) => !e.name.includes("readme")), "指定文件夹时不夹带外面的文件");

console.log("\n【3】上限：超了要「明确拒绝」，不能撑爆内存");
const big = collectEntries({ base: ws, maxTotal: 10 });
ok(big.truncated === true, "超过体积上限会置 truncated（路由据此回 413）");
const many = collectEntries({ base: ws, maxEntries: 2 });
ok(many.truncated === true, "超过数量上限会置 truncated");
const missing = collectEntries({ base: ws, segs: ["没有这个"] });
ok(Boolean(missing.error), "路径不存在时给 error 而不是空包");

console.log("\n【4】zip 结构：能被解压软件认出来");
const zip = buildZip(whole.entries);
const rd = readZip(zip);
ok(rd.ok, "中央目录自洽、每条 CRC 与内容对得上", rd.why);
ok(rd.utf8Flags === rd.count, "所有条目都置了 UTF-8 标志位（Windows 解压不乱码）");
ok(rd.count === whole.entries.length, "EOCD 里的条目数与实际一致");
ok(rd.dirFlagged > 0, "目录条目带目录属性（解压时会被建成文件夹）");
const round = rd.entries.filter((e) => !e.isDir).every((e) => e.data.equals(fs.readFileSync(path.join(ws, e.name.replace(/^我的文件\//, "")))));
ok(round, "每个文件逐字节与磁盘一致（store 模式不压缩，不该有任何变形）");

console.log("\n【5】下载文件名头");
const cd = contentDisposition("海龟汤-20260927.zip");
ok(cd.includes("filename*=UTF-8''%E6%B5%B7%E9%BE%9F%E6%B1%A4"), "中文名走 filename*（现代浏览器才认得）");
ok(/filename="[\x20-\x7e]*"/.test(cd), "同时给了纯 ASCII 的 filename 兜底");
ok(!/[\r\n]/.test(contentDisposition('a\r\nX-Evil: 1')), "文件名里的换行被清掉（防响应头注入）");
ok(zipName("海龟汤", new Date(2026, 8, 27, 21, 30)) === "海龟汤-20260927-2130.zip", "下载文件名格式");
// a/b:c*?"<>| → 6 个非法字符各换成一个 _（"a_b_c" 后面 6 个下划线）
ok(zipName('a/b:c*?"<>|', new Date(2026, 8, 27, 1, 2)) === "a_b_c______-20260927-0102.zip", "文件名里的非法字符被换掉");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("\n" + (fail ? "❌ " : "✅ ") + pass + " 项通过、" + fail + " 项失败\n");
process.exit(fail ? 1 : 0);

// ── 一个够用的 zip 读回器：解析 EOCD → 中央目录 → 逐条取本地记录、校验 CRC ──
function readZip(buf) {
  const why = [];
  const eocdAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocdAt < 0) return { ok: false, why: "找不到 EOCD" };
  const count = buf.readUInt16LE(eocdAt + 10);
  const cdSize = buf.readUInt32LE(eocdAt + 12);
  const cdAt = buf.readUInt32LE(eocdAt + 16);
  if (cdAt + cdSize !== eocdAt) why.push("中央目录长度与 EOCD 对不上");
  const entries = [];
  let p = cdAt, utf8Flags = 0, dirFlagged = 0;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) { why.push("第 " + i + " 条中央目录签名不对"); break; }
    const flags = buf.readUInt16LE(p + 8);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const attrs = buf.readUInt32LE(p + 38);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    if (flags & 0x0800) utf8Flags++;
    if (attrs & 0x10) dirFlagged++;
    // 从本地记录取真数据
    if (buf.readUInt32LE(lho) !== 0x04034b50) why.push(name + " 本地记录签名不对");
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    const dataAt = lho + 30 + lnlen + lelen;
    const data = buf.subarray(dataAt, dataAt + size);
    if (crc32(data) !== crc) why.push(name + " 的 CRC 对不上（内容坏了）");
    entries.push({ name, data, isDir: name.endsWith("/") });
    p += 46 + nlen + elen + clen;
  }
  return { ok: why.length === 0, why: why.join("；"), count, entries, utf8Flags, dirFlagged };
}
