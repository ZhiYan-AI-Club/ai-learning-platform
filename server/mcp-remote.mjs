/**
 * 远程 MCP + 设备码登录 —— 让社团电脑上的 dsh 直接连到平台工作区（2026-10-25）。
 *
 * 为什么要有它：
 *   平台现在这个 MCP（packages/platform-mcp）是 **stdio**、钥匙是**实例目录里的文件** ——
 *   只有平台自己起的容器/进程能用。社团电脑不在平台里，既没有那个文件，也读不到。
 *
 * 形态（刻意分成两半）：
 *   · 远程 MCP（Streamable HTTP）：`POST /mcp`，`Authorization: Bearer mcp_…`；
 *   · 登录授权：`/api/mcp/device/*` 设备码流程（RFC 8628 的最小实现），
 *     人在浏览器里用平台账号确认一次，电脑拿到一把可单独撤销的设备 token。
 *
 * 为什么不用标准 OAuth 跳转：dsh 的 MCP 客户端只认**静态 header**（README 里只有
 *   `transport: streamable-http` + `headers`），不会自己做授权跳转。设备码是唯一
 *   "既像登录、又能落进静态 header"的形态。
 *
 * 边界：
 *   · token 只存 sha256；明文只在轮询那一次返回；
 *   · 给工作区读写 + 模型额度（`model:chat`，2026-10-30 加：社团公用电脑要"登录一次，
 *     模型和工具一起能用"，见下面 SCOPES）。**仍然不给平台管理** —— 那部分只认管理员；
 *   · 设备 token 和 pk_ 钥匙是两条路：pk_ 生成即轮换、会把同学别处的钥匙踢下线，
 *     设备 token 每次独立、能单独撤销 —— 公用电脑必须用后者；
 *   · 下载走**签名链接**（10 分钟），不把大文件塞进 MCP 的 JSON-RPC；
 *   · 路径一律过平台的 safeWorkspacePath（越界、隐藏文件、软链接逃逸都不放行）。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
// 额度视图只此一份口径（学生看到的 hint/quotaNote 都在 llm-gateway 里定死）。
// 只 import 纯函数，不会启动网关。
import { quotaView } from "./llm-gateway.mjs";

const TOKENS = (root) => path.join(root, "data", "platform", "mcp-tokens.json");
const SECRET = (root) => path.join(root, "data", "platform", "mcp-secret");
const DEVICE_TTL_MS = 10 * 60 * 1000;
const POLL_MIN_MS = 2000;
const MAX_PUT = 4 * 1024 * 1024;
const MAX_MANIFEST_FILES = 2000;
const MAX_MANIFEST_BYTES = 100 * 1024 * 1024;
// 设备 token 能做的事。
// 2026-10-30 加 model:chat：社团公用电脑上，同学"登录一次"就该既能用工作区工具、
// 又能调模型网关 —— 否则要登录两遍（一遍拿 mcp_、一遍拿 pk_）。只加这一项，
// **平台管理权限一律不给**（那部分仍然只认管理员会话）。
// ⚠️ 已经发出去的旧 token 里没有这一项，所以网关那边是**按 scope 判**的不是按"有 token 就用"：
//    旧 token 继续能用 MCP 工具、调模型会 401 —— 要模型就得重新授权一次。
const SCOPES = ["workspace:read", "workspace:write", "model:chat", "repo:read", "repo:write", "project:publish"];
/** 调模型网关需要这一项（网关侧 server/app.mjs 的 startLlmGateway auth 用的同一串）*/
export const MODEL_SCOPE = "model:chat";

/**
 * 按 token 明文查设备记录（给 git 和 /api/repos 用，和 MCP 内部 userByToken 同一份存储）。
 * 单独导出的原因：mcp-remote 的 userByToken 在工厂闭包里，server/git-host.mjs 拿不到；
 * 这里只读不写，避免把 token 存储的实现扯进两个模块。
 */
export function lookupDeviceToken(root, token) {
  const t = String(token ?? "").trim();
  if (!t.startsWith("mcp_")) return null;
  let all;
  try { all = JSON.parse(fs.readFileSync(TOKENS(root), "utf8")); } catch { return null; }
  const h = sha(t);
  for (const [id, v] of Object.entries(all || {})) {
    if (!v?.hash) continue;
    const a = Buffer.from(v.hash, "utf8"), b = Buffer.from(h, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) continue;
    return { id, user: v.user, name: v.name, scopes: Array.isArray(v.scopes) ? v.scopes : [] };
  }
  return null;
}

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const now = () => Date.now();
const rand = (n = 24) => crypto.randomBytes(n).toString("base64url");
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // 去掉 0/O/1/I，手抄不会错

function jsonRes(res, code, body, extra = {}) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(JSON.stringify(body));
}
function readJson(req, limit = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", (c) => {
      n += c.length;
      if (n > limit) { reject(new Error("请求体太大了")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
    req.on("error", reject);
  });
}
function bearer(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
  return m ? m[1] : "";
}
function originOf(req) {
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim() || "http";
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "127.0.0.1");
  return proto + "://" + host;
}
function userCode() {
  const pick = () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  let s = "";
  for (let i = 0; i < 8; i++) s += pick();
  return s.slice(0, 4) + "-" + s.slice(4);
}
const normCode = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function createRemoteMcp({
  root, usersFile, findUser, loadUsers,
  workspaceRootsOf, safeWorkspacePath, kindOfFile, MIME,
  collectEntries, buildZip, log = console.log,
}) {
  // ── 设备码（只在内存；10 分钟不用就没了，重启丢一次可以接受）──
  const devices = new Map();      // device_code → 记录
  const byCode = new Map();       // 规范化 user_code → device_code
  const ipHits = new Map();       // ip → [ts]（防刷）

  function loadTokens() {
    try { const j = JSON.parse(fs.readFileSync(TOKENS(root), "utf8")); return j && typeof j === "object" ? j : {}; }
    catch { return {}; }
  }
  function saveTokens(j) {
    fs.mkdirSync(path.dirname(TOKENS(root)), { recursive: true });
    const tmp = TOKENS(root) + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, TOKENS(root));
  }
  function issueToken(user, name) {
    const token = "mcp_" + rand(32);
    const all = loadTokens();
    const id = "d-" + crypto.randomBytes(4).toString("hex");
    const rec = { user, name: String(name || "未命名电脑").slice(0, 40), scopes: SCOPES,
      prefix: token.slice(0, 10), hash: sha(token), createdAt: now(), lastUsedAt: null };
    all[id] = rec;
    saveTokens(all);
    return { id, token, rec };
  }
  const touched = new Map();
  function userByToken(token) {
    const t = String(token ?? "").trim();
    if (!t.startsWith("mcp_")) return null;
    const h = sha(t);
    const all = loadTokens();
    for (const [id, v] of Object.entries(all)) {
      if (!v?.hash) continue;
      const a = Buffer.from(v.hash, "utf8"), b = Buffer.from(h, "utf8");
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) continue;
      // lastUsedAt 每分钟最多写一次（和 api-keys 同一个理由：别每次请求都改盘）
      if ((touched.get(id) ?? 0) < now() - 60000) {
        touched.set(id, now());
        try { const j = loadTokens(); if (j[id]) { j[id].lastUsedAt = now(); saveTokens(j); } } catch {}
      }
      return { id, user: v.user, scopes: Array.isArray(v.scopes) ? v.scopes : SCOPES };
    }
    return null;
  }
  function meOf(username) {
    try { return findUser(loadUsers(usersFile), username) ?? null; } catch { return null; }
  }

  // ── 签名下载（不把大文件塞进 JSON-RPC）──
  function sign(u, ws, p, exp) {
    return crypto.createHmac("sha256", secret()).update([u, ws || "", p || "", exp].join("\n")).digest("base64url");
  }
  function secret() {
    try { return fs.readFileSync(SECRET(root), "utf8").trim(); } catch {}
    const s = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(SECRET(root)), { recursive: true });
    fs.writeFileSync(SECRET(root), s, { mode: 0o600 });
    return s;
  }
  function signedUrl(req, user, ws, p) {
    const exp = now() + 10 * 60 * 1000;
    const q = new URLSearchParams({ u: user, ws: ws || "", p: p || "", exp: String(exp), sig: sign(user, ws, p, exp) });
    return originOf(req) + "/api/mcp/blob?" + q.toString();
  }

  // ── 工具实现 ─────────────────────────────────────────────────────────────
  function pickWs(user, ws) {
    const list = workspaceRootsOf(user);
    const w = ws ? list.find((x) => x.id === ws || x.title === ws || (x.aliases || []).includes(ws))
      : (list.find((x) => x.primary) ?? list[0]);
    return { w, list };
  }

  function toolList(user, args = {}) {
    const { w, list } = pickWs(user, args.ws);
    if (!w) throw new Error("没有这个工作区");
    const rel = String(args.path ?? "").replace(/^\/+/, "");
    let full = w.dir;
    if (rel) {
      full = safeWorkspacePath(user, rel, w.id);
      if (!full) throw new Error("路径不合法");
    }
    let st; try { st = fs.statSync(full); } catch {
      if (!rel) return { workspaces: list.map((x) => ({ id: x.id, title: x.title, primary: !!x.primary })), ws: w.id, wsTitle: w.title, path: "", entries: [] };
      throw new Error("找不到这个路径");
    }
    const out = { workspaces: list.map((x) => ({ id: x.id, title: x.title, primary: !!x.primary })), ws: w.id, wsTitle: w.title, path: rel };
    if (!st.isDirectory()) {
      out.entries = [{ name: path.basename(full), dir: false, size: st.size, mtime: st.mtimeMs }];
      return out;
    }
    const depth = Math.max(0, Math.min(3, Number(args.depth ?? 1)));
    const entries = [];
    const walk = (dir, prefix, d) => {
      for (const name of fs.readdirSync(dir).sort()) {
        if (name.startsWith(".") || entries.length >= 400) continue;
        const f = path.join(dir, name);
        let s; try { s = fs.lstatSync(f); } catch { continue; }
        if (s.isSymbolicLink()) continue;
        entries.push({ name: prefix + name + (s.isDirectory() ? "/" : ""), dir: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, mtime: s.mtimeMs });
        if (s.isDirectory() && d > 0) walk(f, prefix + name + "/", d - 1);
      }
    };
    walk(full, "", depth);
    out.entries = entries;
    return out;
  }

  function toolRead(user, args = {}) {
    const rel = String(args.path ?? "");
    if (!rel) throw new Error("要给一个 path");
    const full = safeWorkspacePath(user, rel, args.ws);
    if (!full) throw new Error("路径不合法");
    const st = fs.statSync(full);
    if (st.isDirectory()) throw new Error("这是一个文件夹；用 workspace_list 看里面有什么");
    if (st.size > 1024 * 1024) throw new Error("文件超过 1MB，用 workspace_download 拿一个下载链接");
    const kind = kindOfFile(full);
    if (kind === "binary") return { path: rel, size: st.size, binary: true, hint: "二进制文件，用 workspace_download 下载" };
    return { path: rel, size: st.size, mtime: st.mtimeMs, text: fs.readFileSync(full, "utf8") };
  }

  function insideBase(base, full) {
    try {
      const realBase = fs.realpathSync(base);
      let dir = path.dirname(full);
      while (!fs.existsSync(dir) && dir !== base) dir = path.dirname(dir);
      const realDir = fs.realpathSync(dir);
      const rel = path.relative(realBase, realDir);
      return !(rel.startsWith("..") || path.isAbsolute(rel));
    } catch { return false; }
  }

  function toolPut(user, args = {}) {
    const rel = String(args.path ?? "").replace(/^\/+/, "");
    if (!rel) throw new Error("要给一个 path");
    const full = safeWorkspacePath(user, rel, args.ws);
    if (!full) throw new Error("路径不合法（不能是隐藏文件，也不能跑到工作区外面）");
    const base = pickWs(user, args.ws).w?.dir;
    if (!base) throw new Error("没有这个工作区");
    if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });   // 新账号还没有工作区目录
    if (!insideBase(base, full)) throw new Error("路径不合法");
    let data;
    try { data = String(args.encoding || "utf8") === "base64" ? Buffer.from(String(args.content ?? ""), "base64") : Buffer.from(String(args.content ?? ""), "utf8"); }
    catch { throw new Error("content 解不开"); }
    if (data.length > MAX_PUT) throw new Error("单次最多写 4MB；更大的文件请分块或用 git");
    let exists = false;
    try { const st = fs.lstatSync(full); if (st.isDirectory()) throw new Error("这里已经是个文件夹"); exists = true; } catch (e) { if (String(e.message).includes("文件夹")) throw e; }
    if (exists && args.overwrite !== true) throw new Error("文件已经存在；确认要覆盖就传 overwrite:true");
    if (exists && args.expectSha256) {
      const cur = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
      if (cur !== String(args.expectSha256)) throw new Error("平台上的这个文件已经变了（sha256 对不上）—— 先下载最新的再改");
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
    return { ok: true, path: rel, bytes: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex"), existed: exists };
  }

  function walkFiles(base, rel) {
    const root = rel ? path.join(base, ...rel.split("/").filter(Boolean)) : base;
    if (!fs.existsSync(root)) {
      if (!rel) return { files: [], bytes: 0 };     // 空工作区：清单就是空的，不报错
      throw new Error("找不到这个路径");
    }
    const files = [];
    let bytes = 0;
    const walk = (dir, prefix) => {
      for (const name of fs.readdirSync(dir).sort()) {
        if (name.startsWith(".")) continue;
        if (files.length >= MAX_MANIFEST_FILES) return;
        const full = path.join(dir, name);
        let st; try { st = fs.lstatSync(full); } catch { continue; }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) { walk(full, prefix + name + "/"); continue; }
        if (!st.isFile()) continue;
        if (bytes + st.size > MAX_MANIFEST_BYTES) return;
        bytes += st.size;
        files.push({ path: prefix + name, size: st.size, mtime: st.mtimeMs,
          sha256: crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex") });
      }
    };
    walk(root, rel ? rel.replace(/\/+$/, "") + "/" : "");
    return { files, bytes };
  }

  function toolManifest(user, args = {}) {
    const { w } = pickWs(user, args.ws);
    if (!w) throw new Error("没有这个工作区");
    const rel = String(args.path ?? "").replace(/^\/+/, "");
    if (rel && !safeWorkspacePath(user, rel, w.id)) throw new Error("路径不合法");
    const got = walkFiles(w.dir, rel);
    return { ws: w.id, wsTitle: w.title, generatedAt: now(), files: got.files, bytes: got.bytes };
  }

  const TOOLS = [
    {
      name: "whoami",
      description: "看这台电脑现在以谁的身份连着平台工作区（设备 token 对应哪个账号、有哪些权限）。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      // 2026-11-07 加：社团电脑的设置页要显示"今天还剩多少"，而额度接口只认浏览器 cookie
      // （见 app.mjs 的 currentUser）—— 设备 token 只在模型网关上被接受。
      // 与其让宿主在内存里留一张完整会话，不如把这份数据做成 MCP 工具：
      // 走的还是设备 token 这条已经审过的路，顺带 AI 自己也能回答"我还剩多少额度"。
      name: "quota",
      description: "看这个账号今天还剩多少强模型额度（token）：已用/上限/剩余、是否已经降级走免费通道、几点恢复。" +
        "只回自己的数，不排名、不比较。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "workspace_list",
      description: "列出平台工作区里的文件和文件夹。不传 ws 就是主工作区；路径是相对工作区的（比如 `我的作品/贪吃蛇`）。" +
        "返回里带 workspaces（这个账号有几个工作区），学生多工作区时先看它。",
      inputSchema: {
        type: "object",
        properties: {
          ws: { type: "string", description: "工作区 id 或标题（可选）" },
          path: { type: "string", description: "相对路径；不填 = 工作区根目录" },
          depth: { type: "number", description: "往下展开几层（默认 1，最多 3）" },
        },
      },
    },
    {
      name: "workspace_read",
      description: "读工作区里的一个文本文件（≤1MB）。图片/视频/压缩包这类二进制用 workspace_download。",
      inputSchema: { type: "object", properties: {
        path: { type: "string", description: "相对工作区根目录的路径" },
        ws: { type: "string", description: "工作区 id 或标题（可选）" },
      }, required: ["path"] },
    },
    {
      name: "workspace_download",
      description: "拿一个**签名下载链接**（10 分钟有效），可以下载单个文件或整个文件夹（zip）。" +
        "拿到 URL 后用本机的 curl/wget 下载，不要把大文件内容塞回对话。",
      inputSchema: { type: "object", properties: {
        path: { type: "string", description: "要下载的文件/文件夹；不填 = 整个工作区" },
        ws: { type: "string", description: "工作区 id 或标题（可选）" },
      } },
    },
    {
      name: "workspace_upload",
      description: "把文本或 base64 内容写成工作区里的一个文件（≤4MB）。默认**不覆盖**已存在的文件；" +
        "同步场景可以带 expectSha256（平台上的版本和你手上的一致才写），避免覆盖别人刚改的内容。",
      inputSchema: { type: "object", properties: {
        path: { type: "string", description: "写到哪个相对路径" },
        content: { type: "string", description: "文件内容；encoding=base64 时是 base64" },
        encoding: { type: "string", enum: ["utf8", "base64"], description: "默认 utf8" },
        ws: { type: "string", description: "工作区 id 或标题（可选）" },
        overwrite: { type: "boolean", description: "允许覆盖已有文件" },
        expectSha256: { type: "string", description: "平台当前版本的 sha256（防止覆盖别人的改动）" },
      }, required: ["path", "content"] },
    },
    {
      name: "workspace_manifest",
      description: "列出一棵子树的清单（路径、大小、mtime、sha256），用来和本地目录比差异、决定要同步哪些文件。" +
        "最多 2000 个文件、100MB。",
      inputSchema: { type: "object", properties: {
        ws: { type: "string", description: "工作区 id 或标题（可选）" },
        path: { type: "string", description: "只列这个子目录（可选）" },
      } },
    },
  ];

  function callTool(name, args, auth, req) {
    if (name === "whoami") return { user: auth.user, scopes: auth.scopes, device: auth.id };
    const me = meOf(auth.user);
    if (!me) throw new Error("这个账号已经不在了");
    // 额度是"自己的数"，用设备 token 的账号去读，不接受任何指定别人的参数
    if (name === "quota") return { user: auth.user, ...quotaView(root, auth.user) };
    if (name === "workspace_list") return toolList(me, args);
    if (name === "workspace_read") return toolRead(me, args);
    if (name === "workspace_manifest") return toolManifest(me, args);
    if (name === "workspace_upload") return toolPut(me, args);
    if (name === "workspace_download") {
      const { w } = pickWs(me, args.ws);
      if (!w) throw new Error("没有这个工作区");
      const rel = String(args.path ?? "").replace(/^\/+/, "");
      if (rel && !safeWorkspacePath(me, rel, w.id)) throw new Error("路径不合法");
      return { url: signedUrl(req, me.username, w.id, rel), expiresIn: 600,
        hint: "用 curl -L -o 文件名 '<url>' 下载；链接过期就再调一次这个工具。" };
    }
    throw new Error("没有这个工具：" + name);
  }

  // ── MCP（Streamable HTTP，JSON 响应；不维持会话）───────────────────────
  function rpcResult(msg, auth, req) {
    const id = msg.id;
    const method = String(msg.method ?? "");
    if (method === "initialize") {
      const want = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18";
      return { jsonrpc: "2.0", id, result: {
        protocolVersion: want,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "platform-workspace", version: "1.0.0" },
        instructions: "这是平台工作区的只读/读写工具。下载大文件用 workspace_download 拿链接再 curl。",
      } };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    if (method === "tools/call") {
      const name = String(msg.params?.name ?? "");
      const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};
      try {
        const out = callTool(name, args, auth, req);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } };
      } catch (e) {
        return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] } };
      }
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: "不支持的方法：" + method } };
  }

  async function handleMcp(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" }).end('{"error":"MCP 只接受 POST"}');
      return true;
    }
    const token = bearer(req);
    const auth = userByToken(token);
    if (!auth) {
      jsonRes(res, 401, { error: "设备未授权：先在平台执行登录授权（看 /device.html）" }, { "www-authenticate": 'Bearer realm="platform-mcp"' });
      return true;
    }
    let body;
    try { body = await readJson(req, 8 * 1024 * 1024); } catch (e) { jsonRes(res, 413, { error: String(e.message) }); return true; }
    // 批量请求（协议允许数组）—— 一次回一个数组
    if (Array.isArray(body)) {
      const out = body.filter((m) => m && typeof m === "object" && m.id !== undefined).map((m) => rpcResult(m, auth, req));
      jsonRes(res, 200, out);
      return true;
    }
    if (!body || typeof body !== "object") { jsonRes(res, 400, { error: "不是 JSON-RPC" }); return true; }
    if (body.id === undefined) { res.writeHead(202).end(); return true; }   // notification
    jsonRes(res, 200, rpcResult(body, auth, req));
    return true;
  }

  // ── 设备码 ───────────────────────────────────────────────────────────────
  function rate(ip) {
    const t = now();
    const arr = (ipHits.get(ip) ?? []).filter((x) => x > t - 60000);
    arr.push(t); ipHits.set(ip, arr);
    return arr.length <= 12;
  }

  async function handleDeviceCode(req, res) {
    const ip = req.socket.remoteAddress || "?";
    if (!rate(ip)) { jsonRes(res, 429, { error: "太频繁了，等一分钟再试" }); return true; }
    const body = await readJson(req, 64 * 1024).catch(() => ({}));
    let code, tries = 0;
    do { code = userCode(); tries++; } while (byCode.has(normCode(code)) && tries < 20);
    const device = { code: rand(24), userCode: code, name: String(body.name || "").slice(0, 40),
      at: now(), status: "pending", interval: POLL_MIN_MS, lastPoll: 0, user: null, token: null, tokenId: null };
    devices.set(device.code, device);
    byCode.set(normCode(code), device.code);
    // 顺手清掉过期的
    for (const [k, d] of devices) if (d.at < now() - DEVICE_TTL_MS) { devices.delete(k); byCode.delete(normCode(d.userCode)); }
    const origin = originOf(req);
    jsonRes(res, 200, {
      device_code: device.code, user_code: code, expires_in: Math.floor(DEVICE_TTL_MS / 1000), interval: 2,
      verification_uri: origin + "/device.html",
      verification_uri_complete: origin + "/device.html?code=" + encodeURIComponent(code),
    });
    return true;
  }

  async function handleDeviceToken(req, res) {
    const body = await readJson(req, 64 * 1024).catch(() => ({}));
    const d = devices.get(String(body.device_code ?? ""));
    if (!d) { jsonRes(res, 400, { error: "invalid_grant" }); return true; }
    if (d.at < now() - DEVICE_TTL_MS) { jsonRes(res, 400, { error: "expired_token" }); return true; }
    if (now() - (d.lastPoll || 0) < d.interval) { jsonRes(res, 429, { error: "slow_down" }); return true; }
    d.lastPoll = now();
    if (d.status !== "approved") { jsonRes(res, 400, { error: "authorization_pending" }); return true; }
    const out = { access_token: d.token, token_type: "Bearer", scope: SCOPES.join(" "), user: d.user, name: d.name, token_id: d.tokenId };
    devices.delete(d.code); byCode.delete(normCode(d.userCode));
    jsonRes(res, 200, out);
    return true;
  }

  async function handleDeviceApprove(req, res, me) {
    const body = await readJson(req, 64 * 1024).catch(() => ({}));
    const key = byCode.get(normCode(body.user_code));
    const d = key ? devices.get(key) : null;
    if (!d) { jsonRes(res, 404, { error: "这个代码不对，或者已经过期了（10 分钟内有效）" }); return true; }
    if (d.at < now() - DEVICE_TTL_MS) { jsonRes(res, 400, { error: "代码过期了，重新生成一个" }); return true; }
    if (d.status === "approved" && d.user !== me.username) { jsonRes(res, 409, { error: "这个代码已经被别人用掉了" }); return true; }
    if (d.status !== "approved") {
      const name = String(body.name || d.name || me.displayName || me.username).slice(0, 40);
      const made = issueToken(me.username, name);
      d.status = "approved"; d.user = me.username; d.token = made.token; d.tokenId = made.id; d.name = name;
      log("[mcp] " + me.username + " 授权了一台设备：" + name);
    }
    jsonRes(res, 200, { ok: true, user: me.username, name: d.name, token_id: d.tokenId });
    return true;
  }

  function listTokens(me) {
    const all = loadTokens();
    return Object.entries(all).filter(([, v]) => v?.user === me.username).map(([id, v]) => ({
      id, name: v.name, prefix: v.prefix, scopes: v.scopes, createdAt: v.createdAt, lastUsedAt: v.lastUsedAt,
    })).sort((a, b) => b.createdAt - a.createdAt);
  }

  // ── 同步用的 HTTP 接口（给命令行 / 其他客户端；和 MCP 同一把 token）──
  async function handleSyncApi(req, res, url, auth) {
    const me = meOf(auth.user);
    if (!me) { jsonRes(res, 401, { error: "账号不存在" }); return true; }
    if (url.pathname === "/api/mcp/sync/manifest") {
      jsonRes(res, 200, toolManifest(me, { ws: url.searchParams.get("ws"), path: url.searchParams.get("path") || "" }));
      return true;
    }
    if (url.pathname === "/api/mcp/sync/get") {
      const rel = url.searchParams.get("path") || "";
      const full = safeWorkspacePath(me, rel, url.searchParams.get("ws"));
      if (!full) { jsonRes(res, 400, { error: "路径不合法" }); return true; }
      let st; try { st = fs.statSync(full); } catch { jsonRes(res, 404, { error: "文件不存在" }); return true; }
      if (st.isDirectory()) { jsonRes(res, 400, { error: "这是文件夹，用 /api/mcp/blob 打包" }); return true; }
      if (st.size > MAX_PUT) {
        // 大文件不让 JSON 扛：给一个 10 分钟的签名链接，客户端自己流式下
        const w = pickWs(me, url.searchParams.get("ws")).w;
        jsonRes(res, 200, { path: rel, size: st.size, mtime: st.mtimeMs, url: signedUrl(req, me.username, w.id, rel) });
        return true;
      }
      const data = fs.readFileSync(full);
      jsonRes(res, 200, { path: rel, size: st.size, mtime: st.mtimeMs,
        sha256: crypto.createHash("sha256").update(data).digest("hex"), encoding: "base64", data: data.toString("base64") });
      return true;
    }
    if (url.pathname === "/api/mcp/sync/put" && req.method === "POST") {
      const body = await readJson(req).catch(() => null);
      if (!body) { jsonRes(res, 413, { error: "请求体太大或不是 JSON" }); return true; }
      try { jsonRes(res, 200, toolPut(me, body)); }
      catch (e) { jsonRes(res, 400, { error: String(e?.message ?? e) }); }
      return true;
    }
    return false;
  }

  // ── 签名下载 ─────────────────────────────────────────────────────────────
  function handleBlob(req, res, url) {
    const u = url.searchParams.get("u") || "";
    const ws = url.searchParams.get("ws") || "";
    const p = url.searchParams.get("p") || "";
    const exp = Number(url.searchParams.get("exp") || 0);
    const sig = url.searchParams.get("sig") || "";
    if (!u || !exp || exp < now()) { res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("链接过期了\n"); return true; }
    const want = sign(u, ws, p, exp);
    const a = Buffer.from(want), b = Buffer.from(sig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { res.writeHead(403).end("签名不对\n"); return true; }
    const me = meOf(u);
    if (!me) { res.writeHead(404).end("没有这个账号\n"); return true; }
    const { w } = pickWs(me, ws);
    if (!w) { res.writeHead(404).end("没有这个工作区\n"); return true; }
    let full = w.dir;
    if (p) {
      full = safeWorkspacePath(me, p, w.id);
      if (!full) { res.writeHead(400).end("路径不合法\n"); return true; }
    }
    let st; try { st = fs.statSync(full); } catch { res.writeHead(404).end("文件不在了\n"); return true; }
    if (st.isDirectory() || !p) {
      const segs = p ? p.split("/").filter(Boolean) : [];
      const got = collectEntries({ base: w.dir, segs });
      if (got.error) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(got.error + "\n"); return true; }
      const zip = buildZip(got.entries);
      const name = (segs.length ? segs[segs.length - 1] : w.title || "workspace") + ".zip";
      res.writeHead(200, { "content-type": "application/zip", "content-length": zip.length,
        "content-disposition": 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(name), "cache-control": "no-store" });
      res.end(zip);
      return true;
    }
    const ext = path.extname(full).slice(1).toLowerCase();
    res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream", "content-length": st.size,
      "content-disposition": 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(path.basename(full)), "cache-control": "no-store" });
    fs.createReadStream(full).pipe(res);
    return true;
  }

  // ── 对外入口 ─────────────────────────────────────────────────────────────
  /** 登录之前就能走的（MCP 自己带 token）*/
  async function handlePublic(req, res, url) {
    const p = url.pathname;
    if (p === "/mcp") return handleMcp(req, res);
    if (p === "/api/mcp/device/code" && req.method === "POST") return handleDeviceCode(req, res);
    if (p === "/api/mcp/device/token" && req.method === "POST") return handleDeviceToken(req, res);
    // 设备**自己**退出登录时用：拿它手里的 token 把自己那条记录删掉。
    // 为什么不复用 /api/mcp/tokens/revoke：那条要求 cookie 或 pk_ 钥匙（人在浏览器里操作），
    // 而公用电脑退出时恰恰已经没有登录态了 —— 只剩这把 token。少这一个口子，
    // "退出即销毁"就只能靠人记得去网页上点一下，等于没做。
    // 它只能删**自己**（按 token 反查 id），不能删别人的。
    if (p === "/api/mcp/device/revoke-self" && req.method === "POST") {
      const self = userByToken(bearer(req));
      if (!self) { jsonRes(res, 401, { error: "设备 token 无效或已撤销" }); return true; }
      const all = loadTokens();
      delete all[self.id];
      saveTokens(all);
      jsonRes(res, 200, { ok: true, revoked: self.id });
      return true;
    }
    if (p === "/api/mcp/blob") return handleBlob(req, res, url);
    if (p.startsWith("/api/mcp/sync/")) {
      const auth = userByToken(bearer(req));
      if (!auth) { jsonRes(res, 401, { error: "设备 token 无效或已撤销" }); return true; }
      return (await handleSyncApi(req, res, url, auth)) || (jsonRes(res, 404, { error: "没有这个接口" }), true);
    }
    return false;
  }

  /** 登录之后（浏览器 cookie / 平台钥匙）*/
  async function handlePrivate(req, res, url, me) {
    const p = url.pathname;
    if (p === "/api/mcp/device/approve" && req.method === "POST") return handleDeviceApprove(req, res, me);
    if (p === "/api/mcp/tokens" && req.method === "GET") { jsonRes(res, 200, { tokens: listTokens(me) }); return true; }
    if (p === "/api/mcp/tokens/revoke" && req.method === "POST") {
      const body = await readJson(req, 64 * 1024).catch(() => ({}));
      const all = loadTokens();
      if (all[body.id]?.user === me.username) { delete all[body.id]; saveTokens(all); }
      jsonRes(res, 200, { ok: true, tokens: listTokens(me) });
      return true;
    }
    return false;
  }

  return {
    handlePublic, handlePrivate,
    // 给模型网关用：判断一把 mcp_ 令牌是谁、带哪些 scope。
    // 网关那边**必须在同一个进程里查**，不能自己读文件 —— 两处各读一份就会有一边看不到新授权的令牌。
    userByToken,
    _test: { userByToken, issueToken, sign, toolList, toolPut, toolManifest },
  };
}
