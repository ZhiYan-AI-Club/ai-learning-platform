/**
 * 平台内 Git —— 社团协作的地基（见 doc/多人协作-Git-方案.md）。
 *
 * 干三件事：
 *   1. 管仓库元数据：data/git/repos.json + data/git/repos/<id>.git（裸仓）
 *   2. Git 智能 HTTP：/git/<id>.git/...  →  spawn `git http-backend`（CGI），让容器里的 git 能 clone/push
 *   3. 给网页用的只读 REST：列表 / 建仓 / 文件树 / 提交历史 / 文件内容
 *
 * 认证：
 *   · Git：HTTP Basic，用户名=账号、密码=平台 token（平台现有那套，关台即失效）
 *   · 网页：沿用 cookie（在 app.mjs 的登录门之后）
 *
 * 安全（沿用平台一贯规矩）：
 *   · 只 `execFile`/`spawn` 参数数组，绝不拼 shell
 *   · 仓库目录只认 `r-` + 6 位十六进制，挡路径穿越
 *   · 裸仓关掉 hooks；`http.receivepack` 显式打开，写权限在网关先查
 *   · 不打印 token；错误回人话
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import zlib from "node:zlib";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { userByToken } from "./platform-token.mjs";
// 长期 API 钥匙（pk_…）：社团电脑不开工作台也能 clone/push，见 api-keys.mjs 顶部
import { userByApiKey } from "./api-keys.mjs";
// 设备码登录发出来的 mcp_ 钥匙（每台电脑一把、可单独吊销）——给 aip CLI 用
import { lookupDeviceToken } from "./mcp-remote.mjs";
// 组长邀请组员 → 落到收件人自己的消息通知里（见 server/notify.mjs）
import { pushNotify, markReadByData, dropByData } from "./notify.mjs";
// 「功能图」是一份**可编辑的结构化数据**：AI 只提建议、人能改、归属由路径现算（见 server/graph.mjs）
import { graphView, readGraph, saveGraph, saveManual, aiGenerateGraph, aiSuggestPatch, applyPatch, ingestTrailers } from "./graph.mjs";

const pexec = promisify(execFile);
const ID_RE = /^r-[a-z0-9]{6}$/;
const MAX_TEXT = 512 * 1024;          // 网页里看单文件的上限（再大只提示去工作台）

const reposDir = (root) => path.join(root, "data", "git", "repos");
const metaFile = (root) => path.join(root, "data", "git", "repos.json");
const bareDir = (root, id) => path.join(reposDir(root), id + ".git");

/** 跑一条 git 命令，返回 stdout（文本） */
async function git(args, opts = {}) {
  const { stdout } = await pexec("git", args, { maxBuffer: 32 * 1024 * 1024, ...opts });
  return String(stdout);
}

// ── 元数据 ───────────────────────────────────────────────────────────────

export function loadRepos(root) {
  try {
    const j = JSON.parse(fs.readFileSync(metaFile(root), "utf8"));
    if (j && Array.isArray(j.repos)) return j;
  } catch {}
  return { version: 1, repos: [] };
}
function saveRepos(root, j) {
  fs.mkdirSync(path.dirname(metaFile(root)), { recursive: true });
  fs.writeFileSync(metaFile(root), JSON.stringify(j, null, 2));
}
export function findRepo(root, id) {
  if (!ID_RE.test(String(id ?? ""))) return null;
  return loadRepos(root).repos.find((r) => r.id === id) ?? null;
}

/** 角色的"能力"归并：owner/admin → admin；write → write；read → read；都不是 → null */
export function roleOf(repo, user, isAdmin = false) {
  if (!repo || repo.archived) return null;
  if (isAdmin) return "admin";
  if (repo.owner === user) return "admin";
  const m = (repo.members ?? []).find((x) => x.user === user);
  if (m) return m.role === "owner" || m.role === "admin" ? "admin" : m.role === "write" ? "write" : "read";
  if (repo.visibility === "public") return "read";
  return null;
}
export const canRead = (repo, user, isAdmin) => roleOf(repo, user, isAdmin) != null;
export const canWrite = (repo, user, isAdmin) => {
  const r = roleOf(repo, user, isAdmin);
  return r === "write" || r === "admin";
};

/**
 * 建仓：先建裸仓，再写元数据。
 * @returns {Promise<object>} 仓库记录
 */
export async function createRepo(root, { owner, name, desc, visibility }) {
  const nm = String(name ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (nm.length < 1) throw new Error("项目得有个名字");
  let id;
  for (let i = 0; i < 5; i++) { id = "r-" + crypto.randomBytes(3).toString("hex"); if (!findRepo(root, id)) break; }
  const dir = bareDir(root, id);
  fs.mkdirSync(dir, { recursive: true });
  // 裸仓 + 允许推送 + 关 hooks（hooking 是任意代码执行的口子，平台不需要）
  await git(["init", "--bare", "--initial-branch=main", dir]);
  await git(["-C", dir, "config", "http.receivepack", "true"]);
  await git(["-C", dir, "config", "core.hooksPath", "/dev/null"]);
  const repo = {
    id, owner, name: nm, desc: String(desc ?? "").trim().slice(0, 90),
    visibility: visibility === "public" ? "public" : "private",
    defaultBranch: "main",
    members: [{ user: owner, role: "owner" }],
    createdAt: Date.now(), lastPushAt: null, archived: false,
  };
  const j = loadRepos(root);
  j.repos.unshift(repo);
  saveRepos(root, j);
  return repo;
}

/** 我能不能看的仓库（自己的 + 别人公开的） */
export function reposFor(root, user, isAdmin = false) {
  return loadRepos(root).repos
    .filter((r) => !r.archived && canRead(r, user, isAdmin))
    .map((r) => ({ ...r, role: roleOf(r, user, isAdmin), isMine: r.owner === user }));
}

// ── 仓库 → 项目广场（2026-10-25）──────────────────────────────────────────
// 为什么放在 Git 这一侧：推上来的东西要**先变成一份目录树**，广场才能给它出快照；
// 而只有这里知道怎么从裸仓里安全地取出一棵树（不 checkout、不改仓状态、不跑钩子）。
let plazaPublisher = null;
/** app.mjs 注入：({repo, dir, projectId, by, note}) → 广场卡片 */
export function setPlazaPublisher(fn) { plazaPublisher = fn; }

export const MAX_EXPORT_BYTES = 60 * 1024 * 1024;   // 解包上限（广场自身还有 20MB 的静态项目上限）

/** tar 头里的 C 字符串（以 \0 结尾或到 len 为止） */
function tarStr(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return (end >= 0 ? slice.subarray(0, end) : slice).toString("utf8");
}

/**
 * 把某个提交的整棵树导出到 dest（`git archive` → 手写 tar 解包）。
 * 为什么不用 `git worktree add`：裸仓加工作区会改仓库状态，还会和并发的 push 抢锁。
 * 只收普通文件；软链接、子模块、设备文件一律跳过（广场是静态站点，不需要它们）。
 */
export async function exportRepoTree(root, repo, ref, dest) {
  const dir = bareDir(root, repo.id);
  const { stdout } = await pexec("git", ["-C", dir, "archive", "--format=tar", ref], { maxBuffer: MAX_EXPORT_BYTES, encoding: "buffer" });
  const buf = stdout;
  fs.mkdirSync(dest, { recursive: true });
  let off = 0, wrote = 0, bytes = 0, pendingName = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;                  // 两个全零块 = 结束
    const rawName = tarStr(header, 0, 100);
    const prefix = tarStr(header, 345, 155);
    const size = parseInt(tarStr(header, 124, 12).trim() || "0", 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = off + 512;
    if (dataStart + size > buf.length) throw new Error("仓库打包内容不完整");
    const data = buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    // PAX / GNU 长文件名：真正的路径在下一条记录上
    if (type === "x" || type === "g") {
      const text = data.toString("utf8");
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text);
      if (m && type === "x") pendingName = m[1];
      continue;
    }
    if (type === "L") { pendingName = data.toString("utf8").replace(/\0+$/, ""); continue; }

    const name = (pendingName ?? ((prefix ? prefix + "/" : "") + rawName)).replace(/\\/g, "/");
    pendingName = null;
    if (!name || name.startsWith("/") || name.split("/").includes("..")) continue;
    if (type === "5") { fs.mkdirSync(path.join(dest, name), { recursive: true }); continue; }
    if (type !== "0" && type !== "\0") continue;               // 软链接/子模块/其它：跳过

    bytes += size;
    if (bytes > MAX_EXPORT_BYTES) throw new Error("这个仓库太大了，装不进一个广场作品");
    const out = path.join(dest, name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    wrote++;
  }
  if (!wrote) throw new Error("这个分支是空的（还没有文件）");
  return wrote;
}

/** 同一个仓库的发布串行化：两个人同时 push 时，不能同时往广场写版本 */
const plazaQueues = new Map();

async function syncPlaza(root, repoId, { by, note } = {}) {
  if (!plazaPublisher) return null;
  const repo = findRepo(root, repoId);
  if (!repo?.plaza?.projectId) return null;
  const head = await revParse(bareDir(root, repoId), repo.plaza.branch);
  if (!head) throw new Error("分支「" + repo.plaza.branch + "」不在了");
  if (head === repo.plaza.lastCommit) return null;            // 没有新提交，不出重复版本
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-"));
  try {
    await exportRepoTree(root, repo, head, dir);
    const card = await plazaPublisher({
      repo, ref: head, dir, projectId: repo.plaza.projectId, by, note: note || "Git 推送",
    });
    const j = loadRepos(root);
    const r = j.repos.find((x) => x.id === repoId);
    if (r?.plaza) {
      r.plaza.lastCommit = head; r.plaza.lastAt = Date.now(); r.plaza.error = null;
      saveRepos(root, j);
    }
    return card;
  } catch (e) {
    // 发布失败**不能影响 push**（代码已经安全进仓了），但要让作者在仓库页看得见原因
    try {
      const j = loadRepos(root);
      const r = j.repos.find((x) => x.id === repoId);
      if (r?.plaza) { r.plaza.error = String(e?.message ?? e).slice(0, 300); saveRepos(root, j); }
    } catch {}
    throw e;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 推成功后调用：不阻塞响应，失败只记日志 + 仓库页提示 */
export function queuePlazaSync(root, repoId, opts = {}) {
  const prev = plazaQueues.get(repoId) ?? Promise.resolve();
  const next = prev
    .then(() => syncPlaza(root, repoId, opts))
    .catch((e) => { console.log("[plaza] 自动发布失败（代码本身已进仓）：" + String(e?.message ?? e)); })
    .finally(() => { if (plazaQueues.get(repoId) === next) plazaQueues.delete(repoId); });
  plazaQueues.set(repoId, next);
  return next;
}

// ── 只读视图（给网页）─────────────────────────────────────────────────────

const NO_SHA = /^0+$/;
async function revParse(dir, ref) {
  try { return (await git(["-C", dir, "rev-parse", "--verify", ref + "^{commit}"])).trim(); }
  catch { return null; }
}

/** 仓库概览：默认分支、最近一次提交、分支列表、README（有的话） */
export async function repoView(root, repo) {
  const dir = bareDir(root, repo.id);
  const branches = (await git(["-C", dir, "for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .catch(() => "")).split("\n").map((s) => s.trim()).filter(Boolean);
  const head = await revParse(dir, repo.defaultBranch) || (branches[0] ? await revParse(dir, branches[0]) : null);
  let latest = null;
  if (head) {
    const out = await git(["-C", dir, "log", "-1", "--format=%H%x00%h%x00%s%x00%an%x00%at", head]);
    const [sha, short, subject, author, at] = out.replace(/\n$/, "").split("\0");
    latest = { sha, short, subject, author, at: Number(at) * 1000 };
  }
  let readme = null;
  for (const name of ["README.md", "readme.md", "README.markdown", "README.txt", "README"]) {
    try {
      const text = await git(["-C", dir, "show", repo.defaultBranch + ":" + name]);
      readme = { path: name, text: text.slice(0, MAX_TEXT) };
      break;
    } catch {}
  }
  const clonePath = "/git/" + repo.id + ".git";
  return { repo, clonePath, branches, defaultBranch: repo.defaultBranch, latest, readme, empty: !head };
}

/** 文件树（一层） */
export async function repoTree(root, repo, ref, sub = "") {
  const dir = bareDir(root, repo.id);
  const spec = String(ref || repo.defaultBranch) + ":" + String(sub || "").replace(/^\/+/, "");
  const out = await git(["-C", dir, "ls-tree", spec]);
  const entries = out.split("\n").filter(Boolean).map((line) => {
    const [meta, name] = line.split("\t");
    const [, type] = meta.split(" ");
    return { name, type };
  });
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "zh") : a.type === "tree" ? -1 : 1));
  return { ref: ref || repo.defaultBranch, path: sub || "", entries };
}

/** 文件内容（文本才给，二进制/超大给提示） */
export async function repoBlob(root, repo, ref, file) {
  const dir = bareDir(root, repo.id);
  const spec = String(ref || repo.defaultBranch) + ":" + String(file || "").replace(/^\/+/, "");
  let buf;
  try { buf = await pexec("git", ["-C", dir, "show", spec], { maxBuffer: MAX_TEXT + 1024 }).then((r) => r.stdout); }
  catch (e) { throw new Error("读不到这个文件（路径对吗？）"); }
  const binary = buf.includes(0);
  const size = buf.length;
  if (binary) return { path: file, size, binary: true, text: null };
  return { path: file, size, binary: false, text: buf.toString("utf8").slice(0, MAX_TEXT) };
}

/** 提交历史 */
export async function repoCommits(root, repo, ref, limit = 30) {
  const dir = bareDir(root, repo.id);
  const n = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const out = await git(["-C", dir, "log", "-n", String(n), "--format=%H%x00%h%x00%s%x00%an%x00%at", String(ref || repo.defaultBranch)]);
  const commits = out.split("\n").filter(Boolean).map((line) => {
    const [sha, short, subject, author, at] = line.split("\0");
    return { sha, short, subject, author, at: Number(at) * 1000 };
  });
  return { ref: ref || repo.defaultBranch, commits };
}

// ── Git 智能 HTTP（/git/…）───────────────────────────────────────────────

function basicToken(req) {
  const m = /^Basic\s+(.+)$/i.exec(String(req.headers.authorization ?? ""));
  if (!m) return null;
  let decoded;
  try { decoded = Buffer.from(m[1], "base64").toString("utf8"); } catch { return null; }
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  return { user: decoded.slice(0, i), token: decoded.slice(i + 1) };
}

function readReqBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseCgi(buf) {
  let idx = buf.indexOf("\r\n\r\n"), len = 4;
  const alt = buf.indexOf("\n\n");
  if (idx < 0 || (alt >= 0 && alt < idx)) { idx = alt; len = 2; }
  if (idx < 0) return { status: 200, headers: {}, body: buf };
  const head = buf.slice(0, idx).toString("utf8");
  const body = buf.slice(idx + len);
  let status = 200; const headers = {};
  for (const line of head.split(/\r?\n/)) {
    if (!line) continue;
    const c = line.indexOf(":");
    if (c < 0) continue;
    const k = line.slice(0, c).trim(), v = line.slice(c + 1).trim();
    if (k.toLowerCase() === "status") status = Number(v.split(" ")[0]) || 200;
    else headers[k] = v;
  }
  return { status, headers, body };
}

function gitExecPath() {
  const p = process.env.PLATFORM_GIT_EXEC_PATH;
  if (p) return p;
  return path.join(path.dirname(process.execPath), "..", "libexec");   // 占位，下面用 --exec-path 覆盖
}
async function gitBackendPath() {
  if (process.env.PLATFORM_GIT_HTTP_BACKEND) return process.env.PLATFORM_GIT_HTTP_BACKEND;
  try { const p = (await git(["--exec-path"])).trim(); return path.join(p, "git-http-backend"); }
  catch { return "git-http-backend"; }
}

/** 一条不经平台的直接 clone/push 地址（页面显示用） */
export function cloneUrlFor(req, repo) {
  const proto = (req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = req.headers.host || "127.0.0.1:9000";
  return proto + "://" + host + "/git/" + repo.id + ".git";
}

/**
 * 处理 /git/<id>.git/…：Basic 认证 → 权限 → spawn git http-backend → 原样回。
 * 必须在 app.mjs 的"以下都要登录"之前调用（git 客户端不带 cookie）。
 */
export async function serveGitHttp(root, req, res, { isAdmin = () => false } = {}) {
  const cred = basicToken(req);
  // 三种钥匙都认：工作台那把（关台失效）+ 长期 API 钥匙 pk_ + 设备码钥匙 mcp_（aip CLI）
  const device = cred ? lookupDeviceToken(root, cred.token) : null;
  const user = cred ? (userByToken(root, cred.token) ?? userByApiKey(root, cred.token)?.user ?? device?.user ?? null) : null;
  if (!user) {
    res.writeHead(401, { "www-authenticate": 'Basic realm="platform-git"', "content-type": "text/plain; charset=utf-8" });
    return res.end("需要登录：用户名填你的账号，密码填平台钥匙（/api.html 生成，或工作台里那把）。\n");
  }
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  const m = /^\/git\/(r-[a-z0-9]{6})\.git(\/.*)?$/.exec(p);
  if (!m) { res.writeHead(404, { "content-type": "text/plain" }).end("没有这个项目\n"); return; }
  const repo = findRepo(root, m[1]);
  if (!repo) { res.writeHead(404, { "content-type": "text/plain" }).end("没有这个项目\n"); return; }
  const adm = isAdmin(user);
  // 设备钥匙按 scope 收权：只读要 repo:read，push 要 repo:write。
  // 管理员账号拿设备钥匙也一样 —— 设备是"这个学生本人"，不是管理员会话。
  if (device) {
    const receive0 = p.includes("git-receive-pack");
    const scopes = device.scopes || [];
    const ok = receive0 ? scopes.includes("repo:write")
      : (scopes.includes("repo:read") || scopes.includes("repo:write"));
    if (!ok) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
        .end("这把设备钥匙没有仓库权限。请在终端里重新登录一次（aip login），再试。\n");
      return;
    }
  }
  if (!canRead(repo, user, adm)) { res.writeHead(404, { "content-type": "text/plain" }).end("没有这个项目\n"); return; }
  const receive = p.includes("git-receive-pack");
  if (receive && !canWrite(repo, user, adm)) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("你没有这个项目的推送权限\n");
    return;
  }

  const pathInfo = "/" + repo.id + ".git" + (m[2] || "");
  let input;
  try {
    const raw = await readReqBuffer(req);
    input = /gzip/i.test(req.headers["content-encoding"] ?? "") ? zlib.gunzipSync(raw) : raw;
  } catch { res.writeHead(400).end("请求体读不出来\n"); return; }

  const backend = await gitBackendPath();
  const env = {
    ...process.env,
    GIT_PROJECT_ROOT: reposDir(root),
    GIT_HTTP_EXPORT_ALL: "0",
    PATH_INFO: pathInfo,
    REQUEST_METHOD: req.method,
    QUERY_STRING: url.search ? url.search.slice(1) : "",
    CONTENT_TYPE: req.headers["content-type"] || "",
    CONTENT_LENGTH: String(input.length),
    REMOTE_USER: user,
    REMOTE_ADDR: req.socket.remoteAddress || "",
  };
  if (req.headers["git-protocol"]) env.HTTP_GIT_PROTOCOL = req.headers["git-protocol"];

  await new Promise((resolve) => {
    const child = spawn(backend, [], { env });
    const out = []; const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", (e) => {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" })
        .end("Git 后端起不来：" + e.message + "\n");
      resolve();
    });
    child.on("close", () => {
      const buf = Buffer.concat(out);
      if (!buf.length) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" })
          .end("Git 后端没有输出" + (err.length ? "：" + Buffer.concat(err).toString().slice(0, 300) : "") + "\n");
        return resolve();
      }
      const { status, headers, body } = parseCgi(buf);
      // 推成功后：记一笔"最近推送"；顺带解析提交里的 `Feature:` trailer 接进功能图
      if (receive && status === 200) {
        try {
          const j = loadRepos(root);
          const r = j.repos.find((x) => x.id === repo.id);
          if (r) { r.lastPushAt = Date.now(); saveRepos(root, j); }
        } catch {}
        ingestTrailers(root, repo).catch((e) => console.error("[git] trailer 解析失败:", e.message));
        // 绑定过广场的仓库：推到哪个分支都行，真正看的是**绑定分支有没有新提交**（见 syncPlaza）
        queuePlazaSync(root, repo.id, { by: user, note: "Git 推送" });
      }
      res.writeHead(status, headers);
      res.end(body);
      resolve();
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// ── 组员与邀请（组长邀请制：只有组长邀请且对方同意，才能参与开发）──────────

/** 组员列表 + （能管理的人看得到）待处理邀请 */
export function listMembers(root, repo, viewer, isAdmin) {
  const canManage = roleOf(repo, viewer, isAdmin) === "admin";
  return {
    canManage,
    members: (repo.members ?? []).map((m) => ({ user: m.user, role: m.role })),
    invites: canManage
      ? (repo.invites ?? []).filter((i) => i.state === "pending").map((i) => ({ id: i.id, user: i.user, by: i.by, at: i.at }))
      : [],
  };
}

/** 组长（或平台管理员）邀请一个组员；给对方推一条通知 */
export function inviteMember(root, repo, byUser, targetUser, { userExists = () => true } = {}) {
  const t = String(targetUser ?? "").trim();
  if (!/^[a-zA-Z0-9_]{2,20}$/.test(t)) throw new Error("账号名看起来不对（2~20 位字母数字下划线）");
  if (t === repo.owner) throw new Error("他就是组长，不用邀请");
  if (!userExists(t)) throw new Error("平台上没有这个账号");
  if ((repo.members ?? []).some((m) => m.user === t)) throw new Error("他已经是组员了");
  if ((repo.invites ?? []).some((i) => i.user === t && i.state === "pending")) throw new Error("已经邀请过他了，等对方同意");

  const j = loadRepos(root);
  const r = j.repos.find((x) => x.id === repo.id);
  r.invites = r.invites ?? [];
  const invite = { id: "i-" + crypto.randomBytes(4).toString("hex"), user: t, by: byUser, at: Date.now(), state: "pending" };
  r.invites.push(invite);
  saveRepos(root, j);
  pushNotify(root, t, {
    type: "project-invite",
    title: "邀请你加入项目「" + r.name + "」",
    body: byUser + " 邀请你一起开发这个项目。同意后你就能拉取、提交和推送。",
    data: { repoId: r.id, inviteId: invite.id, repoName: r.name, by: byUser },
  });
  return invite;
}

/** 收件人同意 / 拒绝；同意即成为组员（write） */
export function answerInvite(root, repo, inviteId, user, accept) {
  const j = loadRepos(root);
  const r = j.repos.find((x) => x.id === repo.id);
  const inv = (r.invites ?? []).find((x) => x.id === inviteId);
  if (!inv) throw new Error("这个邀请已经不存在了");
  if (inv.user !== user) throw new Error("这不是发给你的邀请");
  if (inv.state !== "pending") throw new Error("这个邀请已经处理过了");
  inv.state = accept ? "accepted" : "declined";
  inv.answeredAt = Date.now();
  if (accept) {
    r.members = r.members ?? [];
    if (!r.members.some((m) => m.user === user)) r.members.push({ user, role: "write" });
  }
  saveRepos(root, j);
  // 处理完（同意或拒绝）就把那条邀请通知**从列表里删掉**（2026-10-06）——
  // 它已经变成"你加入了某项目"或者"你拒绝了"，再堆在消息里没有意义。
  // 之前只标已读，于是处理过的邀请一直挂在铃铛里，看着像"还没处理"。
  dropByData(root, user, "inviteId", inviteId);
  return { accepted: accept, repo: r };
}

/** 组长移除组员（组长本人不能被移除） */
export function removeMember(root, repo, targetUser) {
  if (targetUser === repo.owner) throw new Error("组长不能被移出项目");
  const j = loadRepos(root);
  const r = j.repos.find((x) => x.id === repo.id);
  r.members = (r.members ?? []).filter((m) => m.user !== targetUser);
  for (const i of (r.invites ?? [])) if (i.user === targetUser && i.state === "pending") i.state = "revoked";
  saveRepos(root, j);
  pushNotify(root, targetUser, { type: "project-removed", title: "你已被移出项目「" + r.name + "」", data: { repoId: r.id } });
  return r;
}

// ── 网页用的 REST（在登录门之后调用）────────────────────────────────────

/**
 * @returns {Promise<boolean>} 处理了没有（true = 已经回过响应）
 */
export async function handleGitApi(root, req, res, url, me, { json, readBody, isAdmin = () => false, userExists = () => true }) {
  const p = url.pathname;
  if (p !== "/api/repos" && !p.startsWith("/api/repos/")) return false;
  // ⚠️⚠️ 必须返回 true（2026-11-10 抓到）：`json()` 自己返回 undefined，
  //   `return json(...)` 会让 app.mjs 的 `if (await handleGitApi(...)) return;` 判成
  //   「这个请求没人管」，继续走它自己的兜底 404 —— 往已经发出去的响应上再写一次头。
  //   这就是「同一条响应被回了两次 / 路由已经回过响应之后又抛错」那一族。
  //   和 notify.mjs 的 handleNotifyApi 是同一个坑（那边 2026-11-08 修过）。
  const done = (code, body) => { json(res, code, body); return true; };
  const adm = isAdmin(me.username);

  // 列表 / 新建
  if (p === "/api/repos") {
    if (req.method === "GET") {
      const repos = reposFor(root, me.username, adm).map((r) => ({
        id: r.id, name: r.name, desc: r.desc, visibility: r.visibility, owner: r.owner,
        role: r.role, isMine: r.isMine, members: (r.members ?? []).length,
        createdAt: r.createdAt, lastPushAt: r.lastPushAt,
      }));
      return done( 200, { repos });
    }
    if (req.method === "POST") {
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      try {
        const repo = await createRepo(root, { owner: me.username, name: body.name, desc: body.desc, visibility: body.visibility });
        return done( 200, { repo: { ...repo, role: "admin", isMine: true } });
      } catch (e) { return done( 400, { error: String(e.message ?? e) }); }
    }
    return done( 405, { error: "只支持 GET/POST" });
  }

  // /api/repos/<id>/<...>
  const m = /^\/api\/repos\/([^/]+)(?:\/(.*))?$/.exec(p);
  if (!m) return false;
  const repo = findRepo(root, m[1]);
  if (!repo) return done( 404, { error: "没有这个项目" });
  const segs = (m[2] || "").split("/").filter(Boolean);
  const what = segs[0] || "";
  const isMgr = roleOf(repo, me.username, adm) === "admin";

  try {
    // 邀请的「同意 / 拒绝」要**先于"能不能读"判断**：被邀请人还没成为组员，但邀请本身就是凭证
    if (what === "invites" && segs.length === 3 && (segs[2] === "accept" || segs[2] === "decline") && req.method === "POST") {
      const r = answerInvite(root, repo, segs[1], me.username, segs[2] === "accept");
      return done( 200, { ok: true, accepted: r.accepted });
    }

    if (!canRead(repo, me.username, adm)) return done( 404, { error: "没有这个项目" });

    if (!segs.length && req.method === "GET") {
      const v = await repoView(root, repo);
      return done( 200, { ...v, cloneUrl: cloneUrlFor(req, repo), myRole: roleOf(repo, me.username, adm) });
    }
    if (what === "tree" && req.method === "GET") {
      return done( 200, await repoTree(root, repo, url.searchParams.get("ref"), url.searchParams.get("path") || ""));
    }
    if (what === "commits" && req.method === "GET") {
      return done( 200, await repoCommits(root, repo, url.searchParams.get("ref"), url.searchParams.get("limit")));
    }
    if (what === "blob" && req.method === "GET") {
      return done( 200, await repoBlob(root, repo, url.searchParams.get("ref"), url.searchParams.get("path") || ""));
    }

    // ── 广场：把仓库绑成一个作品，之后 push 自动出新版本 ──
    if (what === "plaza" && segs.length === 1 && req.method === "GET") {
      return done( 200, {
        plaza: repo.plaza ?? null,
        url: repo.plaza ? "/p/" + repo.plaza.projectId : null,
        canEdit: canWrite(repo, me.username, adm),
      });
    }
    if (what === "plaza" && segs.length === 1 && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能发布到广场" });
      if (!plazaPublisher) return done( 503, { error: "广场现在没准备好，稍后再试" });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      const branch = String(body.branch || repo.plaza?.branch || repo.defaultBranch).trim();
      const head = await revParse(bareDir(root, repo.id), branch);
      if (!head) return done( 400, { error: "分支「" + branch + "」还没有提交 —— 先 push 一次再发布" });
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-"));
      try {
        const wrote = await exportRepoTree(root, repo, head, dir);
        const card = await plazaPublisher({
          repo, ref: head, dir, projectId: repo.plaza?.projectId ?? null,
          by: me.username, note: "发布（来自 Git 仓库）",
          title: body.title, desc: body.desc, type: body.type,
        });
        const j = loadRepos(root);
        const r = j.repos.find((x) => x.id === repo.id);
        r.plaza = { projectId: card.id, branch, lastCommit: head, at: r.plaza?.at ?? Date.now(), lastAt: Date.now(), error: null };
        saveRepos(root, j);
        return done( 200, { ok: true, wrote, project: card, plaza: r.plaza, url: "/p/" + card.id });
      } catch (e) {
        return done( 400, { error: String(e?.message ?? e) });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (what === "plaza" && segs[1] === "sync" && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能同步" });
      try {
        const card = await syncPlaza(root, repo.id, { by: me.username, note: "手动同步" });
        return done( 200, { ok: true, updated: Boolean(card), project: card ?? null });
      } catch (e) {
        return done( 400, { error: String(e?.message ?? e) });
      }
    }
    if (what === "plaza" && segs.length === 1 && req.method === "DELETE") {
      if (!isMgr && !adm) return done( 403, { error: "只有组长能解除广场绑定" });
      const j = loadRepos(root);
      const r = j.repos.find((x) => x.id === repo.id);
      if (r) { delete r.plaza; saveRepos(root, j); }
      return done( 200, { ok: true });
    }

    // ── 「功能图」：一份可编辑的结构化数据（graph.json）──
    // 读 / 人工保存 / AI 生成或提建议 / 应用建议。
    // 铁规矩：**AI 只提 patch，source:"human" 的节点它碰不到**（见 server/graph.mjs）。
    if (what === "graph" && segs.length === 1 && req.method === "GET") {
      return done( 200, { ...(await graphView(root, repo)), canEdit: canWrite(repo, me.username, adm) });
    }
    if (what === "graph" && segs.length === 1 && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能改功能图" });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      saveManual(root, repo, body.nodes, me.username);
      return done( 200, { ...(await graphView(root, repo)), canEdit: true });
    }
    if (what === "graph" && segs.length === 2 && segs[1] === "ai" && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能发起 AI 识别" });
      const cur = readGraph(root, repo.id);
      let suggestion = null;
      if (!cur.nodes.length) await aiGenerateGraph(root, repo);
      else suggestion = await aiSuggestPatch(root, repo, cur);
      return done( 200, { ...(await graphView(root, repo)), suggestion, canEdit: true });
    }
    if (what === "graph" && segs.length === 2 && segs[1] === "apply" && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能改功能图" });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      const merged = applyPatch(readGraph(root, repo.id), body.patch || {}, me.username);
      saveGraph(root, repo.id, merged, me.username);
      return done( 200, { ...(await graphView(root, repo)), canEdit: true });
    }
    // 手动同步提交里声明的功能（Feature: trailer）—— 正常 push 后会自动跑，这个给"补跑"用
    if (what === "graph" && segs.length === 2 && segs[1] === "ingest" && req.method === "POST") {
      if (!canWrite(repo, me.username, adm)) return done( 403, { error: "只有项目成员能同步提交声明" });
      const ingested = await ingestTrailers(root, repo);
      return done( 200, { ...(await graphView(root, repo)), ingested, canEdit: true });
    }

    // 组员（谁都能看成员名单；邀请/移除只有组长或平台管理员能做）
    if (what === "members" && segs.length === 1 && req.method === "GET") {
      return done( 200, { ...listMembers(root, repo, me.username, adm), owner: repo.owner });
    }
    if (what === "members" && segs.length === 3 && segs[2] === "remove" && req.method === "POST") {
      if (!isMgr) return done( 403, { error: "只有组长能移出组员" });
      removeMember(root, repo, segs[1]);
      return done( 200, { ...listMembers(root, findRepo(root, repo.id) ?? repo, me.username, adm), owner: repo.owner });
    }
    if (what === "invites" && segs.length === 1 && req.method === "POST") {
      if (!isMgr) return done( 403, { error: "只有组长能邀请组员" });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      inviteMember(root, repo, me.username, body.user, { userExists });
      return done( 200, { ...listMembers(root, findRepo(root, repo.id) ?? repo, me.username, adm), owner: repo.owner });
    }

    if (what === "archive" && req.method === "POST") {
      if (!isMgr) return done( 403, { error: "只有组长能归档项目" });
      const j = loadRepos(root);
      const r = j.repos.find((x) => x.id === repo.id);
      r.archived = true;
      saveRepos(root, j);
      return done( 200, { ok: true });
    }
  } catch (e) {
    return done( 400, { error: String(e.message ?? e) });
  }
  return done( 404, { error: "没有这个接口" });
}
