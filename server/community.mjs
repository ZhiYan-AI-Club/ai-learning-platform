/**
 * 社群（项目广场）· 服务端
 *
 * 设计见 doc/社群功能-方案.md。这一层只干服务端的事：
 *   · 发布 = 把工作区里的一个项目（文件夹或单个文件）**复制一份快照**到 data/community/projects/<id>/v<N>/
 *   · 更新**由作者决定**：每推一版留一份，保留最近 MAX_VERSIONS 版；回滚 = 又推一版（历史不丢）
 *   · 点赞 / 留言 / 浏览按项目 id 存；存档按 <id>/<账号>.json（≤64KB）与 shared.json
 *   · /p/<id> 是"壳"（沙箱 iframe + 存档桥）；/p/<id>/<文件> 是快照文件（挡穿越 + CSP 双保险）
 *
 * 为什么快照而不是引用工作区：工作区是作者的草稿，随时在改；广场上给人看的那份必须冻住。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;      // 单个文件 ≤ 2MB
export const MAX_TOTAL_BYTES = 4 * 1024 * 1024;     // 一个项目快照 ≤ 4MB
export const MAX_FILES = 150;                        // 文件数上限
export const MAX_VERSIONS = 10;                      // 保留最近 10 版
export const MAX_SAVE_BYTES = 64 * 1024;             // 单份存档 ≤ 64KB
export const MAX_NOTE_BYTES = 200 * 1024;            // 笔记正文上限
export const MAX_BODY_BYTES = 512 * 1024;            // 请求体上限
export const MAX_TITLE = 40, MAX_DESC = 90, MAX_COMMENT = 500;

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

const clampText = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, n);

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

export function createCommunity({ root, workspaceDirOf, injectStorageShim, safeWorkspacePath }) {
  // 数据目录：默认 data/community，可用环境变量指到别处（测试要隔离，运维也可能要搬盘）
  const DATA = process.env.AI_PLATFORM_COMMUNITY_DIR || path.join(root, "data", "community");
  const PROJECTS = path.join(DATA, "projects");
  const SAVES = path.join(DATA, "saves");
  const DB_FILE = path.join(DATA, "db.json");
  for (const d of [DATA, PROJECTS, SAVES]) fs.mkdirSync(d, { recursive: true });

  // ── 数据 ────────────────────────────────────────────────────────────────
  function loadDb() {
    try {
      const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      return { seq: db.seq ?? 0, projects: Array.isArray(db.projects) ? db.projects : [],
               comments: Array.isArray(db.comments) ? db.comments : [] };
    } catch { return { seq: 0, projects: [], comments: [] }; }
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
        if (st.size > MAX_FILE_BYTES) throw new Error("`" + name + "` 太大了（单个文件上限 2MB）");
        if (++count > MAX_FILES) throw new Error("文件太多了（上限 " + MAX_FILES + " 个）");
        bytes += st.size;
        if (bytes > MAX_TOTAL_BYTES) throw new Error("整个项目太大了（上限 4MB）");
        fs.copyFileSync(full, path.join(to, name));
        if (depth === 0) top.push(name);
      }
    };
    const st = fs.statSync(src);
    if (st.isFile()) {
      if (st.size > MAX_FILE_BYTES) throw new Error("文件太大了（单个文件上限 2MB）");
      const base = path.basename(src);
      fs.copyFileSync(src, path.join(dest, base));
      bytes = st.size; count = 1; top.push(base);
    } else {
      walk(src, dest, 0);
    }
    if (!count) throw new Error("这个项目里没有能发布的内容");
    const entry = pickEntry(top);
    return { files: count, bytes, entry, type: typeOfEntry(entry), cover: pickCover(top), uses: scanUses(dest) };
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
      if (st.size > MAX_FILE_BYTES) throw new Error("`" + path.basename(full) + "` 太大了（单个文件上限 2MB）");
      if (++count > MAX_FILES) throw new Error("文件太多了（上限 " + MAX_FILES + " 个）");
      bytes += st.size;
      if (bytes > MAX_TOTAL_BYTES) throw new Error("整个项目太大了（上限 4MB）");
      const out = path.join(dest, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.copyFileSync(full, out);
      top.add(rel);
    }
    if (!count) throw new Error("这些文件都不在");
    const names = [...top];
    const entry = names.find((n) => /(^|\/)index\.html?$/i.test(n)) ?? pickEntry(names);
    return { files: count, bytes, entry, type: typeOfEntry(entry), cover: pickCover(names), uses: scanUses(dest) };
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
    if (Buffer.byteLength(text) > MAX_SAVE_BYTES) throw new Error("存档太大了（上限 64KB）");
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
             authorName: p.authorName ?? p.author, cover: coverUrl(p), version: p.version,
             publishedAt: p.publishedAt, updatedAt: p.updatedAt, views: p.views, likes: p.likes.length,
             comments: db.comments.filter((c) => c.project === p.id && !c.hidden).length,
             imports: (p.imports ?? []).length,          // 被带走几次（次数公开）
             files: p.files, bytes: p.bytes, hidden: !!p.hidden };
  }
  function visible(me) {
    return db.projects.filter((p) => !p.hidden || isAdmin(me) || p.author === me?.username);
  }

  // ── 壳页面：/p/<id> ─────────────────────────────────────────────────────
  function shellHtml(req, me, p, embed) {
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const fileUrl = (rel) => "/p/" + p.id + "/" + String(rel).split("/").map(encodeURIComponent).join("/");
    const entryUrl = fileUrl(p.entry);
    const save = readSave(p.id, me.username);
    const isAuthor = p.author === me.username;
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
      stage = '<iframe class="frame" id="frame" sandbox="allow-scripts allow-popups allow-forms allow-modals allow-pointer-lock" ' +
        'referrerpolicy="no-referrer" src="' + entryUrl + '"></iframe>';
    }
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.title)} · 广场</title>
<link rel="stylesheet" href="/theme.css">
<style>
  /* 全部走设计系统令牌，见 web/theme.css */
  *{box-sizing:border-box}
  body{margin:0;background:var(--pui-bg);color:var(--pui-ink);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
  .bar{display:flex;align-items:center;gap:12px;padding:11px 16px;border-bottom:1px solid var(--pui-line);background:var(--pui-card)}
  .bar .t{font-weight:600;font-size:15px}
  .bar .sp{flex:1}
  .bar a,.bar button{font:inherit;font-size:13px;color:var(--pui-ink-2);background:transparent;
    border:1px solid var(--pui-line-strong);border-radius:9px;padding:6px 12px;text-decoration:none;cursor:pointer}
  .frame{width:100%;height:calc(100vh - 49px);border:0;background:var(--pui-bg);display:block;touch-action:manipulation}
  body.embed .frame{height:100vh}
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
  ${isAuthor ? '<a href="/community.html#' + p.id + '">我发布的</a>' : ""}
  ${isAuthor ? "" : '<button id="take">复制到我的平台</button>'}
  <a href="/community.html">← 回广场</a>
</div>`}
${stage}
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
    let body = fs.readFileSync(full);
    // ── 缓存（2026-09-26 夜加，性能优化）──
    // 原来一律 no-store：每次打开作品，图片/字体/JS/CSS 全部重下一遍
    //（学生那个作品有 300KB 的 index.html + 几 MB 立绘，来回改一次就重下一遍）。
    // 现在：**非 HTML 文件**（图片/字体/css/js/md/json）内容对谁都一样 → ETag（大小-修改时间）+ no-cache，
    //   没改动就 304 零字节；改过立刻拿新的（AI 刚改完点开一定是最新版）。
    // HTML 例外，仍然 no-store：它的响应体里**按人注入**了存档 API（injectSaveApi(html, p, me)），
    //   同一个网址对不同用户内容不同，缓存会串味 —— 这点小文件重下就重下吧。
    const isHtml = ext === "html" || ext === "htm";
    const etag = '"' + st.size.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"';
    if (!isHtml && req.headers["if-none-match"] === etag) {
      res.writeHead(304, { etag, "cache-control": "no-cache" });
      res.end();                      // ⚠️ 必须 end()：只 writeHead 不发 body，客户端会一直等到超时（nginx 504）
      return true;
    }
    const head = {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": isHtml ? "no-store" : "no-cache",
      ...(isHtml ? {} : { etag, "last-modified": new Date(st.mtimeMs).toUTCString() }),
      "x-content-type-options": "nosniff",
    };
    if (ext === "html" || ext === "htm") {
      // 学生代码常常直接写 localStorage；沙箱里没有，给个内存垫片，并把存档喂进去
      let html = body.toString("utf8");
      if (typeof injectStorageShim === "function") html = injectStorageShim(html);
      html = injectSaveApi(html, p, me);
      body = Buffer.from(html, "utf8");
    }
    if (ext === "html" || ext === "htm" || ext === "svg") {
      head["content-security-policy"] = "sandbox allow-scripts";   // 直接被打开也进不了平台上下文
    }
    head["content-length"] = body.length;
    res.writeHead(200, head);
    res.end(body);
  }

  /** 往学生 HTML 里塞：window.__SAVE__ / __SHARED__ + 三行能用的「存档」 */
  function injectSaveApi(html, p, me) {
    const bag = { save: readSave(p.id, me.username), shared: readSave(p.id, "shared"), id: p.id };
    const tag = "<scr" + "ipt>window.__SAVE__=" + JSON.stringify(bag.save) +
      ";window.__SHARED__=" + JSON.stringify(bag.shared) + ";" +
      "window.存档={读:function(k,d){var v=(window.__SAVE__||{})[k];return v===undefined?d:v;}," +
      "写:function(k,v){(window.__SAVE__=window.__SAVE__||{})[k]=v;parent.postMessage({t:'projSave',k:k,v:v},'*');}};" +
      "window.公共={读:function(k,d){var v=(window.__SHARED__||{})[k];return v===undefined?d:v;}," +
      "写:function(k,v){(window.__SHARED__=window.__SHARED__||{})[k]=v;parent.postMessage({t:'projSave',scope:'shared',k:k,v:v},'*');}};" +
      "<\/scr" + "ipt>";
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
    return tag + html;
  }

  /** 发布/更新时的来源：要么一个文件夹/文件（path），要么一组散文件（paths） */
  function pickSources(me, body) {
    if (Array.isArray(body.paths) && body.paths.length) {
      if (body.paths.length > 60) return { error: "文件太多了（上限 60 个）", code: 400 };
      const list = [];
      for (const rel of body.paths) {
        const full = safeWorkspacePath(me, rel);
        if (!full) return { error: "路径不合法：" + rel, code: 400 };
        list.push({ full, rel: String(rel).replace(/\\/g, "/") });
      }
      return { list, src: null };
    }
    const src = safeWorkspacePath(me, body.path);
    return src ? { src, list: null } : { error: "路径不合法", code: 400 };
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
      if (p.hidden && !(isAdmin(me) || p.author === me.username)) {
        res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); res.end("<meta charset=utf-8><p>这个项目被下架了。"); return true;
      }
      if (!rest.length) {
        p.views = (p.views ?? 0) + 1; saveDb();               // 打开一次算一次（不做防刷）
        const embed = url.searchParams.get("embed") === "1";  // 嵌在广场详情里时不重复画顶栏
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(shellHtml(req, me, p, embed));
        return true;
      }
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
      let list = visible(me);
      if (["run", "read", "view"].includes(type)) list = list.filter((p) => p.type === type);
      list = list.slice().sort((a, b) => sort === "hot"
        ? (b.likes.length * 3 + b.views) - (a.likes.length * 3 + a.views)
        : b.updatedAt - a.updatedAt);
      return done(200, { projects: list.map(cardOf), sort, type, me: me.username, admin: isAdmin(me) });
    }

    // ── 详情 ──
    if (action === "item" && req.method === "GET") {
      const p = projectOf(url.searchParams.get("id") ?? "");
      if (!p || (p.hidden && !(isAdmin(me) || p.author === me.username))) return done(404, { error: "没有这个项目" });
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
      const title = clampText(body.title, MAX_TITLE) ||
        path.basename(src ?? (list[0].rel.split("/")[0] || "我的项目")).replace(/\.(html?|md)$/i, "");
      if (!title) return done(400, { error: "给它起个名字" });
      const type = ["run", "read", "view"].includes(body.type) ? body.type : undefined;
      // ── 同一个作者 + 同一个作品名 ⇒ 出**新版本**，不再新建（2026-09-26 修）──
      // 为什么：MCP 工具的说明书一直写着"同一个作品再发一次是发新版本"，
      // 但这条路径**每次都新建**，于是某位同学连发四次「我们班的生日墙」→ 广场上 4 条重复，
      // 而且他报的 bug 就是"重复发布变成了新建而不是更新版本"。
      // 规则取最稳的那个信号：作者自己 + 标题完全相同（隐藏的算新的，别把下架过的又捡回来）。
      const same = (db.projects ?? []).find((x) => x.author === me.username && x.title === title && !x.hidden);
      if (same) {
        try {
          pushVersion(same, list ? { sourcePaths: list, type } : { sourcePath: src, type }, body.note || "更新", me.username);
        } catch (e) { return done(400, { error: String(e.message ?? e) }); }
        saveDb();
        return done(200, { ok: true, updated: true, project: { ...cardOf(same), url: "/p/" + same.id } });
      }
      const id = "p-" + (++db.seq).toString(36) + crypto.randomBytes(2).toString("hex");
      const p = { id, author: me.username, authorName: me.displayName ?? me.username,
        title, desc: clampText(body.desc, MAX_DESC), type: type ?? "run", cover: null, entry: "index.html",
        version: 0, history: [], publishedAt: Date.now(), updatedAt: Date.now(),
        views: 0, likes: [], hidden: false, kind: "static", files: 0, bytes: 0 };
      try { pushVersion(p, list ? { sourcePaths: list, type } : { sourcePath: src, type }, "第一版", me.username); }
      catch (e) { fs.rmSync(path.join(PROJECTS, id), { recursive: true, force: true }); return done(400, { error: String(e.message ?? e) }); }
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
      try { pushVersion(p, list ? { sourcePaths: list, type: ["run", "read", "view"].includes(body.type) ? body.type : undefined }
        : { sourcePath: src, type: ["run", "read", "view"].includes(body.type) ? body.type : undefined },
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
      const parsed = await readBody(req);
      if (parsed.tooBig) return done(413, { error: "存档太大了（上限 64KB）" });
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
      return done(200, { projects: db.projects.length, hidden: db.projects.filter((p) => p.hidden).length,
        comments: db.comments.length, snapshotBytes, saves: usage });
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
  return { handle, DATA_DIR: DATA, _test: { shellHtml, pinInside, typeOfEntry, pickEntry, pickCover, loadDb, scanUses,
    projectOf, versionDir, copySnapshot, readSave, writeSave, savesUsageBytes, injectSaveApi } };
}
