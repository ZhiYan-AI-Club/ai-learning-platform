// 把「我的文件」里的一个文件夹（或一个文件）打包成一个 zip 给学生下载 —— 2026-09-27 加。
//
// 为什么要它：学生在工作台里做出来的东西（网页、笔记、图片）现在只能一个一个点「下载」，
// 一个多文件项目要下十几遍，还容易漏。做完的东西要能**整个带走**（拿回家、交作业、发给别人）。
//
// 为什么自己手写 zip（不用 npm 库、不调系统 zip 命令）：
//   ① 平台后端是**零依赖**的（deploy 只带源码，服务器上没有 node_modules，见 server/ws-compress.mjs 的注释）；
//   ② 系统 zip/unzip 不一定有，macOS 与 Linux 行为也不一样 —— 打包这种事不该赌环境。
//   zip 的「store 模式」（不压缩、只装箱）写起来很短，而且很适合我们这两类内容：
//   学生的项目里最重的是 png/jpg/mp4 这类**已经压过**的二进制，再压一遍几乎不省字节，只白烧 CPU。
//   代价是 zip 会比压缩版大一些；换来的是"放什么进去、出来就是什么"，一眼可验。
//
// 结构：
//   buildZip(entries)   纯函数：entries → zip 字节（不认识文件系统，方便单测）
//   collectEntries(...) 把工作区里的一棵子树读成 entries（钉死在白名单 + 体积/数量上限内）
import fs from "node:fs";
import path from "node:path";

// ── 边界（学生几百 MB 的视频不能把服务器内存吃光）──
export const MAX_ENTRIES = 2000;                 // 最多这么多条（文件 + 文件夹）
export const MAX_TOTAL = 200 * 1024 * 1024;      // 合计不超过 200MB
const BLOCK = 512;

/** 把 Date 变成 zip 的 DOS 时间（本地时区，学生解出来看到的时间就是自己电脑上的） */
function dosDateTime(d) {
  const y = d.getFullYear();
  if (y < 1980 || y > 2107) return { time: 0, date: 0x2821 };   // 1980-01-01 00:00:00
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2)),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * 纯函数：一组条目 → 一个 zip 的 Buffer。
 * @param {{name:string, dir?:boolean, data?:Buffer, mtime?:number|Date}[]} entries
 */
export function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    // 中文文件名必须是 UTF-8 字节；同时置「语言编码」标志位（bit 11），
    // 否则 Windows 解压出来是乱码（2026-09-27 特意查过 APPNOTE 4.6.9）。
    const nameBuf = Buffer.from(String(e.name).replace(/\\/g, "/"), "utf8");
    const data = e.dir ? Buffer.alloc(0) : Buffer.from(e.data ?? []);
    const { time, date } = dosDateTime(e.mtime instanceof Date ? e.mtime : new Date(e.mtime ?? Date.now()));
    const method = 0;                                  // 0 = store（原样装进去）
    const crc = e.dir ? 0 : crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);                        // version needed
    local.writeUInt16LE(0x0800, 6);                    // flags：UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);              // 压缩后（store = 原样）
    local.writeUInt32LE(data.length, 22);              // 压缩前
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, data);

    central.push({ nameBuf, method, time, date, crc, size: data.length, offset, isDir: Boolean(e.dir) });
    offset += local.length + nameBuf.length + data.length;
  }

  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);                            // version made by
    h.writeUInt16LE(20, 6);                            // version needed
    h.writeUInt16LE(0x0800, 8);
    h.writeUInt16LE(c.method, 10);
    h.writeUInt16LE(c.time, 12);
    h.writeUInt16LE(c.date, 14);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(c.size, 20);
    h.writeUInt32LE(c.size, 24);
    h.writeUInt16LE(c.nameBuf.length, 28);
    h.writeUInt16LE(0, 30);                            // extra
    h.writeUInt16LE(0, 32);                            // comment
    h.writeUInt16LE(0, 34);                            // disk
    h.writeUInt16LE(0, 36);                            // internal attrs
    // 外部属性：低字节放 DOS 属性（目录 = 0x10），高 16 位放 unix 权限 0755/0644
    h.writeUInt32LE(c.isDir ? 0x41ed0010 : 0x81a40000, 38);
    h.writeUInt32LE(c.offset, 42);
    parts.push(h, c.nameBuf);
    offset += h.length + c.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  parts.push(eocd);
  return Buffer.concat(parts);
}

// ── CRC-32（zip 每条记录都要）──
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 把 rel（工作区相对路径，可能为空 = 整个工作区）规范化成 zip 里的前缀，并做安全校验 */
export function safeZipBase(rel) {
  const segs = String(rel ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (segs.some((s) => s === "..")) return null;
  return segs;
}

/**
 * 读一棵子树（**符号链接一律跳过**：工作区里放个指向外面的链接就能把别人的文件打包走）。
 * @returns {{entries:Array, bytes:number, skipped:Array<string>, truncated:boolean, error?:string}}
 */
export function collectEntries({ base, segs = [], maxEntries = MAX_ENTRIES, maxTotal = MAX_TOTAL }) {
  const entries = [];
  const skipped = [];
  let bytes = 0;
  let truncated = false;

  const walk = (full, zipPath, depth) => {
    if (truncated) return;
    let st;
    try { st = fs.lstatSync(full); } catch { skipped.push(zipPath + "（读不到）"); return; }
    if (st.isSymbolicLink()) { skipped.push(zipPath + "（快捷方式/软链接，跳过）"); return; }
    if (st.isDirectory()) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      entries.push({ name: zipPath + "/", dir: true, mtime: st.mtimeMs });
      if (depth <= 0) return;
      let names;
      try { names = fs.readdirSync(full); } catch { return; }
      for (const n of names.sort()) {
        if (n.startsWith(".")) continue;                       // 隐藏文件不进包（和"我的文件"列表同规矩）
        walk(path.join(full, n), zipPath + "/" + n, depth - 1);
      }
      return;
    }
    if (!st.isFile()) { skipped.push(zipPath + "（不是普通文件）"); return; }
    if (entries.length >= maxEntries || bytes + st.size > maxTotal) { truncated = true; return; }
    entries.push({ name: zipPath, dir: false, data: fs.readFileSync(full), mtime: st.mtimeMs });
    bytes += st.size;
  };

  // 打包根：给空 segs 时用工作区自己的名字当顶层目录，解出来不会是一地散文件
  const rootFull = path.join(base, ...segs);
  let rootSt;
  try { rootSt = fs.lstatSync(rootFull); } catch { return { entries, bytes, skipped, truncated, error: "找不到这个文件" }; }
  if (rootSt.isSymbolicLink()) return { entries, bytes, skipped, truncated, error: "这是个软链接，不能打包" };
  const rootName = segs.length ? path.basename(segs[segs.length - 1]) : "我的文件";
  if (rootSt.isDirectory()) walk(rootFull, rootName, 8);
  else {
    if (rootSt.size > maxTotal) return { entries, bytes, skipped, truncated: true, error: "文件太大（超过 " + Math.round(maxTotal / 1048576) + "MB）" };
    entries.push({ name: rootName, dir: false, data: fs.readFileSync(rootFull), mtime: rootSt.mtimeMs });
    bytes += rootSt.size;
  }
  return { entries, bytes, skipped, truncated };
}

/** 下载文件名：ASCII 回退 + RFC 5987 的 filename*，中文名在 Chrome/Edge/Safari 上都能正确落盘 */
export function contentDisposition(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "download";
  return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name);
}

/** 好看的文件名：项目名-20260927-2130.zip */
export function zipName(base, date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = "" + date.getFullYear() + p(date.getMonth() + 1) + p(date.getDate()) + "-" + p(date.getHours()) + p(date.getMinutes());
  const clean = String(base).replace(/[\/\\:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 60) || "我的文件";
  return clean + "-" + stamp + ".zip";
}
