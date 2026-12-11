/**
 * 社群（项目广场）· 服务端
 *
 * 设计见 doc/社群功能-方案.md。这一层只干服务端的事：
 *   · 发布 = 把工作区里的一个项目（文件夹或单个文件）**复制一份快照**到 data/community/projects/<id>/v<N>/
 *   · 更新**由作者决定**：每推一版留一份，保留最近 MAX_VERSIONS 版；回滚 = 又推一版（历史不丢）
 *   · 点赞 / 留言 / 浏览按项目 id 存；存档按 <id>/<账号>.json（≤1MB）与 shared.json
 *   · /p/<id> 是"壳"（沙箱 iframe + 存档桥）；/p/<id>/<文件> 是快照文件（挡穿越 + CSP 双保险）
 *
 * 为什么快照而不是引用工作区：工作区是作者的草稿，随时在改；广场上给人看的那份必须冻住。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
// 有人给作品留言 → 通知作者（2026-10-10 加）。
// 为什么：广场早就有留言和点赞了，但**作者不知道** —— 别人留言了，作者不主动回来就永远看不到。
// 这是"平台留不住人"最直接的一条：互动发生了却不通知，等于没有互动。
import { pushNotify } from "./notify.mjs";
import { loadUsers } from "./auth.mjs";
// 「问AI」的浏览器实现（和服务端那一半共用一份）—— 见 server/ask-ai.mjs 顶部
import { ASK_AI_CLIENT_JS } from "./ask-ai.mjs";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;     // 单个文件 ≤ 20MB
// ⚠️ 20MB 是**按字符数**算的（copySnapshot 累加的是 fs 的 size，不是 bufferLength），不是磁盘占用。
// 多字节中文比磁盘多 1/3 左右。2026-11-29 实锤：同样的目录发布成功，但磁盘实际 26MB。
// 更大的东西（3D 引擎导出 100MB+）走 /g/ 独立托管，别指望这条路上调额度过关。
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;    // 一个静态项目快照 ≤ 20MB（代码体量上限，2026-10-11 从 4MB 提到 20MB）
export const MAX_FILES = 150;                        // 文件数上限
export const MAX_VERSIONS = 10;                      // 保留最近 10 版
export const MAX_SAVE_BYTES = 1024 * 1024;           // 单份存档 ≤ 1MB（2026-10-12 从 64KB 提；不设 512MB：请求体全量读进内存 + 每次读都 JSON.parse，会 OOM，大容量走 v2 项目存储）
export const MAX_NOTE_BYTES = 200 * 1024;            // 笔记正文上限
export const MAX_BODY_BYTES = 512 * 1024;            // 请求体上限
export const MAX_TITLE = 40, MAX_DESC = 90, MAX_COMMENT = 500;

// ── 项目存储（v2，2026-10-11）───────────────────────────────────────────────
// 为什么单开一段：广场项目以前只能"发一份快照 + 存一份小存档（1MB）"。
// v2 让项目能长期攒东西（AI 的跨会话记忆、上传的素材、服务型项目的 SQLite），
// 这些都落在**服务器磁盘**上，所以必须一开始就有账本和配额。
// 口径（2026-10-11 定，用户拍的）：**按账号算总账**（同一个人的所有项目合起来），
// 申请要**提交管理员审核**，批的是"这个账号的总额度"；配额内 AI 自由读写，不逐次批。
// 平台硬上限 2026-10-12 从 200MB 提到 512MB（应「存档/存储 512MB」诉求）。
export const DEFAULT_STORAGE_BYTES = 20 * 1024 * 1024;   // 每个账号白送 20MB
export const MAX_STORAGE_BYTES = 512 * 1024 * 1024;      // 单人硬上限 512MB（快照 + 存档 + 存储）
export const MAX_MEMORY_FILE_BYTES = 256 * 1024;         // 单个存储文件 ≤ 256KB（文本/小素材）
export const MAX_STORAGE_REQ_BYTES = 512 * 1024 * 1024;  // 单条申请不能超过硬上限
export const MAX_MEMORY_MB = 1024;                       // 动态项目运行内存硬上限：单人 1GB
// ── 访客上传（v2，2026-10-11）────────────────────────────────────────────
// 项目在 project.json 的 need 里写 "upload" 才能收文件；传上来的东西算**作者**的磁盘额度。
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;         // 单次上传 ≤ 4MB
export const MAX_UPLOADS = 50;                           // 一个项目最多收 50 个文件
/** 只收这些扩展名 —— **故意不收 html/svg**（同源发出去等于给学生一个 XSS 入口）*/
export const UPLOAD_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico",
  "mp4", "webm", "mov", "mp3", "wav", "ogg", "pdf", "txt", "md", "csv", "json", "zip"]);

// ── 作品读「打开它的人」的工作区（v2，2026-10-11）──────────────────────────
// 访客自己决定把工作区里的哪个**文件夹**开放给这个作品；平台在中间代理读。
// **只在内存里、不落盘**：作品开着时靠心跳续期，关掉后很快作废 —— 即"每次用完都要重新授权"。
export const MAX_WF_BYTES = 4 * 1024 * 1024;             // 单次读一个文件 ≤ 4MB
/* 授权有效期：**不按时间过期**（2026-11-08 改）。
   原来是 90 秒没心跳就作废 —— 浏览器把后台标签的定时器节流后心跳会迟到，
   写入变成 403，而作品只在控制台 warn 一句，界面上看着"聊了半天，文件夹里什么都没有"（他的数据差点因此丢了）。
   现在只有三种情况会让授权失效：他自己点「收回」、重新选文件夹、平台服务重启（授权只存内存不落盘）。 */
export const GRANT_TTL_MS = 0;                           // 0 = 不按时间过期
// ── 作品**写**访客的工作区（2026-11-07）──────────────────────────────────
// 写比读危险一档，所以口径先定死：**只新建、绝不覆盖；只能落在访客选的那个文件夹里**。
// 一次授权内还有数量/总量上限 —— 不能让它把人家的工作区塞满。
export const MAX_WF_WRITE_BYTES = 4 * 1024 * 1024;       // 单个写入文件 ≤ 4MB（和访客上传同口径）
export const MAX_WF_FILES = 20;                          // 一次授权内最多新建 20 个文件
export const MAX_WF_TOTAL = 8 * 1024 * 1024;             // 一次授权内总字节 ≤ 8MB
export const MAX_WF_BODY = 6 * 1024 * 1024;              // 写请求体上限（base64 比原文大 1/3）
/** 写进别人工作区时**一律不收**的扩展名：可执行/脚本类，落地就是一个后门 */
export const WF_DENY_EXT = new Set(["exe", "dll", "so", "dylib", "bat", "cmd", "ps1", "sh", "command",
  "app", "jar", "scr", "msi", "pkg", "dmg", "lnk", "vbs", "reg"]);

// ── 项目「说明书」project.json（方案 §4.7）────────────────────────────────
// 项目要什么能力，只有写它的 AI / 作者知道 —— 让他们在项目文件夹里写一份 project.json，
// 发布时平台读它。**它是申请，不是授权**：这里只做白名单过滤 + 文件存在性校验，
// 给不给、给多少还要按配额和审批来（`ai` / `upload` / `service` 这些重能力尤其）。
// ⚠️ workspace / workspace:write 必须在这里 —— 漏了会被 readManifest **静默过滤掉**，
// 于是文档让学生写、发布后却永远拿不到能力（2026-11-07 查出来并修）。
export const NEED_WHITELIST = new Set(["save:user", "save:shared", "memory", "upload", "ai", "service",
  "workspace", "workspace:write",
  "camera", "mic", "geo", "notify", "fullscreen", "clipboard", "realtime", "device"]);
export const MAX_TAGS = 6, MAX_TAG_LEN = 12;

// ── 「AI 能力」试点开关（2026-10-11）──────────────────────────────────────
// 广场作品的 `问AI()` 走**平台额度**（平台买单），所以先只对**管理员账号**开：
// 花费、并发、被滥用三条都得先盯一轮，确认了再放开。
// 放开时：把这个判断收掉（或改成"所有账号"），其余代码一个字不用动。
export const AI_PILOT_ADMINS_ONLY = true;

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v"]);
const MD_EXT = new Set(["md", "markdown"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".dsh", "dist", "build", ".venv", "__pycache__", ".cache"]);
/** 认"这个项目用没用存档 API"（只在广场上做展示用） */
const SAVE_RE = /存档\s*\.\s*写|存档\s*\.\s*读/;
const SHARED_RE = /公共\s*\.\s*写|公共\s*\.\s*读/;
const COVER_NAMES = ["cover.png", "cover.jpg", "cover.jpeg", "cover.webp", "cover.svg", "cover.avif",
                     "封面.png", "封面.jpg", "封面.jpeg", "封面.webp"];

function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(s);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { resolve({ tooBig: true, text: "" }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve({ tooBig: false, text: Buffer.concat(chunks).toString("utf8") }));
  });
}

/** 读**二进制**请求体（访客上传用；readBody 会把字节当 utf8 解坏）*/
function readRawBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { resolve({ tooBig: true, buf: Buffer.alloc(0) }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve({ tooBig: false, buf: Buffer.concat(chunks) }));
    req.on("error", () => resolve({ tooBig: false, buf: Buffer.alloc(0) }));
  });
}

/**
 * 上传文件名：只留一个安全的基名 + 认白名单里的扩展名。
 * **不收 html/svg** —— 上传的文件是同源发出去的，允许它们等于给平台开 XSS 口子。
 */
function safeUploadName(name) {
  const base = path.basename(String(name ?? "file")).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 80);
  const ext = path.extname(base).slice(1).toLowerCase();
  if (!UPLOAD_EXT.has(ext)) return null;
  return base || null;
}

const clampText = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, n);

/** 给人看的字节数（只用在小提示里，不参与计算）*/
const fmtBytes = (n) => n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + "MB"
  : n >= 1024 ? Math.round(n / 1024) + "KB" : n + "B";

/** 路径钉在一个根目录里：越界、隐藏文件、软链接外逃一律拒绝 */
function pinInside(base, rel) {
  const segs = String(rel ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (!segs.length) return null;
  if (segs.some((s) => s.startsWith("."))) return null;
  const full = path.resolve(base, segs.join("/"));
  const back = path.relative(base, full);
  if (back.startsWith("..") || path.isAbsolute(back)) return null;
  let realBase;
  try { realBase = fs.realpathSync(base); } catch { return full; }
  let real;
  try { real = fs.realpathSync(full); } catch { return full; }
  const rback = path.relative(realBase, real);
  if (rback && (rback.startsWith("..") || path.isAbsolute(rback))) return null;
  return real;
}

/** 按"怎么用"分类型：run 能用 / read 能读 / view 能看 */
export function typeOfEntry(entry) {
  const ext = path.extname(entry).slice(1).toLowerCase();
  if (MD_EXT.has(ext)) return "read";
  if (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)) return "view";
  return "run";
}

/** 挑入口：index.html > 第一个 .html > 第一个 .md > 第一个图/视频 */
export function pickEntry(names) {
  const lower = names.map((n) => n.toLowerCase());
  const at = (pred) => { const i = lower.findIndex(pred); return i < 0 ? null : names[i]; };
  return (
    at((n) => n === "index.html") ??
    at((n) => n.endsWith(".html") || n.endsWith(".htm")) ??
    at((n) => n.endsWith(".md") || n.endsWith(".markdown")) ??
    at((n) => IMAGE_EXT.has(path.extname(n).slice(1)) || VIDEO_EXT.has(path.extname(n).slice(1))) ??
    names[0] ?? null
  );
}

export function pickCover(names) {
  for (const want of COVER_NAMES) {
    const hit = names.find((n) => n.toLowerCase() === want);
    if (hit) return hit;
  }
  return null;
}

export function createCommunity({ root, workspaceDirOf, injectStorageShim, safeWorkspacePath, askAi }) {
  // 数据目录：默认 data/community，可用环境变量指到别处（测试要隔离，运维也可能要搬盘）
  const DATA = process.env.AI_PLATFORM_COMMUNITY_DIR || path.join(root, "data", "community");
  const PROJECTS = path.join(DATA, "projects");
  const SAVES = path.join(DATA, "saves");
  const STORAGE = path.join(DATA, "storage");            // v2：项目长期存储（每个项目一个目录）
  const UPLOADS = path.join(DATA, "uploads");            // v2：访客上传（每个项目一个目录）
  const DB_FILE = path.join(DATA, "db.json");
  for (const d of [DATA, PROJECTS, SAVES, STORAGE, UPLOADS]) fs.mkdirSync(d, { recursive: true });

  // ── 数据 ────────────────────────────────────────────────────────────────
  function loadDb() {
    try {
      const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      return { seq: db.seq ?? 0, projects: Array.isArray(db.projects) ? db.projects : [],
               comments: Array.isArray(db.comments) ? db.comments : [],
               // v2 存储：管理员批过的额度（绝对值，按账号）+ 申请单
               storageGrants: db.storageGrants && typeof db.storageGrants === "object" ? db.storageGrants : {},
               storageReqs: Array.isArray(db.storageReqs) ? db.storageReqs : [] };
    } catch { return { seq: 0, projects: [], comments: [], storageGrants: {}, storageReqs: [] }; }
  }
  let db = loadDb();
  function saveDb() {
    const tmp = DB_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);            // 原子替换：崩在中间也不会留半个 json
  }
  const versionDir = (id, v) => path.join(PROJECTS, id, "v" + v);
  const projectOf = (id) => db.projects.find((p) => p.id === id) ?? null;
  const isAdmin = (me) => me?.role === "admin";
  // 能不能看到这个项目：公开的都行；下架的 / 私人的只有作者和管理员能看（两处都走它，别再各写一遍）
  const canSee = (me, p) => (!p.hidden && !p.private) || isAdmin(me) || p.author === me?.username;

  // ── 快照 ────────────────────────────────────────────────────────────────
  /** 把 src（文件或文件夹）复制成 dest；返回 {files, bytes, entry, type, cover} */
  function copySnapshot(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    let bytes = 0, count = 0;
    const top = [];
    const walk = (from, to, depth) => {
      for (const name of fs.readdirSync(from)) {
        if (name.startsWith(".")) continue;
        const full = path.join(from, name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;                       // 软链接一律不进快照
        if (st.isDirectory()) {
          if (SKIP_DIRS.has(name) || depth > 6) continue;
          fs.mkdirSync(path.join(to, name), { recursive: true });
          walk(full, path.join(to, name), depth + 1);
          continue;
        }
        if (!st.isFile()) continue;
        if (st.size > MAX_FILE_BYTES) throw new Error("`" + name + "` 太大了（单个文件上限 20MB）");
        if (++count > MAX_FILES) throw new Error("文件太多了（上限 " + MAX_FILES + " 个）");
        bytes += st.size;
        if (bytes > MAX_TOTAL_BYTES) throw new Error("整个项目太大了（静态项目上限 20MB）");
        fs.copyFileSync(full, path.join(to, name));
        if (depth === 0) top.push(name);
      }
    };
    const st = fs.statSync(src);
    if (st.isFile()) {
      if (st.size > MAX_FILE_BYTES) throw new Error("文件太大了（单个文件上限 20MB）");
      const base = path.basename(src);
      fs.copyFileSync(src, path.join(dest, base));
      bytes = st.size; count = 1; top.push(base);
    } else {
      walk(src, dest, 0);
    }
    if (!count) throw new Error("这个项目里没有能发布的内容");
    const entry = pickEntry(top);
    return { files: count, bytes, entry, type: typeOfEntry(entry), cover: pickCover(top), uses: scanUses(dest),
      manifest: readManifest(dest) };
  }

  /** 复制"一组散文件"（工作区里同名开头的项目）：保留相对路径，一起进快照 */
  function copyPaths(resolved, dest) {
    fs.mkdirSync(dest, { recursive: true });
    let bytes = 0, count = 0;
    const top = new Set();
    for (const item of resolved) {
      const { full, rel } = item;
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      if (st.size > MAX_FILE_BYTES) throw new Error("`" + path.basename(full) + "` 太大了（单个文件上限 20MB）");
      if (++count > MAX_FILES) throw new Error("文件太多了（上限 " + MAX_FILES + " 个）");
      bytes += st.size;
      if (bytes > MAX_TOTAL_BYTES) throw new Error("整个项目太大了（静态项目上限 20MB）");
      const out = path.join(dest, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.copyFileSync(full, out);
      top.add(rel);
    }
    if (!count) throw new Error("这些文件都不在");
    const names = [...top];
    const entry = names.find((n) => /(^|\/)index\.html?$/i.test(n)) ?? pickEntry(names);
    return { files: count, bytes, entry, type: typeOfEntry(entry), cover: pickCover(names), uses: scanUses(dest),
      manifest: readManifest(dest) };
  }

  /**
   * 扫一眼快照里的文本文件，看这个项目用没用平台给的存档 API。
   * 只用来在广场上"看得见"（作者写没写、别人玩会不会记住进度），不参与任何权限判断。
   */
  function scanUses(dir) {
    const uses = { save: false, shared: false, localStorage: false };
    const seen = (text) => {
      if (SAVE_RE.test(text)) uses.save = true;
      if (SHARED_RE.test(text)) uses.shared = true;
      if (/localStorage/.test(text)) uses.localStorage = true;
    };
    const walk = (d, depth) => {
      for (const name of fs.readdirSync(d)) {
        const full = path.join(d, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) { if (depth < 5) walk(full, depth + 1); continue; }
        if (st.size > 512 * 1024) continue;
        const ext = path.extname(name).slice(1).toLowerCase();
        if (!["html", "htm", "js", "mjs", "md", "txt", "json"].includes(ext)) continue;
        try { seen(fs.readFileSync(full, "utf8")); } catch {}
      }
    };
    try { walk(dir, 0); } catch {}
    return uses;
  }

  /**
   * 读项目里的说明书 project.json（方案 §4.7）。
   * 只认白名单里的能力；`need` 乱填**不报错、直接丢掉** —— 说明书是申请，不是授权。
   * 解析不了就返回 null：**没有说明书 = 按最小能力给**，不是发布失败（它是加分项，不是门槛）。
   */
  function readManifest(dir) {
    let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")); } catch { return null; }
    if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    const need = Array.isArray(j.need)
      ? [...new Set(j.need.map((x) => String(x)).filter((x) => NEED_WHITELIST.has(x)))] : [];
    const mode = String(j.mode ?? "");                 // 简写：展示 / 记录 / 存档
    if (mode === "记录" && !need.includes("save:shared")) need.push("save:shared");
    if (mode === "存档" && !need.includes("save:user")) need.push("save:user");
    const tags = Array.isArray(j.tags)
      ? [...new Set(j.tags.map((x) => clampText(x, MAX_TAG_LEN)).filter(Boolean))].slice(0, MAX_TAGS) : [];
    return {
      title: clampText(j.title, MAX_TITLE), desc: clampText(j.desc, MAX_DESC),
      entry: clampText(j.entry, 160), cover: clampText(j.cover, 160),
      type: ["run", "read", "view"].includes(j.type) ? j.type : undefined,
      need, tags, notes: clampText(j.notes, 300),
    };
  }

  /** 落一版：v<N> 目录 + db 里的 history；超上限就删最老的 */
  function pushVersion(p, meta, note, by) {
    const v = p.version + 1;
    let info;
    try {
      info = meta.sourcePaths
        ? copyPaths(meta.sourcePaths, versionDir(p.id, v))
        : copySnapshot(meta.sourcePath, versionDir(p.id, v));
    } catch (e) {
      fs.rmSync(versionDir(p.id, v), { recursive: true, force: true });
      throw e;
    }
    p.version = v;
    p.entry = info.entry; p.type = meta.type || info.type; p.cover = info.cover; p.uses = info.uses;
    p.files = info.files; p.bytes = info.bytes;
    // ── 说明书（§4.7）：有就以它为准，但**文件必须真的在**（写了不存在的入口 = 把项目发坏）──
    const man = info.manifest;
    if (man) {
      const vdir = versionDir(p.id, v);
      if (man.entry && fs.existsSync(path.join(vdir, man.entry))) {
        p.entry = man.entry;
        p.type = meta.type || man.type || typeOfEntry(man.entry);
      } else if (!meta.type && man.type) p.type = man.type;
      if (man.cover && fs.existsSync(path.join(vdir, man.cover))) p.cover = man.cover;
      p.need = man.need; p.tags = man.tags; p.notes = man.notes || p.notes || "";
      // 说明书的 desc：**人没填**时跟着 project.json 走（2026-11-07 修）。
      // 之前更新版本只换 need/tags，desc 永远停在第一版那句 —— 用户看到卡片写着旧文案。
      // title 刻意不动：p.title 是"同作者 + 同名 = 同一个作品"的识别键，一改版本链就断。
      if (!clampText(meta.desc, MAX_DESC) && man.desc) p.desc = man.desc;
    } else {
      p.need = p.need ?? []; p.tags = p.tags ?? [];
    }
    p.updatedAt = Date.now();
    p.history = [{ v, at: p.updatedAt, files: info.files, bytes: info.bytes, note: clampText(note, 60) || "更新", by }, ...(p.history ?? [])];
    // 清掉超出上限的老版本（磁盘不会自动回收，得看得见、管得住）
    for (const h of p.history.slice(MAX_VERSIONS)) {
      fs.rmSync(versionDir(p.id, h.v), { recursive: true, force: true });
    }
    p.history = p.history.slice(0, MAX_VERSIONS);
    return p;
  }

  // ── 存档 ────────────────────────────────────────────────────────────────
  const saveFile = (id, who) => path.join(SAVES, id, (who || "shared") + ".json");
  function readSave(id, who) {
    try { return JSON.parse(fs.readFileSync(saveFile(id, who), "utf8")); } catch { return {}; }
  }
  function writeSave(id, who, data) {
    const text = JSON.stringify(data ?? {});
    if (Buffer.byteLength(text) > MAX_SAVE_BYTES) throw new Error("存档太大了（上限 " + fmtBytes(MAX_SAVE_BYTES) + "）");
    const f = saveFile(id, who);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    return Buffer.byteLength(text);
  }
  function savesUsageBytes() {
    let total = 0;
    const each = [];
    for (const id of fs.existsSync(SAVES) ? fs.readdirSync(SAVES) : []) {
      let n = 0;
      const dir = path.join(SAVES, id);
      try { for (const f of fs.readdirSync(dir)) n += fs.statSync(path.join(dir, f)).size; } catch {}
      total += n; each.push({ id, bytes: n });
    }
    return { total, each };
  }

  /** 管理员账号（申请单要通知他们，不然没人知道有活干了）*/
  const USERS_FILE = path.join(root, "data", "platform", "users.json");
  function adminNames() {
    try { return loadUsers(USERS_FILE).users.filter((u) => u.role === "admin").map((u) => u.username); }
    catch { return []; }
  }

  // ── 项目存储（v2）：账本 ────────────────────────────────────────────────
  const storageDir = (id) => path.join(STORAGE, id);
  const uploadsDir = (id) => path.join(UPLOADS, id);

  /** 一个目录的字节数（递归；读不到的当 0，不让一次权限问题把账算崩）*/
  function dirBytes(dir) {
    let n = 0;
    const walk = (d) => {
      for (const name of fs.existsSync(d) ? fs.readdirSync(d) : []) {
        const f = path.join(d, name);
        let st; try { st = fs.statSync(f); } catch { continue; }
        if (st.isDirectory()) walk(f); else n += st.size;
      }
    };
    walk(dir);
    return n;
  }

  /**
   * 一个账号的占用：**自己所有项目**的 全部版本快照 + 存档 + 项目存储 + 访客上传。
   * 口径和文档 §2 的「每人总占用 ≤ 200MB（含版本历史）」是同一条 —— 四样合起来算一笔账。
   * 注意是"按账号总账"（用户 2026-10-11 拍的），不是按项目分。
   */
  function usageOf(username) {
    const out = { snapshot: 0, saves: 0, storage: 0, uploads: 0 };
    for (const p of db.projects) {
      if (p.author !== username) continue;
      out.snapshot += dirBytes(path.join(PROJECTS, p.id));
      out.saves += dirBytes(path.join(SAVES, p.id));
      out.storage += dirBytes(storageDir(p.id));
      out.uploads += dirBytes(uploadsDir(p.id));
    }
    out.total = out.snapshot + out.saves + out.storage + out.uploads;
    return out;
  }

  /**
   * 管理员批过的额度。两种形态都要认（老数据是数字 = 磁盘字节；新数据是
   * `{ bytes, memoryMB }`）—— **静态项目给 20MB 代码体量、动态项目申请运行内存**，
   * 磁盘和内存是两笔账（见 §4.12）。
   */
  function grantOf(username) {
    const g = db.storageGrants?.[username];
    if (typeof g === "number" && g > 0) return { bytes: g, memoryMB: 0 };
    if (g && typeof g === "object") return { bytes: Number(g.bytes) || 0, memoryMB: Number(g.memoryMB) || 0 };
    return { bytes: 0, memoryMB: 0 };
  }

  /** 当前生效的**磁盘**额度：管理员批过的绝对值优先；没批过 = 白送的默认值 */
  function quotaOf(username) {
    const b = grantOf(username).bytes;
    return b > 0 ? Math.min(b, MAX_STORAGE_BYTES) : DEFAULT_STORAGE_BYTES;
  }

  /** 当前生效的**运行内存**额度（MB）：没批过 = 0（静态项目不需要它） */
  function memQuotaOf(username) {
    return Math.min(grantOf(username).memoryMB, MAX_MEMORY_MB);
  }

  /**
   * 按 id 或标题找项目 —— 工作台里的 AI 常常只知道标题，不知道 p-xxxx。
   * 标题只在**同一个账号内唯一**时才认（重名不猜，免得把记忆写到别人的项目里）。
   */
  function projectForStorage({ id, title }, me) {
    if (id) return projectOf(String(id));
    const t = clampText(title, MAX_TITLE);
    if (!t) return null;
    const hits = db.projects.filter((p) => p.author === me.username && p.title === t && !p.hidden);
    return hits.length === 1 ? hits[0] : null;
  }

  /** 列项目存储里的文件（相对路径 + 字节 + 修改时间），给 AI 和管理页看 */  function listStorage(id) {
    const base = storageDir(id);
    const out = [];
    const walk = (dir, prefix) => {
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const f = path.join(dir, name);
        let st; try { st = fs.statSync(f); } catch { continue; }
        if (st.isDirectory()) { walk(f, prefix + name + "/"); continue; }
        out.push({ path: prefix + name, bytes: st.size, at: st.mtimeMs });
      }
    };
    walk(base, "");
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  // ── 访客授权：作品读「打开它的人」自己的工作区（v2，2026-10-11）──────────
  // 谁能读什么，**由访客当场决定**：他选一个文件夹开放给这个作品，平台才代理读那几个文件。
  // 作品本身碰不到任何人的工作区；服务端只放行「这个人 + 这个作品 + 这个文件夹、只在授权期内」。
  // **只存内存、绝不落盘**：这是"一次一授权"，不是长期共享。关掉作品 → 心跳停 → 很快过期。
  // 2026-11-07 起同一条授权也管**写**：写只能在选中的文件夹里**新建**，不能覆盖已有文件。
  const grants = new Map();                     // key: 账号|作品id → { ws, path, dir, at, write, created, bytes }
  const grantKey = (user, id) => user + "|" + id;
  function wsGrantOf(user, id) {
    const g = grants.get(grantKey(user, id));
    if (!g) return null;
    if (GRANT_TTL_MS > 0 && Date.now() - g.at > GRANT_TTL_MS) { grants.delete(grantKey(user, id)); return null; }
    return g;
  }
  /** 心跳续期（作品开着时由壳页面定时打）—— 返回还在不在 */
  function touchGrant(user, id) {
    const g = wsGrantOf(user, id);
    if (g) g.at = Date.now();
    return g;
  }

  // ── 写工作区：路径/重名/审计（写是 2026-11-07 加的，读的四条边界原样保留）──
  const WRITES_LOG = path.join(DATA, "writes.jsonl");

  /** 写目标：只允许落在授权文件夹里；隐藏文件、AGENTS.md、可执行扩展名一律拒 */
  function wfWritePath(dir, rel) {
    const segs = String(rel ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
    if (!segs.length || segs.length > 8) return null;
    if (segs.some((s) => s.startsWith("."))) return null;          // .dsh / .git / 隐藏文件
    if (segs.some((s) => /^AGENTS\.md$/i.test(s))) return null;    // 写它能改 AI 的行为
    if (segs.some((s) => s.length > 60)) return null;              // 单段太长会 ENAMETOOLONG（中文 3 字节）
    const joined = segs.join("/");
    if (joined.length > 160) return null;
    if (/[\u0000-\u001f]/.test(joined)) return null;               // 控制字符：路径 API 会直接抛错
    const full = path.resolve(dir, joined);
    const back = path.relative(dir, full);
    if (!back || back.startsWith("..") || path.isAbsolute(back)) return null;
    // 父目录可能是软链接：找到最近的**已存在祖先**，realpath 必须还在授权目录里
    let probe = path.dirname(full);
    while (!fs.existsSync(probe)) { const up = path.dirname(probe); if (up === probe) break; probe = up; }
    let realBase, realProbe;
    try { realBase = fs.realpathSync(dir); realProbe = fs.realpathSync(probe); } catch { return null; }
    const rback = path.relative(realBase, realProbe);
    if (rback.startsWith("..") || path.isAbsolute(rback)) return null;
    return full;
  }

  /** 重名就加序号 —— **绝不覆盖**学生已有的文件（和「带走」的 uniqueDirName 同一条规矩）*/
  function uniqueWfName(full) {
    if (!fs.existsSync(full)) return full;
    const ext = path.extname(full), base = full.slice(0, full.length - ext.length);
    for (let i = 2; i < 100; i++) { const f = base + " (" + i + ")" + ext; if (!fs.existsSync(f)) return f; }
    return null;
  }

  /**
   * 这个作品以前是不是往「同一个授权文件夹里的同一个相对路径」写过？
   * 覆盖只认这个 —— 依据是 append-only 的 writes.jsonl（2026-11-08 起带 dir 字段）。
   *
   * 为什么需要覆盖：作品要"一条会话一个文件、每次打开读回来"，只新建的话每次保存都会
   * 多出一份 `会话.json (2)`，读的人永远猜不到哪份新。**但规矩没放松**：学生的文件、
   * 别的作品写的文件，一律不许覆盖；只许覆盖"本作品本账号在同一个文件夹里写过的"。
   * ⚠️ 必须同时比 dir：学生在 A 文件夹写过同名文件，不能拿它当通行证去覆盖 B 文件夹里
   *    学生自己的同名文件（那正是"绝不覆盖"这条红线要防的事）。
   */
  function wfWroteBefore(user, projectId, dirRel, relPath) {
    try {
      for (const line of fs.readFileSync(WRITES_LOG, "utf8").split("\n")) {
        if (!line) continue;
        let r; try { r = JSON.parse(line); } catch { continue; }
        if (r.by === user && r.project === projectId && r.path === relPath &&
            String(r.dir ?? "") === String(dirRel ?? "")) return true;
      }
    } catch {}
    return false;
  }

  /** 列一层目录（2026-11-08 加）：作品要"每次打开直接读授权文件夹里的会话文件"，
      而平台原来只有「按路径读单文件」，没有列目录 —— 读的人只能硬编码文件名。
      边界和读一样：只在授权文件夹里、只列一层、隐藏文件和 AGENTS.md 不列、最多 500 条。 */
  function wfListOneLevel(dir) {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    const out = [];
    for (const d of ents) {
      if (d.name.startsWith(".")) continue;
      if (/^AGENTS\.md$/i.test(d.name)) continue;
      const fp = path.join(dir, d.name);
      let s; try { s = fs.statSync(fp); } catch { continue; }
      out.push({ name: d.name, full: fp, dir: s.isDirectory(), bytes: s.isDirectory() ? 0 : s.size, mtime: s.mtimeMs });
      if (out.length >= 500) break;
    }
    return out;
  }


  // ── 带走：把广场上的作品复制进自己的工作区（2026-09-27 加）──────────────
  // 这是"广场 → 工作区"之间唯一的一条**写**通道：以前只能自己发布，现在能把别人的作品搬回家改。
  // **有意留痕迹**（他明确要的"会留下痕迹"），三处：
  //   ① 搬回去的文件夹里带一份「来源.md」——带走的人自己知道这是从哪来的；
  //   ② 平台侧一条 append-only 的 imports.jsonl —— 作品被下架了，痕迹也还在；
  //   ③ 原作品上记一笔 —— 广场显示"被带走 N 次"，名单只有原作者和管理员看得到。
  // 隐私边界：**次数公开、名单受限**。不带 IP、不带改了什么（那是人家自己电脑上的事）。
  const IMPORTS_LOG = path.join(DATA, "imports.jsonl");
  const MAX_IMPORTS = 200;                                  // 只留最近 200 条，别把 db 撑大

  /** 目标文件夹名：用作品名；重名就加序号（**绝不覆盖**学生已有的东西）*/
  function uniqueDirName(ws, title) {
    const base = String(title).replace(/[\/\\:*?"<>|]/g, "_").replace(/^\.+/, "").trim().slice(0, 40) || "广场项目";
    let name = base, i = 2;
    while (fs.existsSync(path.join(ws, name))) name = base + "-" + i++;
    return name;
  }

  /** 把快照目录整棵复制过去（隐藏文件、软链接一律不进，和快照同规矩）*/
  function copyTree(from, to) {
    let files = 0, bytes = 0;
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (name.startsWith(".")) continue;
      const src = path.join(from, name), dst = path.join(to, name);
      const st = fs.lstatSync(src);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { const r = copyTree(src, dst); files += r.files; bytes += r.bytes; continue; }
      if (!st.isFile()) continue;
      fs.copyFileSync(src, dst); files++; bytes += st.size;
    }
    return { files, bytes };
  }

  /** 「来源.md」：人话版出处说明，放在带回的文件夹里 */
  function sourceNote(me, p, dir) {
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    const at = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    return [
      "# 来源",
      "",
      "这份东西是**从项目广场带回来的**，不是你从零做的。",
      "",
      "- 原作品：" + p.title,
      "- 原作者：" + (p.authorName ?? p.author),
      "- 版本：v" + p.version,
      "- 原地址：/p/" + p.id,
      "- 带回时间：" + at,
      "- 带回来的人：" + (me.displayName ?? me.username),
      "",
      "带回来之后它就是你自己的了，随便改（这个文件夹叫 `" + dir + "`，改名字也不影响）。",
      "",
      "说清楚一件事：平台留了记录，**原作者那边能看到这个作品被带走了几次**——",
      "看不到你改了什么，也看不到你电脑上的东西。",
      "",
    ].join("\n");
  }

  /** 真正干活：复制 + 写来源 + 记两条痕迹 */
  function importToWorkspace(me, p) {
    const ws = workspaceDirOf(me);
    fs.mkdirSync(ws, { recursive: true });
    const dir = uniqueDirName(ws, p.title);
    const dest = path.join(ws, dir);
    // 目标必须钉在自己工作区内（dir 是我们自己拼的，这一步是双保险）
    const back = path.relative(path.resolve(ws), path.resolve(dest));
    if (back.startsWith("..") || path.isAbsolute(back)) throw new Error("路径不合法");
    const { files, bytes } = copyTree(versionDir(p.id, p.version), dest);
    if (!files) throw new Error("这个项目里没有能带走的文件");
    fs.writeFileSync(path.join(dest, "来源.md"), sourceNote(me, p, dir), "utf8");

    // 痕迹 ②：append-only；作品下架了，这条也还在
    const rec = { at: Date.now(), by: me.username, byName: me.displayName ?? me.username,
      project: p.id, title: p.title, author: p.author, v: p.version, dir, files: files + 1, bytes };
    try { fs.appendFileSync(IMPORTS_LOG, JSON.stringify(rec) + "\n"); } catch {}
    // 痕迹 ③：挂在作品上
    p.imports = [{ by: me.username, name: rec.byName, at: rec.at, v: p.version },
      ...(p.imports ?? [])].slice(0, MAX_IMPORTS);
    saveDb();
    return { dir, files: files + 1, bytes };
  }

  // ── 对外的视图 ──────────────────────────────────────────────────────────
  const coverUrl = (p) => (p.cover ? "/p/" + p.id + "/" + encodeURI(p.cover) : null);
  function cardOf(p) {
    return { id: p.id, title: p.title, desc: p.desc, type: p.type, author: p.author, uses: p.uses ?? null,
             need: p.need ?? [], tags: p.tags ?? [], notes: p.notes ?? "",
             authorName: p.authorName ?? p.author, cover: coverUrl(p), version: p.version,
             publishedAt: p.publishedAt, updatedAt: p.updatedAt, views: p.views, likes: p.likes.length,
             comments: db.comments.filter((c) => c.project === p.id && !c.hidden).length,
             imports: (p.imports ?? []).length,          // 被带走几次（次数公开）
             files: p.files, bytes: p.bytes, hidden: !!p.hidden, private: !!p.private };
  }
  function visible(me) {
    return db.projects.filter((p) => canSee(me, p));
  }

  // ── 壳页面：/p/<id> ─────────────────────────────────────────────────────
  function shellHtml(req, me, p, embed) {
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const fileUrl = (rel) => "/p/" + p.id + "/" + String(rel).split("/").map(encodeURIComponent).join("/");
    const entryUrl = fileUrl(p.entry);
    const save = readSave(p.id, me.username);
    const isAuthor = p.author === me.username;
    const wsOn = (p.need ?? []).includes("workspace") || (p.need ?? []).includes("workspace:write");
    const wsWrite = (p.need ?? []).includes("workspace:write");   // 只有申请了写，才给 工作区.写()
    let stage;
    if (p.type === "read" && MD_EXT.has(path.extname(p.entry).slice(1).toLowerCase())) {
      stage = '<div class="reader" id="reader">正在排版…</div>' +
        '<script src="/vendor/marked.umd.js"><\/script><script src="/vendor/purify.min.js"><\/script>' +
        '<script>fetch(' + JSON.stringify(entryUrl) + ').then(r=>r.text()).then(t=>{' +
        'document.getElementById("reader").innerHTML=DOMPurify.sanitize(marked.parse(t));});<\/script>';
    } else if (p.type === "view" && IMAGE_EXT.has(path.extname(p.entry).slice(1).toLowerCase())) {
      stage = '<div class="viewwrap"><img alt="" src="' + entryUrl + '"></div>';
    } else if (p.type === "view" && VIDEO_EXT.has(path.extname(p.entry).slice(1).toLowerCase())) {
      stage = '<div class="viewwrap"><video controls playsinline src="' + entryUrl + '"></video></div>';
    } else {
      // 能用的项目：沙箱里跑，不给 allow-same-origin（碰不到平台登录态）
      // 3D 作品（Godot / Unity 导出）第一下点击就要锁定鼠标，没这个权限主角没法转身；
      // 读档、切全屏、下载也都要各自的标志。沙箱标志里**没有 allow-fullscreen 这一项**（屏幕方向才没有），
      // 全屏本来就被浏览器放行 —— 写进去只会让 Chrome 报「无效的 sandbox 标志」，别加。
      stage = '<iframe class="frame" id="frame" sandbox="allow-scripts allow-same-origin allow-popups allow-forms ' +
        'allow-modals allow-pointer-lock allow-downloads" ' +
        'referrerpolicy="no-referrer" src="' + entryUrl + '"></iframe>';
    }
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.title)} · 广场</title>
<link rel="stylesheet" href="/theme.css">
<link rel="stylesheet" href="/workspace-write.css">
<style>
  /* 全部走设计系统令牌，见 web/theme.css */
  *{box-sizing:border-box}
  body{margin:0;background:var(--pui-bg);color:var(--pui-ink);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
  .bar{display:flex;align-items:center;gap:12px;padding:11px 16px;border-bottom:1px solid var(--pui-line);background:var(--pui-card)}
  .bar .t{font-weight:600;font-size:15px}
  .bar .sp{flex:1}
  .bar a,.bar button{font:inherit;font-size:13px;color:var(--pui-ink-2);background:transparent;
    border:1px solid var(--pui-line-strong);border-radius:9px;padding:6px 12px;text-decoration:none;cursor:pointer}
  /* 手机顶栏：标题会被挤到换行、按钮里的字也会折成两行（实测 390px）—— 收紧间距、禁止折行 */
  @media (max-width:520px){
    .bar{padding:8px 10px;gap:8px;flex-wrap:nowrap}
    .bar .t{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .bar .cap{display:none}
    .bar .sp{flex:1 1 auto}
    .bar a,.bar button{font-size:12px;padding:5px 9px;white-space:nowrap;flex:0 0 auto}
  }
  .frame{width:100%;height:calc(100vh - 49px);border:0;background:var(--pui-bg);display:block;touch-action:manipulation}
  body.embed .frame{height:100vh}
  /* 作品页用 flex 撑满：顶栏高度会随屏幕/按钮变（手机上 55px，不是 49），
     写死 calc(100vh - 49px) 会让作品底部多出几像素、整页能滚动（2026-11-08 手机实测 6px）。
     只对"iframe 作品"生效，read/view 那两种不动。 */
  body:has(> .frame){display:flex;flex-direction:column;height:100dvh;overflow:hidden}
  body:has(> .frame) .frame{flex:1;min-height:0;height:auto}
  .viewwrap{display:flex;align-items:center;justify-content:center;min-height:calc(100vh - 49px);background:var(--pui-bg-raised);padding:18px}
  body.embed .viewwrap{min-height:100vh}
  .viewwrap img,.viewwrap video{max-width:100%;max-height:calc(100vh - 90px);border-radius:12px;display:block}
  .reader{max-width:68ch;margin:0 auto;padding:26px 20px 70px;font-size:16px;line-height:1.85}
  .reader h1{font-size:24px}.reader h2{font-size:19px;margin-top:1.5em;padding-bottom:.25em;border-bottom:1px solid var(--pui-line)}
  .reader code{background:var(--pui-code);border:1px solid var(--pui-line);border-radius:5px;padding:1px 5px;font-size:13.5px}
  .reader pre{background:var(--pui-code);border:1px solid var(--pui-line);border-radius:10px;padding:13px 15px;overflow:auto}
  .reader pre code{border:0;background:transparent;padding:0}
  .reader blockquote{margin:1em 0;padding-left:14px;border-left:3px solid var(--pui-accent);color:var(--pui-ink-2)}
  .reader table{border-collapse:collapse;width:100%;font-size:14.5px}
  .reader th,.reader td{border:1px solid var(--pui-line);padding:6px 10px;text-align:left}
  .reader img{max-width:100%;border-radius:10px}
  .cap{color:var(--pui-caption);font-size:12.5px}
</style></head><body class="${embed ? "embed" : ""}">
${embed ? "" : `<div class="bar">
  <span class="t">${esc(p.title)}</span>
  <span class="cap">${esc(p.authorName ?? p.author)} · v${p.version}</span>
  <span class="sp"></span>
  ${wsOn ? '<button id="wsBarMini" class="ws-mini" type="button" title="查看 / 收回工作区授权" style="display:none">已授权</button>' : ""}
  ${isAuthor ? '<a href="/community.html#' + p.id + '">我发布的</a>' : ""}
  ${isAuthor ? "" : '<button id="take">复制到我的平台</button>'}
  <a href="/community.html">← 回广场</a>
</div>`}
${stage}
<div id="wsPick" class="ws-modal" role="dialog" aria-modal="true" aria-labelledby="wsTitle">
  <div class="ws-card">
    <div class="ws-head">
      <span class="ws-ico" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/><path d="M9 13h6M12.5 10.5 15 13l-2.5 2.5"/></svg></span>
      <div>
        <div class="ws-title" id="wsTitle">开放你的工作区</div>
        <div class="ws-sub">《${esc(p.title)}》想用你工作区里的文件</div>
      </div>
      <button class="ws-x" id="wsClose" type="button" aria-label="关闭">×</button>
    </div>
    <div class="ws-perms">
      <span class="ws-chip">可读</span>
      ${wsWrite ? '<span class="ws-chip write" id="wsChipWrite">可新建文件</span>' : ""}
    </div>
    <div class="ws-tip" id="wsTip"></div>
    ${wsWrite ? '<div class="ws-mkdir">' +
      '<input id="wsNewName" type="text" maxlength="40" placeholder="新建一个文件夹，比如：学习助手">' +
      '<button class="ws-btn" id="wsNewBtn" type="button">新建</button>' +
      '</div>' : ""}
    <div class="ws-list" id="wsList"></div>
    ${wsWrite ? '<label class="ws-write" id="wsWriteRow">' +
      '<span class="ws-switch"><input type="checkbox" id="wsWrite" checked><span class="ws-knob"></span></span>' +
      '<span class="ws-write-txt"><b>允许它新建文件</b><small>只新建、不覆盖；最多 20 个 / 8MB；随时可撤销</small></span>' +
      '</label>' : ""}
    <div class="ws-foot">
      <span class="ws-note">一直有效，点「收回」可随时取消</span>
      <button class="ws-btn" id="wsCancel" type="button">取消</button>
    </div>
  </div>
</div>
<div id="wsBar" class="ws-bar" role="status" aria-live="polite">
  <span class="ws-bar-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/><path d="m9 13 2 2 4-4"/></svg></span>
  <span class="ws-bar-main">
    <span class="ws-bar-k" id="wsBarText"></span>
    <span class="ws-bar-sub" id="wsBarSub"></span>
  </span>
  <button class="ws-bar-btn" id="wsUndo" type="button" style="display:none">撤销写入</button>
  <button class="ws-bar-btn" id="wsRevoke" type="button">收回</button>
  <button class="ws-bar-x" id="wsBarClose" type="button" title="收起" aria-label="收起">×</button>
</div>
<script>
// ── 存档桥：沙箱里的项目 postMessage 给这层，由平台替它存（见方案 §4.5）──
window.__SAVE__ = ${JSON.stringify(save)};
window.__SHARED__ = ${JSON.stringify(readSave(p.id, "shared"))};
(function () {
  var pending = {};
  window.addEventListener("message", function (e) {
    var f = document.getElementById("frame");
    if (!f || e.source !== f.contentWindow) return;      // 只认自己那个 iframe
    var m = e.data || {};
    // ── 访客上传：项目把文件字节 postMessage 上来，由**这层**（同源、带登录态）替它传 ──
    if (m.t === "projUpload") {
      fetch("/api/community/upload?id=" + encodeURIComponent(${JSON.stringify(p.id)}) +
        "&name=" + encodeURIComponent(String(m.name || "file")), {
        method: "POST", headers: { "content-type": "application/octet-stream" }, body: m.buf
      }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          f.contentWindow.postMessage({ t: "projUploadResult", rid: m.rid, ok: x.ok,
            url: x.j && x.j.url, bytes: x.j && x.j.bytes, error: x.j && x.j.error }, "*");
        })
        .catch(function (err) {
          f.contentWindow.postMessage({ t: "projUploadResult", rid: m.rid, ok: false,
            error: String((err && err.message) || err) }, "*");
        });
      return;
    }
    // ── 问AI：作品要平台模型时，由**这层**（同源、带登录态）替它调 ──
    // 参数**原样**转给服务端（2026-11-07：以前只挑 6 个字段，tools 全被丢掉，
    // 于是"接工具"这件事在广场里根本走不通）；身份和"记账给谁"仍由服务端决定。
    if (m.t === "projAsk") {
      var body = { id: ${JSON.stringify(p.id)} };
      var src = m.参数 && typeof m.参数 === "object" ? m.参数 : m;   // 老写法（参数摊平）也认
      for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
        if (k === "t" || k === "rid" || k === "id" || k === "工具") continue;
        body[k] = src[k];
      }
      if (m.工具) body.tool = m.工具;
      fetch("/api/community/ai", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          f.contentWindow.postMessage({ t: "projAskResult", rid: m.rid, ok: x.ok,
            value: x.j && x.j.result, error: x.j && x.j.error }, "*");
        })
        .catch(function (err) {
          f.contentWindow.postMessage({ t: "projAskResult", rid: m.rid, ok: false,
            error: String((err && err.message) || err) }, "*");
        });
      return;
    }
    if (m.t !== "projSave" || typeof m.k !== "string") return;
    var shared = m.scope === "shared";
    var box = shared ? window.__SHARED__ : window.__SAVE__;
    if (!box || typeof box !== "object") box = {};
    box[m.k] = m.v;
    if (shared) window.__SHARED__ = box; else window.__SAVE__ = box;
    var key = shared ? "shared" : "me";
    clearTimeout(pending[key]);
    pending[key] = setTimeout(function () {
      fetch("/api/community/save", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: ${JSON.stringify(p.id)}, shared: shared, data: box })
      }).catch(function () {});
    }, 120);                                              // 攒一下再发，别每写一个键就一个请求
  });
})();
// ── 「复制到我的平台」：把这份作品搬进自己的工作区（能随便改）──
// 和广场详情页那个按钮走同一个接口；先说清会留什么痕迹再动手。
(function () {
  var b = document.getElementById("take"); if (!b) return;
  b.onclick = async function () {
    if (!confirm("把《" + ${JSON.stringify(p.title)} + "》复制一份到你的平台里，之后随便你改。\\n\\n会留下记录：原作者能看到这个作品被带走了几次（看不到你改了什么）。\\n\\n继续？")) return;
    b.disabled = true; b.textContent = "正在搬…";
    try {
      var r = await fetch("/api/community/import", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: ${JSON.stringify(p.id)} }) });
      var j = await r.json();
      if (!r.ok) throw new Error(j.error || String(r.status));
      b.textContent = "搬好了";
      alert("搬好了：这份东西现在在你的「我的文件」里，名叫 " + j.dir + "，可以随便改。");
      location.href = "/files.html";
    } catch (e) { alert("没搬成：" + e.message); b.disabled = false; b.textContent = "复制到我的平台"; }
  };
})();
// ── 工作区桥：作品要读「打开它的人」的工作区文件时，由这层（同源、带登录态）替它去读 ──
// 授权由**打开作品的人当场决定**（选一个文件夹）；只存服务端内存，关掉作品后 90 秒作废。
// 所以作品自己碰不到任何人的工作区 —— 它只能请求，能读到什么由访问者点的那一下决定。
(function () {
  var pid = ${JSON.stringify(p.id)}, WSON = ${wsOn ? "true" : "false"}, WSWRITE = ${wsWrite ? "true" : "false"};
  if (!WSON) return;
  function reply(rid, ok, value, error) {
    var f = document.getElementById("frame");
    if (f && f.contentWindow) f.contentWindow.postMessage({ t: "projWsResult", rid: rid, ok: ok, value: value, error: error }, "*");
  }
  function closePick() { document.getElementById("wsPick").classList.remove("show"); }
  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var collapsed = false, _barTimer = 0;   // 访客点了「×」：条收起，改在壳顶栏留一个「已授权」小按钮（2026-11-08 他要求）
  function paint(g) {
    var bar = document.getElementById("wsBar"), txt = document.getElementById("wsBarText"),
        sub = document.getElementById("wsBarSub"), undo = document.getElementById("wsUndo"),
        mini = document.getElementById("wsBarMini");
    if (!bar) return;
    if (!g) { bar.classList.remove("show"); collapsed = false; if (mini) mini.style.display = "none"; return; }
    txt.textContent = "这个作品" + (g.write ? "能读写" : "能读") + "「" + g.path + "」";
    sub.textContent = g.write && g.written ? "已写入 " + g.written + " 个文件" : "一直有效，点「收回」可随时取消";
    undo.style.display = g.write && g.written ? "" : "none";
    if (mini) mini.style.display = collapsed ? "" : "none";   // 收起着就留着顶栏入口，没收起才收掉
    if (!collapsed) bar.classList.add("show");
    /* 手机上条会压住作品底部的输入框（他 2026-11-08 报的）：亮 2.5 秒让人看见，然后自动收起，
       顶栏留「已授权」入口，随时能叫回来。桌面不动。 */
    if (!collapsed && window.matchMedia && window.matchMedia("(max-width:520px)").matches) {
      clearTimeout(_barTimer);
      _barTimer = setTimeout(function () {
        collapsed = true; bar.classList.remove("show");
        if (mini) mini.style.display = "";
      }, 2500);
    }
  }
  /* 收起的「×」：条让开，不改作品本身的高度。
     （条固定在右下角会压住作品底部输入框/发送键；直接压缩作品会让整块布局变矮，他不接受 —— 2026-11-08） */
  (function () {
    var bar = document.getElementById("wsBar"), mini = document.getElementById("wsBarMini"),
        x = document.getElementById("wsBarClose");
    if (x && bar) x.onclick = function () {
      collapsed = true; bar.classList.remove("show");
      if (mini) mini.style.display = "";
    };
    if (mini) mini.onclick = function () {
      collapsed = false; mini.style.display = "none";
      if (bar) bar.classList.add("show");
    };
  })();
  function state() {
    return fetch("/api/community/grant?id=" + encodeURIComponent(pid))
      .then(function (r) { return r.json(); })
      .then(function (j) { paint(j.granted); return j.granted; })
      .catch(function () { return null; });   // 心跳失败不刷屏（下次再来）
  }
  function b64(buf) {
    var u = new Uint8Array(buf), s = "", n = 0x8000;
    for (var i = 0; i < u.length; i += n) s += String.fromCharCode.apply(null, u.subarray(i, i + n));
    return btoa(s);
  }
  var FOLDER_ICO = '<span class="ws-fico" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/></svg></span>';
  // 选中一个文件夹 = 授权（列表里点、或新建完自动调，两条路共用）
  function grant(rid, name, ws, btn) {
    var cb = document.getElementById("wsWrite");
    var allowWrite = WSWRITE && cb && cb.checked;
    if (btn) btn.disabled = true;                // 防连点：请求没回来又点一次
    return fetch("/api/community/grant", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: pid, path: name, ws: ws, write: allowWrite }) })
      .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
      .then(function (o) {
        closePick();
        if (!o.ok) return reply(rid, false, null, o.x.error);
        paint(o.x.granted);                        // 状态条立刻出现，访客看得见"开了什么"
        reply(rid, true, o.x.granted);
      })
      .catch(function (e) { closePick(); reply(rid, false, null, String(e.message || e)); });
  }
  function pick(rid, tip) {
    var box = document.getElementById("wsPick"), list = document.getElementById("wsList");
    document.getElementById("wsTip").textContent = tip || (WSWRITE
      ? "选一个文件夹开放给它。它只能在这个文件夹里新建文件，不会改动你已有的。"
      : "选一个文件夹开放给它。它只能读这个文件夹里的东西。");
    list.innerHTML = '<div class="ws-empty">读取你的工作区…</div>';
    box.classList.add("show");
    var cancel = function () { closePick(); reply(rid, false, null, "取消了"); };
    document.getElementById("wsCancel").onclick = cancel;
    document.getElementById("wsClose").onclick = cancel;
    fetch("/api/workspace/files").then(function (r) { return r.json(); }).then(function (j) {
      var dirs = (j.files || []).filter(function (x) { return x.dir; });
      if (!dirs.length) { list.innerHTML = '<div class="ws-empty">你的工作区里还没有文件夹。先去建一个再来。</div>'; return; }
      list.innerHTML = dirs.map(function (d, i) {
        return '<button class="ws-folder" data-i="' + i + '">' + FOLDER_ICO +
          '<span class="ws-fname">' + escHtml(d.name) +
          (d.wsTitle ? '<span class="ws-fws">（' + escHtml(d.wsTitle) + '）</span>' : "") +
          '</span><span class="ws-arrow" aria-hidden="true">›</span></button>';
      }).join("");
      list.querySelectorAll("button[data-i]").forEach(function (b) {
        b.onclick = function () { var d = dirs[Number(b.dataset.i)]; grant(rid, d.name, d.ws, b); };
      });
      // 新建文件夹（2026-11-08）：建完直接选中它 —— "新建 + 授权"一步到位
      var nb = document.getElementById("wsNewBtn"), ni = document.getElementById("wsNewName");
      if (nb && ni) {
        nb.onclick = function () {
          var name = String(ni.value || "").trim();
          if (!name) { ni.focus(); return; }
          var old = nb.textContent;
          nb.disabled = true; nb.textContent = "建…";
          fetch("/api/workspace/mkdir", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ path: name }) })
            .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
            .then(function (o) {
              nb.disabled = false; nb.textContent = old;
              if (!o.ok) { alert("建不了：" + (o.x.error || "未知原因")); return; }
              grant(rid, o.x.path || name, undefined, nb);
            })
            .catch(function (e) { nb.disabled = false; nb.textContent = old; alert("建不了：" + e.message); });
        };
        ni.onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); nb.onclick(); } };
      }
    }).catch(function (e) { list.innerHTML = '<div class="ws-empty">读取失败：' + escHtml(e.message) + "</div>"; });
  }
  // 关掉"可新建文件"时，权限标签跟着变灰 —— 别让人以为还能写
  var wsCb = document.getElementById("wsWrite");
  if (wsCb) wsCb.onchange = function () {
    var chip = document.getElementById("wsChipWrite");
    if (chip) chip.classList.toggle("off", !wsCb.checked);
  };
  window.addEventListener("message", function (e) {
    var f = document.getElementById("frame");
    if (!f || e.source !== f.contentWindow) return;
    var m = e.data || {};
    if (m.t === "projWsPick") return pick(m.rid, m.tip);
    if (m.t === "projWsState") {
      return fetch("/api/community/grant?id=" + encodeURIComponent(pid)).then(function (r) { return r.json(); })
        .then(function (j) { reply(m.rid, true, j.granted); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
    if (m.t === "projWsRevoke") {
      return fetch("/api/community/grant/revoke", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: pid }) }).then(function () { paint(null); reply(m.rid, true, null); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
    if (m.t === "projWsRead") {
      return fetch("/api/community/wf?id=" + encodeURIComponent(pid) + "&path=" + encodeURIComponent(String(m.path || "")))
        .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
        .then(function (o) { o.ok ? reply(m.rid, true, o.x) : reply(m.rid, false, null, o.x.error); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
    if (m.t === "projWsList") {
      return fetch("/api/community/wf/list?id=" + encodeURIComponent(pid) + "&path=" + encodeURIComponent(String(m.path || "")))
        .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
        .then(function (o) { o.ok ? reply(m.rid, true, o.x) : reply(m.rid, false, null, o.x.error); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
    // ── 写：字节/文本交到这里，由同源这层替作品落盘（服务端再校验路径/覆盖/上限）──
    if (m.t === "projWsWrite") {
      if (!WSWRITE) return reply(m.rid, false, null, "这个作品没有申请「写工作区」能力");
      var body = { id: pid, path: String(m.path || "") };
      if (m.overwrite === true) body.overwrite = true;
      if (m.buf) body.data = b64(m.buf); else body.text = String(m.text == null ? "" : m.text);
      return fetch("/api/community/wf", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body) })
        .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
        .then(function (o) { if (o.ok) { state(); reply(m.rid, true, o.x); }
          else reply(m.rid, false, null, o.x.error); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
    // ── 撤销：只删"这次授权内新建的"文件，别人已有的一个不碰 ──
    if (m.t === "projWsUndo") {
      return fetch("/api/community/wf/undo", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: pid }) })
        .then(function (r) { return r.json().then(function (x) { return { ok: r.ok, x: x }; }); })
        .then(function (o) { if (o.ok) { state(); reply(m.rid, true, o.x); }
          else reply(m.rid, false, null, o.x.error); })
        .catch(function (e2) { reply(m.rid, false, null, String(e2.message || e2)); });
    }
  });
  // 状态条上的两个按钮：撤销写入 / 收回授权（收回不删文件，只断权限）
  document.getElementById("wsUndo").onclick = function () {
    fetch("/api/community/wf/undo", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: pid }) }).then(state).catch(function () {});
  };
  document.getElementById("wsRevoke").onclick = function () {
    fetch("/api/community/grant/revoke", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: pid }) }).then(function () { paint(null); }).catch(function () {});
  };
  // 心跳：作品开着就每 30 秒续一次；关掉后没人续，90 秒自动作废（不是"离开页面"立刻失效）
  setInterval(state, 30000);
  state();
})();
<\/script>
</body></html>`;
  }

  /** 快照文件：挡穿越 + 按扩展名给类型 + 给 HTML 注入 shim/存档 + CSP 双保险 */
  function serveSnapshotFile(req, res, me, p, rel) {
    const dir = versionDir(p.id, p.version);
    const full = pinInside(dir, rel);
    if (!full) return json(res, 400, { error: "路径不合法" });
    let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
    if (st.isDirectory()) {
      const idx = path.join(full, "index.html");
      if (fs.existsSync(idx)) return serveSnapshotFile(req, res, me, p, path.join(rel, "index.html"));
      return json(res, 404, { error: "这里没有文件" });
    }
    const ext = path.extname(full).slice(1).toLowerCase();
    const MIME = { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
      md: "text/markdown; charset=utf-8", markdown: "text/markdown; charset=utf-8",
      css: "text/css; charset=utf-8", js: "application/javascript; charset=utf-8",
      mjs: "application/javascript; charset=utf-8", json: "application/json; charset=utf-8",
      svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
      webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp",
      mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", txt: "text/plain; charset=utf-8",
      woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf" };
    // ── 缓存（2026-09-26 夜加，性能优化）──
    // 原来一律 no-store：每次打开作品，图片/字体/JS/CSS 全部重下一遍
    //（学生那个作品有 300KB 的 index.html + 几 MB 立绘，来回改一次就重下一遍）。
    // 现在：**非 HTML 文件**（图片/字体/css/js/md/json）内容对谁都一样 → ETag（大小-修改时间）+ no-cache，
    //   没改动就 304 零字节；改过立刻拿新的（AI 刚改完点开一定是最新版）。
    // HTML 例外，仍然 no-store：它的响应体里**按人注入**了存档 API（injectSaveApi(html, p, me)），
    //   同一个网址对不同用户内容不同，缓存会串味 —— 这点小文件重下就重下吧。
    const isHtml = ext === "html" || ext === "htm";
    // HTML 的响应体按身份注入、响应头也跟着变（匿名版 CSP 不出 allow-popups）：
    // 爬虫先以匿名身份取过一次，浏览器再拿"匿名版"的 ETag 复核，就会 304 回一个弹不出窗的版本。
    // 所以 HTML 的 ETag 带上身份口径和 CSP 版本号（改了 CSP 务必 +1）。
    const htmlVariant = isHtml ? "g" + (me?.username ? "u" : "a") + "1" : "";
    const etag = '"' + htmlVariant + st.size.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"';
    if (!isHtml && req.headers["if-none-match"] === etag) {
      res.writeHead(304, { etag, "cache-control": "no-cache" });
      res.end();                      // ⚠️ 必须 end()：只 writeHead 不发 body，客户端会一直等到超时（nginx 504）
      return true;
    }
    const head = {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": isHtml ? "no-store" : "no-cache",
      ...(isHtml ? { etag } : { etag, "last-modified": new Date(st.mtimeMs).toUTCString() }),
      "x-content-type-options": "nosniff",
    };
    // ⚠️ 别加 Cross-Origin-Opener-Policy —— CSP 里写了 sandbox 的文档在 Chrome 里忽略 COOP，
    //    加了只会有控制台警告，拿不到跨源隔离
    if (isHtml || ext === "svg") {
      // 直接被打开也进不了平台上下文（沙箱 + 无同源 ⇒ 读不到任何 cookie）。
      // blob: / 'unsafe-eval' 是给**引擎类作品**的：Godot、Unity 这类导出脚本必须 eval，
      // 资源由 blob: 的加载器去取 —— 学生自己写的页面不靠它们。
      // allow-popups / allow-same-origin：作品常要开新窗口（比如游戏里的"在新标签打开"），
      //   而沙箱里新窗口默认是新沙箱；不给 same-origin，新窗口会一直弹 30 秒。
      // ⚠️ 带 sandbox 的 CSP 只认沙箱关键字 —— 再塞 script-src 整条就解析失败（Chrome：'script-src' 不是合法 sandbox 标志），
      //    沙箱随之失效，父页面还能用脚本去取它（实测失败一个 sandbox 标志都吃）。脚本/worker 的放行交给下面那条。
      // allow-pointer-lock 是给 3D 作品（Godot / Unity）的：第一下点击就要锁鼠标，否则主角转不了身 ——
      //    2026-11 实测加了这条之后，工坊/广场壳里都能正常锁（之前 Chrome 报 blocked in a sandboxed frame）。
      head["content-security-policy"] = "sandbox allow-scripts allow-same-origin allow-popups allow-downloads allow-pointer-lock; " +
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; worker-src 'self' blob:; " +
        "object-src 'none'; base-uri 'none'; frame-ancestors 'self'";
    }
    // ── HTML：要按人注入存档/身份，只能整段读进来改写 ──
    if (isHtml) {
      // 学生代码常常直接写 localStorage；沙箱里没有，给个内存垫片，并把存档喂进去
      let html = fs.readFileSync(full).toString("utf8");
      if (typeof injectStorageShim === "function") html = injectStorageShim(html);
      html = injectSaveApi(html, p, me);
      const body = Buffer.from(html, "utf8");
      head["content-length"] = body.length;
      res.writeHead(200, head);
      res.end(body);
      return true;
    }
    // ── 其余文件（图片 / 视频 / 字体 / css / js）：**流式发**，别整个读进 Node 内存 ──
    // 2026-10-11：静态项目上限提到 20MB 后，一个视频就可能 10MB+；readFileSync × 同时打开的人
    // 会把 Node 内存顶爆（方案 §4.6 本来就写"大文件别经过 Node 内存"）。
    head["content-length"] = st.size;
    res.writeHead(200, head);
    fs.createReadStream(full).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
    return true;
  }

  /**
   * 发一个访客上传的文件：`/p/<id>/u/<name>`。
   * 和快照文件分开存（`data/community/uploads/<id>/`）—— 更新版本/回滚**不动**用户传上来的东西。
   */
  function serveUpload(req, res, p, rel) {
    const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
      webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
      mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
      mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
      pdf: "application/pdf", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8",
      csv: "text/csv; charset=utf-8", json: "application/json; charset=utf-8", zip: "application/zip" };
    const full = pinInside(uploadsDir(p.id), rel);
    if (!full) return json(res, 400, { error: "路径不合法" });
    let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
    if (st.isDirectory()) return json(res, 404, { error: "没有这个文件" });
    const ext = path.extname(full).slice(1).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-length": st.size,
    });
    fs.createReadStream(full).on("error", () => { try { res.destroy(); } catch {} }).pipe(res);
    return true;
  }

  /** 往学生 HTML 里塞：window.__SAVE__ / __SHARED__ + 三行能用的「存档」 */
  function injectSaveApi(html, p, me) {
    const bag = { save: readSave(p.id, me.username), shared: readSave(p.id, "shared"), id: p.id };
    // ── 「现在是谁在玩」+「让项目能问平台模型」（2026-10-05 他拍板）────────────
    // 他原话：「本来项目就应该知道现在在用的人是谁吧？我就说为啥 2048 排行榜没用」。
    // 说得对：服务端一直知道是谁（下面 readSave 就按 me.username 取），
    // 只是**从来没告诉过项目** —— 于是 2048 只能把分数存进"自己的一份存档"，
    // 看得见自己的、看不见别人的，排行榜就做不成。
    //
    // ⚠️ 安全模型（这是这套东西的**全部要点**，改动前先读）：
    //   身份**只由平台注入**，项目**拿不到、也改不了**。它对外是**只读**的：
    //     · 用 Object.defineProperty 定义成不可写、不可配置、也不可枚举；
    //     · 想换个人？改 window.当前用户 只会抛错/静默失败，改不动。
    //   项目**无法**指定"这次记谁的账" —— 它只能"请求平台帮它问一次模型"，
    //   而**父页面用自己的登录态认人**（见 shell 里那段 message 处理 + /api/community/ai）。
    //   所以不存在"学生传个别人的名字把账记到同学头上"这条路 —— 比"防参数被改"更彻底：
    //   身份**根本没到过项目手里**。
    //
    // 为什么叫 当前用户 而不是 用户/me：dsh 那边没这个概念，这个名字在学生的项目里不会撞。
    const who = JSON.stringify({ 名字: me.username, 昵称: me.displayName || me.username });
    // ── 访客上传：项目在 project.json 的 need 里写了 "upload" 才给这个 API ──
    // 为什么门控：没申请就给 = "有函数但一用就报错"的半成品，比没有更糟（§4.10 的规矩）。
    const upTag = (p.need ?? []).includes("upload")
      ? "(function(){var pend={};window.addEventListener('message',function(e){var m=e.data||{};" +
        "if(m.t!=='projUploadResult')return;var q=pend[m.rid];if(!q)return;delete pend[m.rid];" +
        "if(m.ok)q.res({ok:true,网址:m.url,字节:m.bytes});else q.rej(new Error(m.error||'上传失败'));});" +
        "function 送(file){return new Promise(function(res,rej){if(!file)return rej(new Error('没有文件'));" +
        "var rid='u'+Date.now()+Math.random().toString(36).slice(2);pend[rid]={res:res,rej:rej};" +
        "var fr=new FileReader();fr.onload=function(){parent.postMessage({t:'projUpload',rid:rid,name:file.name||'file',buf:fr.result},'*',[fr.result]);};" +
        "fr.onerror=function(){delete pend[rid];rej(new Error('读不了这个文件'));};fr.readAsArrayBuffer(file);});}" +
        "function 选(){return new Promise(function(res,rej){var i=document.createElement('input');i.type='file';" +
        "i.onchange=function(){var f2=i.files&&i.files[0];if(!f2)return rej(new Error('没选文件'));送(f2).then(res,rej);};i.click();});}" +
        "window.上传={送:送,选:选};})();"
      : "";
    // ── 读/写访客工作区：need 里写 "workspace"（只读）或 "workspace:write"（读+写）才给这套 API ──
    // 写也要注入 写()：没申请就不给，避免"有函数但一用就 403"的半成品（§4.10 的规矩）。
    const wsRead = (p.need ?? []).includes("workspace");
    const wsWrite = (p.need ?? []).includes("workspace:write");
    const wsTag = (wsRead || wsWrite)
      ? "(function(){var pend={},seq=0;window.addEventListener('message',function(e){var m=e.data||{};" +
        "if(m.t!=='projWsResult')return;var q=pend[m.rid];if(!q)return;delete pend[m.rid];" +
        "if(m.ok)q.res(m.value);else q.rej(new Error(m.error||'失败'));});" +
        "function ask(t,p){return new Promise(function(res,rej){var rid='w'+(++seq);pend[rid]={res:res,rej:rej};" +
        "var m={t:t,rid:rid};for(var k in (p||{}))m[k]=p[k];parent.postMessage(m,'*');});}" +
        "window.工作区={选:function(tip){return ask('projWsPick',{tip:String(tip||'')});}," +
        "读:function(path){return ask('projWsRead',{path:String(path||'')});}," +
        // 列一层目录（2026-11-08）：不列的话作品只能硬编码文件名，"每次读回来"就是空话
        "列表:function(path){return ask('projWsList',{path:String(path||'')});}," +
        "状态:function(){return ask('projWsState',{});}," +
        "收回:function(){return ask('projWsRevoke',{});}" +
        (wsWrite
          ? ",写:function(path,内容,选项){return new Promise(function(res,rej){var rid='w'+(++seq);pend[rid]={res:res,rej:rej};" +
            "var m={t:'projWsWrite',rid:rid,path:String(path||'')};" +
            // 覆盖要显式传 {覆盖:true}；服务端只认"本作品以前在这个文件夹里写过的路径"
            "if(选项&&选项.覆盖===true)m.overwrite=true;" +
            "if(typeof 内容==='string'){m.text=内容;parent.postMessage(m,'*');return;}" +
            "var pr=(内容&&typeof 内容.arrayBuffer==='function')?内容.arrayBuffer():Promise.resolve(内容);" +
            "pr.then(function(buf){if(buf&&buf.buffer)buf=buf.buffer;" +
            "if(!(buf instanceof ArrayBuffer))return rej(new Error('内容要是字符串、Blob 或 ArrayBuffer'));" +
            "m.buf=buf;parent.postMessage(m,'*',[buf]);}).catch(rej);})}"
          : "") +
        "};})();"
      : "";
    // ── 调平台 AI：作品在 project.json 的 need 里写了 "ai" 才给这个函数 ──
    // 作品自己**拿不到、也不需要钥匙**（沙箱里没有登录态）—— 它只把业务参数 postMessage
    // 给壳页面，由壳页面（同源、带登录态）去调 /api/community/ai；账记在平台头上。
    // 试点期只对管理员注入，避免"给了函数、一用就 403"的半成品（方案 §4.10）。
    const aiOn = (p.need ?? []).includes("ai") && (!AI_PILOT_ADMINS_ONLY || isAdmin(me));
    const aiTag = aiOn
      ? "(function(){var pend={},seq=0;window.addEventListener('message',function(e){var m=e.data||{};" +
        "if(m.t!=='projAskResult')return;var q=pend[m.rid];if(!q)return;delete pend[m.rid];" +
        "if(m.ok)q.res(m.value);else q.rej(new Error(m.error||'AI 调用失败'));});" +
        // 寄()：把一次模型请求（或一次内置工具调用）交给壳页面，等它把结果送回来
        "function 寄(m){return new Promise(function(res,rej){var rid='a'+(++seq);pend[rid]={res:res,rej:rej};" +
        "m.t='projAsk';m.rid=rid;parent.postMessage(m,'*');});}" +
        ASK_AI_CLIENT_JS +
        // 参数原样交给壳页面（tools/tool_choice 也照传）；内置工具（搜索/抓取）另走一条
        "__装配问AI__({请求:function(body){return 寄({参数:body});}," +
        "内置:function(名,参){return 寄({工具:{name:名,args:参}});}});" +
        "})();"
      : "";
    const tag = "<scr" + "ipt>window.__SAVE__=" + JSON.stringify(bag.save) +
      ";window.__SHARED__=" + JSON.stringify(bag.shared) + ";" +
      "window.存档={读:function(k,d){var v=(window.__SAVE__||{})[k];return v===undefined?d:v;}," +
      "写:function(k,v){(window.__SAVE__=window.__SAVE__||{})[k]=v;parent.postMessage({t:'projSave',k:k,v:v},'*');}};" +
      "window.公共={读:function(k,d){var v=(window.__SHARED__||{})[k];return v===undefined?d:v;}," +
      "写:function(k,v){(window.__SHARED__=window.__SHARED__||{})[k]=v;parent.postMessage({t:'projSave',scope:'shared',k:k,v:v},'*');}};" +
      "(function(){var who=" + who + ";" +
      "try{Object.defineProperty(window,'当前用户',{value:Object.freeze(who),writable:false,configurable:false,enumerable:true});}" +
      "catch(e){window.当前用户=who;}" +   // 老浏览器兜底（defineProperty 极少失败，但不留白屏）
      "})();" + upTag + wsTag + aiTag +
      "<\/scr" + "ipt>";
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
    return tag + html;
  }

  /** 发布/更新时的来源：要么一个文件夹/文件（path），要么一组散文件（paths）
   *  2026-10-03：带上 `ws` —— 工作区可以有好几个，发布的对象也得能在别的那个里
   *  （不给 = 默认工作区，老请求行为不变）。 */
  function pickSources(me, body) {
    if (Array.isArray(body.paths) && body.paths.length) {
      if (body.paths.length > 60) return { error: "文件太多了（上限 60 个）", code: 400 };
      const list = [];
      for (const rel of body.paths) {
        const full = safeWorkspacePath(me, rel, body.ws);
        if (!full) return { error: "路径不合法：" + rel, code: 400 };
        list.push({ full, rel: String(rel).replace(/\\/g, "/") });
      }
      return { list, src: null };
    }
    const src = safeWorkspacePath(me, body.path, body.ws);
    return src ? { src, list: null } : { error: "路径不合法", code: 400 };
  }

  /**
   * 从**一个目录**发布（Git 推送用，2026-10-25）。
   * 和网页/工作台那条路的差别：来源不是学生工作区，而是仓库某个分支的快照（由 git-host 导出到临时目录）。
   * 绑定过的仓库带着 projectId 来 → 直接出**新版本**；没有 → 新建作品。
   * 归属人固定是仓库 owner（组员推也记在组长名下），`by` 记真实推送的人。
   */
  function publishFromDir(me, { dir, title, fallbackTitle, desc, fallbackDesc, type, note, projectId, isPrivate = false } = {}) {
    if (!me?.username) throw new Error("没有登录身份");
    if (!dir) throw new Error("没有要发布的目录");
    let p = projectId ? projectOf(projectId) : null;
    if (p && p.author !== me.username) throw new Error("这个作品不属于仓库的主人");
    if (!p) {
      const id = "p-" + (++db.seq).toString(36) + crypto.randomBytes(2).toString("hex");
      p = { id, author: me.username, authorName: me.displayName ?? me.username,
        title: clampText(title, MAX_TITLE) || clampText(fallbackTitle, MAX_TITLE) || "未命名", desc: clampText(desc, MAX_DESC) || clampText(fallbackDesc, MAX_DESC),
        type: type ?? "run", cover: null, entry: "index.html",
        version: 0, history: [], publishedAt: Date.now(), updatedAt: Date.now(),
        views: 0, likes: [], hidden: false, private: isPrivate === true, kind: "static", files: 0, bytes: 0 };
      try { pushVersion(p, { sourcePath: dir, type }, note || "推送发布", me.username); }
      catch (e) {
        fs.rmSync(versionDir(p.id, p.version), { recursive: true, force: true });
        throw e;
      }
      const man = readManifest(versionDir(p.id, p.version));
      if (!clampText(title, MAX_TITLE) && man?.title) p.title = man.title;
      if (!clampText(desc, MAX_DESC) && man?.desc) p.desc = man.desc;
      db.projects.unshift(p);
    } else {
      pushVersion(p, { sourcePath: dir, type }, note || "推送更新", me.username);
    }
    saveDb();
    return cardOf(p);
  }

  // ── 路由 ────────────────────────────────────────────────────────────────
  /** 返回 true 表示这个请求已处理 */
  async function handle(req, res, url, me) {
    const p0 = url.pathname;

    // 壳页面与快照文件：/p/<id>、/p/<id>/<rel...>
    if (p0 === "/p" || p0.startsWith("/p/")) {
      const rest = p0.slice(3).split("/").filter(Boolean).map(decodeURIComponent);
      const id = rest.shift();
      const p = id ? projectOf(id) : null;
      if (!p) { res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); res.end("<meta charset=utf-8><p>这个项目不在了。"); return true; }
      if (!canSee(me, p)) {
        const why = p.private ? "这是个私人项目，只有作者自己看得到。" : "这个项目被下架了。";
        res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); res.end("<meta charset=utf-8><p>" + why); return true;
      }
      if (!rest.length) {
        p.views = (p.views ?? 0) + 1; saveDb();               // 打开一次算一次（不做防刷）
        const embed = url.searchParams.get("embed") === "1";  // 嵌在广场详情里时不重复画顶栏
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(shellHtml(req, me, p, embed));
        return true;
      }
      if (rest[0] === "u") { serveUpload(req, res, p, rest.slice(1).join("/")); return true; }
      serveSnapshotFile(req, res, me, p, rest.join("/"));
      return true;
    }

    if (!p0.startsWith("/api/community/")) return false;
    const action = p0.slice("/api/community/".length);
    // 注意：必须返回 true！json() 自己返回 undefined，直接 `return json(...)` 会让 app.mjs
    // 以为"这个请求没人管"，继续往下走到它自己的 404 —— 那时响应已经发过，进程会崩。
    const done = (code, body) => { json(res, code, body); return true; };

    // ── 列表 ──
    if (action === "list" && req.method === "GET") {
      const sort = url.searchParams.get("sort") === "hot" ? "hot" : "new";
      const type = url.searchParams.get("type") ?? "all";
      const tag = clampText(url.searchParams.get("tag"), MAX_TAG_LEN);
      let list = visible(me);
      if (["run", "read", "view"].includes(type)) list = list.filter((p) => p.type === type);
      // 标签云从"可见的全部"里数（不然一筛标签，别的标签就消失了）
      const tagCount = new Map();
      for (const p of visible(me)) for (const t of (p.tags ?? [])) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
      if (tag) list = list.filter((p) => (p.tags ?? []).includes(tag));
      list = list.slice().sort((a, b) => sort === "hot"
        ? (b.likes.length * 3 + b.views) - (a.likes.length * 3 + a.views)
        : b.updatedAt - a.updatedAt);
      return done(200, { projects: list.map(cardOf), sort, type, tag: tag || "", me: me.username, admin: isAdmin(me),
        tags: [...tagCount].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 20) });
    }

    // ── 详情 ──
    if (action === "item" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p || !canSee(me, p)) return done(404, { error: "没有这个项目" });
      return done(200, {
        project: { ...cardOf(p), entry: p.entry, history: p.history ?? [], url: "/p/" + p.id },
        likes: p.likes.length, likedByMe: p.likes.includes(me.username),
        comments: db.comments.filter((c) => c.project === p.id && (!c.hidden || isAdmin(me)))
          .map((c) => ({ ...c, mine: c.author === me.username })),
        isAuthor: p.author === me.username, admin: isAdmin(me),
        // 痕迹③：次数谁都看得到；**名单只给原作者和管理员**（谁带走了别人的东西，不让全班围观）
        imports: { count: (p.imports ?? []).length,
          list: (p.author === me.username || isAdmin(me)) ? (p.imports ?? []).slice(0, 50) : null },
        save: readSave(p.id, me.username), shared: readSave(p.id, "shared"),
      });
    }

    // ── 发布 / 更新 / 回滚 ──
    if (action === "publish" && req.method === "POST") {
      const parsed = await readBody(req);
      if (parsed.tooBig) return done(400, { error: "请求体太大了" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const picked = pickSources(me, body);
      if (picked.error) return done(picked.code, { error: picked.error });
      const { src, list } = picked;
      if (!src && !list) return done(400, { error: "路径不合法" });
      if (src && !fs.existsSync(src)) return done(404, { error: "这个文件/文件夹不存在" });
      // ⚠️ 说明书里的 title 也要参与"这条是不是同一个作品"的判断（2026-11-07 修）。
      // 之前只拿**路径名**当标题去比对：项目改名成 project.json 里的 title 之后再发一版，
      // 既找不到旧记录（标题对不上）→ 变成**新建**，广场上多一条重复的，版本链也断了。
      const srcDir = src && fs.statSync(src).isDirectory() ? src : null;
      const srcMan = srcDir ? readManifest(srcDir) : null;
      const title = clampText(body.title, MAX_TITLE) || clampText(srcMan?.title, MAX_TITLE) ||
        path.basename(src ?? (list[0].rel.split("/")[0] || "我的项目")).replace(/\.(html?|md)$/i, "");
      if (!title) return done(400, { error: "给它起个名字" });
      const type = ["run", "read", "view"].includes(body.type) ? body.type
        : (srcMan && ["run", "read", "view"].includes(srcMan.type) ? srcMan.type : undefined);
      // ── 同一个作者 + 同一个作品名 ⇒ 出**新版本**，不再新建（2026-09-26 修）──
      // 为什么：MCP 工具的说明书一直写着"同一个作品再发一次是发新版本"，
      // 但这条路径**每次都新建**，于是某位同学连发四次「我们班的生日墙」→ 广场上 4 条重复，
      // 而且他报的 bug 就是"重复发布变成了新建而不是更新版本"。
      // 规则取最稳的那个信号：作者自己 + 标题完全相同（隐藏的算新的，别把下架过的又捡回来）。
      const same = (db.projects ?? []).find((x) => x.author === me.username && x.title === title && !x.hidden);
      if (same) {
        try {
          pushVersion(same, list ? { sourcePaths: list, type, desc: body.desc } : { sourcePath: src, type, desc: body.desc },
            body.note || "更新", me.username);
        } catch (e) { return done(400, { error: String(e.message ?? e) }); }
        saveDb();
        return done(200, { ok: true, updated: true, project: { ...cardOf(same), url: "/p/" + same.id } });
      }
      const id = "p-" + (++db.seq).toString(36) + crypto.randomBytes(2).toString("hex");
      const p = { id, author: me.username, authorName: me.displayName ?? me.username,
        title, desc: clampText(body.desc, MAX_DESC), type: type ?? "run", cover: null, entry: "index.html",
        version: 0, history: [], publishedAt: Date.now(), updatedAt: Date.now(),
        views: 0, likes: [], hidden: false, private: body.private === true, kind: "static", files: 0, bytes: 0 };
      try { pushVersion(p, list ? { sourcePaths: list, type } : { sourcePath: src, type }, "第一版", me.username); }
      catch (e) { fs.rmSync(path.join(PROJECTS, id), { recursive: true, force: true }); return done(400, { error: String(e.message ?? e) }); }
      // 说明书的 title/desc：**只在人没填时兜底**（人以界面/工具里填的为准）
      const man = readManifest(versionDir(p.id, p.version));
      if (!clampText(body.title, MAX_TITLE) && man?.title) p.title = man.title;
      if (!clampText(body.desc, MAX_DESC) && man?.desc) p.desc = man.desc;
      db.projects.unshift(p); saveDb();
      return done(200, { ok: true, project: { ...cardOf(p), url: "/p/" + p.id } });
    }

    if ((action === "update" || action === "rollback") && req.method === "POST") {
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      if (p.author !== me.username && !isAdmin(me)) return done(403, { error: "只有作者能更新" });
      if (action === "rollback") {
        const v = Number(body.v);
        const old = versionDir(p.id, v);
        if (!fs.existsSync(old)) return done(400, { error: "这一版已经不在了" });
        const target = versionDir(p.id, p.version + 1);
        fs.cpSync(old, target, { recursive: true });        // 回滚 = 又推一版，历史不丢
        const info = snapshotInfo(target);
        Object.assign(p, { version: p.version + 1, entry: info.entry, type: info.type, cover: info.cover,
          files: info.files, bytes: info.bytes, uses: info.uses, updatedAt: Date.now() });
        p.history = [{ v: p.version, at: p.updatedAt, files: info.files, bytes: info.bytes,
          note: "回滚到 v" + v, by: me.username }, ...(p.history ?? [])].slice(0, MAX_VERSIONS);
        saveDb();
        return done(200, { ok: true, version: p.version });
      }
      const picked = pickSources(me, body);
      if (picked.error) return done(picked.code, { error: picked.error });
      const { src, list } = picked;
      if ((!src || !fs.existsSync(src)) && !list) return done(400, { error: "路径不合法或不存在" });
      const t2 = ["run", "read", "view"].includes(body.type) ? body.type : undefined;
      try { pushVersion(p, list ? { sourcePaths: list, type: t2, desc: body.desc }
        : { sourcePath: src, type: t2, desc: body.desc },
        body.note || "更新", me.username); }
      catch (e) { return done(400, { error: String(e.message ?? e) }); }
      saveDb();
      return done(200, { ok: true, version: p.version, project: cardOf(p) });
    }

    if (action === "versions" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p) return done(404, { error: "没有这个项目" });
      return done(200, { version: p.version, history: p.history ?? [] });
    }

    // ── 下架（作者 / 管理员）──
    if (action === "item" && (req.method === "DELETE" || req.method === "POST")) {
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const id = url.searchParams.get("id") ?? body.id;
      const p = projectOf(id);
      if (!p) return done(404, { error: "没有这个项目" });
      if (p.author !== me.username && !isAdmin(me)) return done(403, { error: "只有作者或管理员能下架" });
      db.projects = db.projects.filter((x) => x.id !== p.id);
      db.comments = db.comments.filter((c) => c.project !== p.id);
      saveDb();
      fs.rmSync(path.join(PROJECTS, p.id), { recursive: true, force: true });
      fs.rmSync(path.join(SAVES, p.id), { recursive: true, force: true });
      fs.rmSync(storageDir(p.id), { recursive: true, force: true });   // v2：项目存储跟着一起删
      fs.rmSync(uploadsDir(p.id), { recursive: true, force: true });   // v2：访客上传也跟着删
      return done(200, { ok: true, removed: p.id });
    }

    // ── 复制到我的平台（"带走"）──
    if (action === "import" && req.method === "POST") {
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const p = projectOf(body.id);
      if (!p || (p.hidden && !(isAdmin(me) || p.author === me.username))) return done(404, { error: "没有这个项目" });
      try {
        const r = importToWorkspace(me, p);
        return done(200, { ok: true, ...r, path: r.dir + "/", project: cardOf(p) });
      } catch (e) { return done(400, { error: String(e.message ?? e) }); }
    }

    // ── 点赞 ──
    if (action === "like" && req.method === "POST") {
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      const i = p.likes.indexOf(me.username);
      if (i >= 0) p.likes.splice(i, 1); else p.likes.push(me.username);
      saveDb();
      return done(200, { ok: true, likes: p.likes.length, liked: i < 0 });
    }

    // ── 留言 ──
    if (action === "comment" && req.method === "POST") {
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      const text = clampText(body.text, MAX_COMMENT);
      if (!text) return done(400, { error: "写点什么吧" });
      const c = { id: "c-" + crypto.randomBytes(4).toString("hex"), project: p.id, author: me.username,
        name: me.displayName ?? me.username, text, at: Date.now(), hidden: false };
      db.comments.push(c); saveDb();
      // 通知作品作者（**不通知自己** —— 作者在自己作品下留言不该收到自己的通知）。
      // href 带 #c-<id>，点通知能直接滚到那条留言（community.html 里认这个锚点）。
      if (p.author && p.author !== me.username) {
        try {
          pushNotify(root, p.author, {
            type: "project-comment",
            title: (me.displayName ?? me.username) + " 给你的《" + p.title + "》留言了",
            body: text.slice(0, 120),
            data: { projectId: p.id, commentId: c.id, href: "/community.html?p=" + encodeURIComponent(p.id) + "#c-" + c.id },
          });
        } catch { /* 通知失败不能影响留言本身 */ }
      }
      return done(200, { ok: true, comment: { ...c, mine: true } });
    }
    if (action === "comment" && req.method === "DELETE") {
      const id = url.searchParams.get("id") ?? "";
      const c = db.comments.find((x) => x.id === id);
      if (!c) return done(404, { error: "没有这条留言" });
      const p = projectOf(c.project);
      if (c.author !== me.username && p?.author !== me.username && !isAdmin(me))
        return done(403, { error: "不能删这条留言" });
      db.comments = db.comments.filter((x) => x.id !== id); saveDb();
      return done(200, { ok: true });
    }

    // ── 存档（沙箱里的项目通过壳页面写过来）──
    if (action === "save" && req.method === "POST") {
      const parsed = await readBody(req, MAX_SAVE_BYTES + 64 * 1024);
      if (parsed.tooBig) return done(413, { error: "存档太大了（上限 " + fmtBytes(MAX_SAVE_BYTES) + "）" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      if (body.reset) {                                   // 重置：把"我这份"删掉（共享的只有管理员能动）
        if (body.shared && !isAdmin(me)) return done(403, { error: "公共存档只有管理员能清" });
        fs.rmSync(saveFile(p.id, body.shared ? "shared" : me.username), { force: true });
        return done(200, { ok: true, reset: true });
      }
      if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) return done(400, { error: "存档得是个对象" });
      try { writeSave(p.id, body.shared ? "shared" : me.username, body.data); }
      catch (e) { return done(413, { error: String(e.message ?? e) }); }
      return done(200, { ok: true });
    }

    // ── 项目资源申请（v2，2026-10-11）────────────────────────────────────────
    // 规范见 §4.12：**静态项目自动给 20MB 代码体量**（不用申请）；
    // **动态项目**（要跑进程）走这张申请单，写清要多少**运行内存**（memoryMB）+ 可选磁盘（bytes）。
    // 批准 = 管理员批，批的是"这个账号的额度"；配额内不再逐次确认。**私人的项目一样走这里**。
    if (action === "quota" && req.method === "GET") {
      const used = usageOf(me.username);
      const mine = (db.storageReqs ?? []).filter((r) => r.user === me.username);
      return done(200, {
        used, quota: quotaOf(me.username), default: DEFAULT_STORAGE_BYTES, max: MAX_STORAGE_BYTES,
        memoryMB: memQuotaOf(me.username), memoryMax: MAX_MEMORY_MB,
        staticLimit: MAX_TOTAL_BYTES,
        pending: mine.filter((r) => r.state === "pending"),
        history: mine.slice(-10).reverse(),
      });
    }

    if (action === "quota/request" && req.method === "POST") {
      const parsed = await readBody(req, 8 * 1024);
      if (parsed.tooBig) return done(413, { error: "请求体太大了" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      if ((db.storageReqs ?? []).some((r) => r.user === me.username && r.state === "pending"))
        return done(409, { error: "你有一条还在审核中，等管理员回了再提" });
      const memoryMB = Math.max(0, Math.round(Number(body.memoryMB) || 0));
      const want = Math.max(0, Math.round(Number(body.bytes) || 0));
      const curMem = memQuotaOf(me.username), curBytes = quotaOf(me.username);
      if (!memoryMB && !want) return done(400, { error: "写清楚要多少运行内存（memoryMB），或者要多少磁盘（bytes）" });
      if (memoryMB > MAX_MEMORY_MB) return done(400, { error: "运行内存最多申请到 " + MAX_MEMORY_MB + "MB" });
      if (want > MAX_STORAGE_REQ_BYTES) return done(400, { error: "磁盘最多申请到 " + fmtBytes(MAX_STORAGE_REQ_BYTES) });
      if (memoryMB <= curMem && want <= curBytes)
        return done(400, { error: "申请的要比现在大（内存 " + curMem + "MB / 磁盘 " + fmtBytes(curBytes) + "）" });
      const r = { id: "q-" + crypto.randomBytes(4).toString("hex"), user: me.username,
        name: me.displayName ?? me.username, memoryMB, want, at: Date.now(), state: "pending",
        reason: clampText(body.reason, 200), project: clampText(body.project, 60),
        decidedBy: null, decidedAt: null, note: "" };
      db.storageReqs = [...(db.storageReqs ?? []), r].slice(-1000);
      saveDb();
      // 通知管理员（他们不常开管理页；失败不影响申请本身）
      for (const u of adminNames()) {
        try { pushNotify(root, u, { type: "resource-request", title: (me.displayName ?? me.username) + " 申请项目资源",
          body: (memoryMB ? "内存 " + memoryMB + "MB" : "") + (want ? (memoryMB ? " · " : "") + "磁盘 " + fmtBytes(want) : "") +
            (r.reason ? "：" + r.reason : ""), data: { href: "/admin.html#plaza" } }); } catch {}
      }
      return done(200, { ok: true, request: r });
    }

    if (action === "quota/queue" && req.method === "GET") {
      if (!isAdmin(me)) return done(403, { error: "只有管理员" });
      const all = db.storageReqs ?? [];
      return done(200, {
        pending: all.filter((r) => r.state === "pending")
          .map((r) => ({ ...r, used: usageOf(r.user), quota: quotaOf(r.user), memoryNow: memQuotaOf(r.user) })),
        recent: all.filter((r) => r.state !== "pending").slice(-20).reverse(),
      });
    }

    if (action === "quota/decide" && req.method === "POST") {
      if (!isAdmin(me)) return done(403, { error: "只有管理员" });
      const parsed = await readBody(req, 8 * 1024);
      if (parsed.tooBig) return done(413, { error: "请求体太大了" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const r = (db.storageReqs ?? []).find((x) => x.id === body.id && x.state === "pending");
      if (!r) return done(404, { error: "没有这条待审的申请" });
      const approve = body.approve !== false;
      r.state = approve ? "approved" : "denied";
      r.decidedBy = me.username; r.decidedAt = Date.now(); r.note = clampText(body.note, 200);
      if (approve) {
        // 批准 = 把该账号的额度抬到「他申请的」和「现有」里大的那个，但不越过平台硬上限
        db.storageGrants = db.storageGrants ?? {};
        db.storageGrants[r.user] = {
          bytes: Math.min(Math.max(r.want || 0, quotaOf(r.user)), MAX_STORAGE_BYTES),
          memoryMB: Math.min(Math.max(r.memoryMB || 0, memQuotaOf(r.user)), MAX_MEMORY_MB),
          at: Date.now(),
        };
      }
      saveDb();
      try { pushNotify(root, r.user, { type: "resource-decided",
        title: approve ? "项目资源批了" : "项目资源没批",
        body: approve ? ("现在可以用 内存 " + memQuotaOf(r.user) + "MB · 磁盘 " + fmtBytes(quotaOf(r.user)))
                      : (r.note || "可以问问管理员为什么"),
        data: { href: "/community.html" } }); } catch {}
      return done(200, { ok: true, state: r.state, quota: quotaOf(r.user), memoryMB: memQuotaOf(r.user) });
    }

    // 项目存储读写（"代理读文件"）：AI 拿平台钥匙走这里，不直接碰服务器目录。
    // 没有 path = 列目录；有 path = 读那个文件。**只有作者和管理员**。
    if (action === "memory" && req.method === "GET") {
      const p = projectForStorage({ id: url.searchParams.get("id"), title: url.searchParams.get("title") }, me);
      if (!p) return done(404, { error: "没有这个项目（id 不对，或者标题在你名下不唯一）" });
      if (p.author !== me.username && !isAdmin(me)) return done(403, { error: "只有作者能看这个项目的存储" });
      const rel = url.searchParams.get("path");
      if (!rel) return done(200, { files: listStorage(p.id), used: usageOf(p.author), quota: quotaOf(p.author) });
      const full = pinInside(storageDir(p.id), rel);
      if (!full) return done(400, { error: "路径不合法" });
      try { return done(200, { path: rel, content: fs.readFileSync(full, "utf8") }); }
      catch { return done(404, { error: "没有这个文件" }); }
    }

    if (action === "memory" && req.method === "POST") {
      const parsed = await readBody(req);
      if (parsed.tooBig) return done(413, { error: "太大了（一次最多 512KB）" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectForStorage(body, me);
      if (!p) return done(404, { error: "没有这个项目（id 不对，或者标题在你名下不唯一）" });
      if (p.author !== me.username && !isAdmin(me)) return done(403, { error: "只有作者能写这个项目的存储" });
      const full = pinInside(storageDir(p.id), body.path);
      if (!full) return done(400, { error: "路径不合法" });
      if (body.delete) {
        fs.rmSync(full, { force: true });
        return done(200, { ok: true, deleted: true, used: usageOf(p.author).total, quota: quotaOf(p.author) });
      }
      const text = String(body.content ?? "");
      const bytes = Buffer.byteLength(text);
      if (bytes > MAX_MEMORY_FILE_BYTES) return done(413, { error: "单个文件太大（上限 " + fmtBytes(MAX_MEMORY_FILE_BYTES) + "）" });
      // 配额算在**项目作者**头上（管理员替人写也一样）
      const used = usageOf(p.author), quota = quotaOf(p.author);
      let old = 0; try { old = fs.statSync(full).size; } catch {}
      if (used.total - old + bytes > quota)
        return done(413, { error: "存储额度不够了（已用 " + fmtBytes(used.total) + " / " + fmtBytes(quota) +
          "）。让作者提交一条额度申请，等管理员批。", used: used.total, quota });
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
      return done(200, { ok: true, path: body.path, bytes, used: used.total - old + bytes, quota });
    }

    // ── 访客上传（v2，2026-10-11）──────────────────────────────────────────
    // 项目在 project.json 的 need 里写 "upload" 才能收；**任何登录的人都传得进来**（访客传），
    // 但占的是**作者**的磁盘额度、只收白名单扩展名（不收 html/svg）。见 §4.12 / §4.10。
    if (action === "upload" && req.method === "POST") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p) return done(404, { error: "没有这个项目" });
      if (p.hidden && !(isAdmin(me) || p.author === me.username)) return done(404, { error: "这个项目被下架了" });
      if (!(p.need ?? []).includes("upload"))
        return done(403, { error: "这个项目没有申请「上传」能力 —— 在 project.json 的 need 里写 upload 再发一版" });
      const name = safeUploadName(url.searchParams.get("name"));
      if (!name) return done(400, { error: "这个文件类型不能传（收图片/音视频/文本/PDF/压缩包）" });
      const dir = uploadsDir(p.id);
      const existing = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
      if (existing.length >= MAX_UPLOADS) return done(400, { error: "这个项目收的文件太多了（上限 " + MAX_UPLOADS + " 个）" });
      const parsed = await readRawBody(req, MAX_UPLOAD_BYTES);
      if (parsed.tooBig) return done(413, { error: "文件太大（单次上限 " + fmtBytes(MAX_UPLOAD_BYTES) + "）" });
      if (!parsed.buf.length) return done(400, { error: "没收到文件内容" });
      const used = usageOf(p.author), quota = quotaOf(p.author);
      if (used.total + parsed.buf.length > quota)
        return done(413, { error: "作者的存储额度不够了（已用 " + fmtBytes(used.total) + " / " + fmtBytes(quota) +
          "）。等作者申请、管理员批了再传。", used: used.total, quota });
      const file = crypto.randomBytes(3).toString("hex") + "-" + name;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, file), parsed.buf);
      return done(200, { ok: true, name: file, bytes: parsed.buf.length,
        url: "/p/" + p.id + "/u/" + encodeURIComponent(file), used: used.total + parsed.buf.length, quota });
    }

    // ── 作品调平台 AI（v2，方案 §4.10）───────────────────────────────────────
    // 作品（沙箱 iframe）够不到登录态，所以由壳页面把业务参数转上来：
    //   身份 = **打开作品的那个人**（me，服务端从登录态认，作品改不了）；
    //   账 = 记到**平台**头上（app.mjs 的 askAi 里带 X-Pool-Bill-To: platform）。
    // 试点先只对管理员开（平台买单，先看住花费 —— 见 AI_PILOT_ADMINS_ONLY）。
    if (action === "ai" && req.method === "POST") {
      if (AI_PILOT_ADMINS_ONLY && !isAdmin(me)) return done(403, { error: "AI 能力还在管理员试点阶段" });
      const parsed = await readBody(req);
      if (parsed.tooBig) return done(413, { error: "请求太大了" });
      let b = {}; try { b = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectOf(String(b.id || ""));
      if (!p) return done(404, { error: "没有这个项目" });
      if (!(p.need ?? []).includes("ai"))
        return done(403, { error: '这个项目没有申请 AI 能力 —— 在 project.json 的 need 里写 "ai" 再发一版' });
      if (typeof askAi !== "function") return done(503, { error: "平台 AI 没接上" });
      try {
        // 整个 body 交下去（2026-11-07）：askAi 那边参数原样透传，tools/tool_choice 之类的
        // 一个都不拦；`id` 由它自己跳过。工具模式（b.tool）也走同一条。
        const result = await askAi(me, b);
        return done(200, { result });
      } catch (e) { return done(502, { error: String(e?.message ?? e) }); }
    }

    // ── 作品读/写访客的工作区（v2，2026-10-11；写 2026-11-07 加）────────────────
    // 设计见文件顶部 / §4.13：**访客自己选一个文件夹开放给这个作品**，平台代理读/写；
    // 只在内存里、有 90s 心跳期，所以"关掉就作废、每次用都要重新授权"。
    // 写比读多一道：作品要在 need 里写 "workspace:write"，访客还得勾"允许写"。
    if (action === "grant" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p) return done(404, { error: "没有这个项目" });
      touchGrant(me.username, p.id);              // GET 兼当心跳（壳页面定时打它续期）
      const g = wsGrantOf(me.username, p.id);
      const canRead = (p.need ?? []).includes("workspace") || (p.need ?? []).includes("workspace:write");
      return done(200, { granted: g ? { path: g.path, ws: g.ws, write: !!g.write,
        written: (g.created ?? []).length } : null, need: canRead });
    }

    if (action === "grant" && req.method === "POST") {
      const parsed = await readBody(req, 8 * 1024);
      if (parsed.tooBig) return done(413, { error: "请求体太大了" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      const canRead = (p.need ?? []).includes("workspace") || (p.need ?? []).includes("workspace:write");
      if (!canRead)
        return done(403, { error: "这个作品没有申请「读工作区」能力（在 project.json 的 need 里写 workspace 再发一版）" });
      const canWrite = (p.need ?? []).includes("workspace:write");
      if (body.write === true && !canWrite)
        return done(403, { error: "这个作品没有申请「写工作区」能力（在 project.json 的 need 里写 workspace:write 再发一版）" });
      const dir = safeWorkspacePath(me, body.path, body.ws);
      if (!dir) return done(400, { error: "这个文件夹不在你的工作区里" });
      let st; try { st = fs.statSync(dir); } catch { return done(404, { error: "没有这个文件夹" }); }
      if (!st.isDirectory()) return done(400, { error: "要选一个文件夹，不是单个文件" });
      const rel = String(body.path ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      // 写必须**显式勾选**：默认只读，免得"只想读的人"被多给了权限
      const write = canWrite && body.write === true;
      grants.set(grantKey(me.username, p.id), { ws: body.ws ?? null, path: rel, dir, at: Date.now(),
        write, created: [], bytes: 0 });
      return done(200, { ok: true, granted: { path: rel, ws: body.ws ?? null, write, written: 0 } });
    }

    if (action === "grant/revoke" && req.method === "POST") {
      const parsed = await readBody(req, 8 * 1024);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      if (body.id) grants.delete(grantKey(me.username, String(body.id)));
      return done(200, { ok: true, revoked: true });
    }

    // 列授权文件夹（一层）：作品"每次打开直接读回来"要用它，见 wfListOneLevel 的注释
    if (action === "wf/list" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p) return done(404, { error: "没有这个项目" });
      if (!(p.need ?? []).includes("workspace") && !(p.need ?? []).includes("workspace:write"))
        return done(403, { error: "这个作品没有申请「读工作区」能力" });
      const g = touchGrant(me.username, p.id);
      if (!g) return done(403, { error: "你还没把工作区文件夹开放给这个作品（在作品里点『选文件夹』）" });
      const sub = String(url.searchParams.get("path") ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      let full = g.dir;
      if (sub) {
        const segs = sub.split("/").filter(Boolean);
        if (!segs.length || segs.some((s) => s.startsWith("."))) return done(400, { error: "路径不合法" });
        full = path.resolve(g.dir, segs.join("/"));
        const back = path.relative(g.dir, full);
        if (!back || back.startsWith("..") || path.isAbsolute(back)) return done(400, { error: "路径不合法" });
        // 软链接逃逸：存在就按 realpath 再核一次
        try {
          const realBase = fs.realpathSync(g.dir), real = fs.realpathSync(full);
          const rback = path.relative(realBase, real);
          if (rback.startsWith("..") || path.isAbsolute(rback)) return done(400, { error: "路径不合法" });
        } catch {}
      }
      let st; try { st = fs.statSync(full); } catch { return done(404, { error: "没有这个文件夹" }); }
      if (!st.isDirectory()) return done(400, { error: "那是个文件，不是文件夹" });
      const list = wfListOneLevel(full);
      if (!list) return done(400, { error: "读不了这个文件夹" });
      return done(200, {
        路径: path.relative(g.dir, full).split(path.sep).join("/"),
        条目: list.map((x) => ({ 名字: x.name,
          路径: path.relative(g.dir, x.full).split(path.sep).join("/"),
          文件夹: x.dir, 字节: x.bytes, 修改时间: x.mtime })),
      });
    }

    // 代理读一个文件：只认**当前这个人**已经开放给**这个作品**的那个文件夹里的文件
    if (action === "wf" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p) return done(404, { error: "没有这个项目" });
      if (!(p.need ?? []).includes("workspace") && !(p.need ?? []).includes("workspace:write"))
        return done(403, { error: "这个作品没有申请「读工作区」能力" });
      const g = touchGrant(me.username, p.id);
      if (!g) return done(403, { error: "你还没把工作区文件夹开放给这个作品（在作品里点『选文件夹』）" });
      const rel = String(url.searchParams.get("path") ?? "");
      const full = pinInside(g.dir, rel);
      if (!full) return done(400, { error: "路径不合法" });
      let st; try { st = fs.statSync(full); } catch { return done(404, { error: "没有这个文件" }); }
      if (st.isDirectory()) return done(400, { error: "那是个文件夹" });
      if (st.size > MAX_WF_BYTES) return done(413, { error: "文件太大（一次最多读 " + fmtBytes(MAX_WF_BYTES) + "）" });
      const ext = path.extname(full).slice(1).toLowerCase();
      const TEXT_EXT = new Set(["txt", "md", "markdown", "json", "csv", "js", "mjs", "css", "html", "htm",
        "svg", "xml", "log", "py", "c", "cpp", "h", "java", "ts", "yml", "yaml", "ini", "sh"]);
      const buf = fs.readFileSync(full);
      if (TEXT_EXT.has(ext)) return done(200, { path: rel, bytes: st.size, 文字: buf.toString("utf8") });
      const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
        webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
        mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg",
        wav: "audio/wav", ogg: "audio/ogg", pdf: "application/pdf" };
      return done(200, { path: rel, bytes: st.size,
        数据网址: "data:" + (MIME[ext] ?? "application/octet-stream") + ";base64," + buf.toString("base64") });
    }

    // ── 写访客的工作区：只新建、不覆盖；只能落在访客选的那个文件夹里（2026-11-07）──
    if (action === "wf" && req.method === "POST") {
      const parsed = await readBody(req, MAX_WF_BODY);
      if (parsed.tooBig) return done(413, { error: "这个文件太大（一次最多写 " + fmtBytes(MAX_WF_WRITE_BYTES) + "）" });
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch { return done(400, { error: "格式不对" }); }
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      if (!(p.need ?? []).includes("workspace:write"))
        return done(403, { error: "这个作品没有申请「写工作区」能力（在 project.json 的 need 里写 workspace:write 再发一版）" });
      const g = touchGrant(me.username, p.id);
      if (!g) return done(403, { error: "你还没把工作区文件夹开放给这个作品（在作品里点『选文件夹』）" });
      if (!g.write) return done(403, { error: "你只开放了「读」，没允许它写（重新选一次文件夹、勾上『允许新建文件』）" });

      let buf;
      if (typeof body.data === "string") {
        if (!/^[A-Za-z0-9+/=\s]*$/.test(body.data)) return done(400, { error: "数据格式不对" });
        buf = Buffer.from(body.data, "base64");
      } else if (typeof body.text === "string") buf = Buffer.from(body.text, "utf8");
      else return done(400, { error: "没有内容（text 或 data）" });
      if (buf.length > MAX_WF_WRITE_BYTES)
        return done(413, { error: "这个文件太大（一次最多写 " + fmtBytes(MAX_WF_WRITE_BYTES) + "）" });
      if ((g.created?.length ?? 0) >= MAX_WF_FILES)
        return done(429, { error: "一次授权最多新建 " + MAX_WF_FILES + " 个文件（收回再重新开放可重置）" });
      if ((g.bytes ?? 0) + buf.length > MAX_WF_TOTAL)
        return done(413, { error: "这次授权写入的总量到上限了（" + fmtBytes(MAX_WF_TOTAL) + "）" });

      const full = wfWritePath(g.dir, body.path);
      if (!full) return done(400, { error: "这个路径不能写（只能写你选的文件夹里的普通文件；不能是隐藏文件或 AGENTS.md）" });
      const ext = path.extname(full).slice(1).toLowerCase();
      if (WF_DENY_EXT.has(ext)) return done(400, { error: "这种文件不能写进工作区（可执行/脚本类）" });

      // ── 覆盖自己写过的文件（2026-11-08，作品要"每次读回来的是同一份"）──────
      // 只认 writes.jsonl 里「同一个账号 + 同一个作品 + 同一个授权文件夹 + 同一个相对路径」
      // 的旧记录；学生自己的文件、别的作品的、别的文件夹的，一律还是走下面的"新建"。
      // ⚠️ 覆盖只对**已存在**的文件有意义：路径还是个新文件时，本来就没什么可覆盖的，
      //    必须放它走下面的「新建」。2026-11-08 的坑：作品分不清"哪些是平台记过的路径"，
      //    对全新的笔记文件也带 overwrite:true，这里先查记录再查存在性 → 一律 403，
      //    作品以为存上了（浏览器端只看到一句失败提示），刷新后新笔记全没。
      const relWant = path.relative(g.dir, full).split(path.sep).join("/");
      if (body.overwrite === true && fs.existsSync(full)) {
        if (!wfWroteBefore(me.username, p.id, g.path ?? "", relWant))
          return done(403, { error: "只能覆盖这个作品自己写过的文件；你原有的文件不会被覆盖" });
        if ((g.bytes ?? 0) + buf.length > MAX_WF_TOTAL)
          return done(413, { error: "这次授权写入的总量到上限了（" + fmtBytes(MAX_WF_TOTAL) + "）" });
        try { fs.writeFileSync(full, buf); }
        catch (e) { return done(400, { error: "写不进去：" + String(e?.message ?? e) }); }
        g.bytes = (g.bytes ?? 0) + buf.length;
        try { fs.appendFileSync(WRITES_LOG, JSON.stringify({ at: Date.now(), by: me.username,
          project: p.id, path: relWant, dir: g.path ?? "", bytes: buf.length, mode: "overwrite" }) + "\n"); } catch {}
        return done(200, { ok: true, 路径: relWant, 字节: buf.length, 覆盖: true, 已写: g.created?.length ?? 0 });
      }

      const target = uniqueWfName(full);
      if (!target) return done(409, { error: "同名文件太多了，换个名字" });
      try { fs.mkdirSync(path.dirname(target), { recursive: true }); }
      catch { return done(400, { error: "建不了这个文件夹（路径上可能已经有同名文件）" }); }
      try { fs.writeFileSync(target, buf, { flag: "wx" }); }   // wx：并发下也绝不可能覆盖
      catch (e) { return done(409, { error: e?.code === "EEXIST" ? "这个文件刚被创建了，换个名字再试" : "写不进去：" + String(e?.message ?? e) }); }

      const rel = path.relative(g.dir, target).split(path.sep).join("/");
      g.created = g.created ?? []; g.created.push(rel);
      g.bytes = (g.bytes ?? 0) + buf.length;
      // 审计：谁让哪个作品往哪个工作区写了什么（只落服务端，不给任何页面读）
      try { fs.appendFileSync(WRITES_LOG, JSON.stringify({ at: Date.now(), by: me.username,
        project: p.id, path: rel, dir: g.path ?? "", bytes: buf.length }) + "\n"); } catch {}
      return done(200, { ok: true, 路径: rel, 字节: buf.length, 重命名: target !== full,
        已写: g.created.length });
    }

    // ── 撤销：只删「这次授权内新建的」文件（访客点状态条上的按钮）──
    if (action === "wf/undo" && req.method === "POST") {
      const parsed = await readBody(req, 8 * 1024);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      const g = touchGrant(me.username, p.id);
      if (!g) return done(403, { error: "授权已经失效了" });
      let removed = 0;
      for (const rel of (g.created ?? []).slice()) {
        const full = pinInside(g.dir, rel);
        if (!full) continue;
        try { if (fs.lstatSync(full).isFile()) { fs.unlinkSync(full); removed++; } } catch {}
      }
      g.created = []; g.bytes = 0;
      return done(200, { ok: true, removed });
    }

    // ── 治理 ──
    if (action === "hide" && req.method === "POST") {
      if (!isAdmin(me)) return done(403, { error: "只有管理员" });
      const parsed = await readBody(req);
      let body = {}; try { body = JSON.parse(parsed.text || "{}"); } catch {}
      const p = projectOf(body.id);
      if (!p) return done(404, { error: "没有这个项目" });
      p.hidden = body.hidden !== false; saveDb();
      return done(200, { ok: true, hidden: p.hidden });
    }
    if (action === "stats" && req.method === "GET") {
      if (!isAdmin(me)) return done(403, { error: "只有管理员" });
      const usage = savesUsageBytes();
      let snapshotBytes = 0;
      const walk = (d) => { for (const n of fs.existsSync(d) ? fs.readdirSync(d) : []) {
        const f = path.join(d, n); const st = fs.statSync(f);
        if (st.isDirectory()) walk(f); else snapshotBytes += st.size; } };
      walk(PROJECTS);
      // v2：项目存储的总占用 + 用量最大的几个账号（管理页要"看得见"，见 §4.5 第 2 条）
      const storageBytes = dirBytes(STORAGE);
      const uploadBytes = dirBytes(UPLOADS);
      const byUser = new Map();
      for (const u of new Set(db.projects.map((p) => p.author))) byUser.set(u, usageOf(u).total);
      const topUsers = [...byUser].map(([user, bytes]) => ({ user, bytes, quota: quotaOf(user) }))
        .sort((a, b) => b.bytes - a.bytes).slice(0, 10);
      return done(200, { projects: db.projects.length, hidden: db.projects.filter((p) => p.hidden).length,
        comments: db.comments.length, snapshotBytes, saves: usage, storageBytes, uploadBytes,
        pendingQuota: (db.storageReqs ?? []).filter((r) => r.state === "pending").length, topUsers });
    }

    return done(404, { error: "未知的社群接口 " + action });
  }

  /** 已经落在磁盘上的一版：重新认一遍入口/封面（回滚时用） */
  function snapshotInfo(dir) {
    const names = [];
    const walk = (d, prefix) => { for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n); const st = fs.statSync(f);
      if (st.isDirectory()) walk(f, prefix + n + "/");
      else if (!prefix) names.push(n); } };
    walk(dir, "");
    const entry = pickEntry(names) ?? "index.html";
    let bytes = 0, files = 0;
    const count = (d) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); const st = fs.statSync(f);
      if (st.isDirectory()) count(f); else { files++; bytes += st.size; } } };
    count(dir);
    return { entry, type: typeOfEntry(entry), cover: pickCover(names), files, bytes, uses: scanUses(dir) };
  }

  // shellHtml 也放进 _test：它是**服务端生成的页面**，静态检查扫不到它（2026-09-27 的
  // 模板字符串转义 bug 就是从这儿溜过去、一路通过 preflight 的）——上线前要能单独渲一遍检查。
  return { handle, DATA_DIR: DATA, publishFromDir, projectCard: (id) => { const p = projectOf(id); return p ? cardOf(p) : null; },
    _test: { shellHtml, pinInside, typeOfEntry, pickEntry, pickCover, loadDb, scanUses,
    projectOf, versionDir, copySnapshot, readSave, writeSave, savesUsageBytes, injectSaveApi,
    usageOf, quotaOf, memQuotaOf, grantOf, grants, storageDir, uploadsDir, listStorage, safeUploadName, db: () => db } };
}
