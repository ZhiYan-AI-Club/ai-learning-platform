// 平台后端（第一版）：会话列表 + 触发 AI 分析 + 返回复盘报告。
// 零依赖：只用 node 原生 http + fetch。
//
// 链路：前端点击 -> POST /api/analyze -> 后台解压+压缩+调模型 -> 写 data/derived/*.recap.md
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeFrames, parseEvents } from "../tools/dsh-session-export.mjs";
import { ensureSecret, loadUsers, saveUsers, findUser, verifyPassword, signSession, verifySession, publicUser, hashPassword } from "./auth.mjs";
import { consumeInvite } from "./invites.mjs";
import { start as startInstance, stop as stopInstance, isAlive, reapOrphans, forgetInstance, INSTANCES_ROOT } from "./instances.mjs";

// 平台启动时先回收上一次遗留的实例进程（否则会攒孤儿）
{
  const killed = reapOrphans();
  if (killed.length) console.log("[instances] 已回收上次遗留的实例:", killed.join(", "));
}

// 正在运行的实例（内存表：账号 → {pid, port, token, url}）
const running = new Map();
import { groupTurns, render, buildPrompt } from "../tools/dsh-session-recap.mjs";
import { buildProfilePrompt } from "../tools/dsh-profile.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SESSIONS_ROOT = path.join(os.homedir(), ".dsh", "sessions");
const RECAP_DIR = path.join(ROOT, "data", "derived");
const PORT = Number(process.env.PORT ?? 9000);
const USERS_FILE = path.join(ROOT, "data", "platform", "users.json");
const INVITES_FILE = path.join(ROOT, "data", "platform", "invites.json");
const SECRET = ensureSecret(path.join(ROOT, "data", "platform", "secret.key"));
const SESSION_COOKIE = "platform_session";
const SESSION_MS = 7 * 24 * 3600 * 1000;

/** 从 cookie 解析当前登录用户（返回内部对象，含 passwordHash，别直接发出去）*/
function currentUser(req) {
  const raw = req.headers.cookie ?? "";
  const m = raw.match(new RegExp("(?:^|;\\s*)" + SESSION_COOKIE + "=([^;]+)"));
  if (!m) return null;
  const s = verifySession(decodeURIComponent(m[1]), SECRET);
  if (!s) return null;
  return findUser(loadUsers(USERS_FILE), s.u) ?? null;
}

/** 某账号的工作区目录（优先用账号里指定的，否则默认位置）*/
function workspaceDirOf(user) {
  const custom = user?.instance?.workspaceDir;
  return custom ? path.resolve(custom) : path.join(INSTANCES_ROOT, user.username, "workspace");
}

/** 列一层文件（不做深递归，够用且快）*/
function listFiles(dir, depth = 2, prefix = "") {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      out.push({ name: prefix + name + "/", dir: true, size: 0, mtime: st.mtimeMs });
      if (depth > 0) out.push(...listFiles(full, depth - 1, prefix + name + "/"));
    } else {
      out.push({ name: prefix + name, dir: false, size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => (a.dir === b.dir ? b.mtime - a.mtime : a.dir ? -1 : 1));
}

function readBody(req) {
  return new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
}
const LLM_URL = "https://api.deepseek.com/chat/completions";
const LLM_MODEL = process.env.LLM_MODEL ?? "deepseek-chat";

/** 从 dsh 凭据文件里取 key（只在内存里用，不落盘、不打日志）*/
function apiKey() {
  const f = path.join(os.homedir(), ".dsh", ".credentials.yaml");
  const m = fs.readFileSync(f, "utf8").match(/DEEPSEEK_API_KEY:\s*(\S+)/);
  if (!m) throw new Error("找不到 DEEPSEEK_API_KEY");
  return m[1];
}

/** 只读文件开头几 KB，解出第一条事件（session 头），拿到真实 cwd 与创建时间 */
function readHead(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const first = decodeFrames(buf.subarray(0, n)).split("\n")[0];
    return JSON.parse(first);
  } catch { return null; }
}

/** 列出所有项目与会话 */
function listSessions() {
  const out = [];
  for (const proj of fs.readdirSync(SESSIONS_ROOT)) {
    const projDir = path.join(SESSIONS_ROOT, proj);
    if (!fs.statSync(projDir).isDirectory()) continue;
    for (const sess of fs.readdirSync(projDir)) {
      const sessDir = path.join(projDir, sess);
      if (!fs.statSync(sessDir).isDirectory()) continue;
      const file = fs.readdirSync(sessDir).find((f) => f.endsWith(".jsonl.zstd"));
      if (!file) continue;
      const full = path.join(sessDir, file);
      const st = fs.statSync(full);
      const head = readHead(full);
      const cwd = head?.cwd ?? proj;
      out.push({
        id: proj + "/" + sess,
        project: path.basename(cwd) || cwd,
        cwd,
        session: sess,
        bytes: st.size,
        mtime: st.mtimeMs,
        report: fs.existsSync(path.join(RECAP_DIR, sess + ".recap.md")),
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function resolveSession(key) {
  // 防路径穿越：只允许出现在 listSessions 结果里的 key
  const hit = listSessions().find((s) => s.id === key);
  if (!hit) throw new Error("未知会话: " + key);
  const dir = path.join(SESSIONS_ROOT, key);
  const file = fs.readdirSync(dir).find((f) => f.endsWith(".jsonl.zstd"));
  return { file: path.join(dir, file), meta: hit };
}

async function callLLM(prompt, system) {
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + apiKey() },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: "system", content: system ?? "你是一个严谨的协作过程复盘助手。只依据给定骨架，不编造。" },
        { role: "user", content: prompt },
      ],
      temperature: 0.3,
      max_tokens: 7000,   // 报告要覆盖整条时间线；4000 时模型会只讲开头、丢掉最近的（实测）
    }),
  });
  if (!res.ok) throw new Error("模型返回 " + res.status + ": " + (await res.text()).slice(0, 300));
  const j = await res.json();
  return j.choices?.[0]?.message?.content ?? "(模型没有返回内容)";
}

// 任务表：前端靠轮询拿进度
const jobs = new Map();
let jobSeq = 0;

async function runAnalyze(key) {
  const { file, meta } = resolveSession(key);
  const job = jobs.get(key);
  const raw = fs.readFileSync(file);
  job.progress = "解压会话（" + (raw.length / 1024 / 1024).toFixed(1) + "MB）";
  const { events } = parseEvents(decodeFrames(raw));
  job.progress = "压缩骨架（" + events.length + " 个事件）";
  const { turns, stats } = groupTurns(events);
  const ctx = render(turns, stats, 60000);
  job.progress = "AI 分析中（骨架 " + (ctx.chars / 1024).toFixed(0) + "KB）";
  const report = await callLLM(buildPrompt(ctx.text, stats));
  fs.mkdirSync(RECAP_DIR, { recursive: true });
  fs.writeFileSync(path.join(RECAP_DIR, meta.session + ".recap.md"), report);
  job.status = "done";
  job.progress = "完成";
  job.report = report;
}


/** 跨多次协作，画一张 AI 协作能力画像（不打分不排名，只给特征 + 证据）*/
async function runProfile(username, workspaceDir) {
  const job = jobs.get("profile:" + username);
  let list = listSessions().filter((s) => s.bytes > 50 * 1024);   // 太小的空会话不进画像
  // 多账号时只看自己目录下的记录，避免串号；筛不出就退回全部（单机场景）
  const scoped = workspaceDir ? list.filter((s) => s.cwd && s.cwd.startsWith(workspaceDir)) : [];
  if (scoped.length) list = scoped;
  const picked = list.slice(0, 8).reverse();   // 最近 8 次，按时间从早到晚
  if (!picked.length) throw new Error("还没有可以分析的记录 —— 先去工作台做点东西");
  job.progress = "读取 " + picked.length + " 次记录";
  const items = [];
  for (let i = 0; i < picked.length; i++) {
    const s = picked[i];
    const { file, meta } = resolveSession(s.id);
    const raw = fs.readFileSync(file);
    const { events } = parseEvents(decodeFrames(raw));
    const { turns, stats } = groupTurns(events);
    const ctx = render(turns, stats, 8000);   // 8 次合计控制在 6 万字符内
    const d = new Date(s.mtime);
    const title = String(stats.title || meta.project || "一次协作").slice(0, 30);
    items.push({ label: (d.getMonth() + 1) + "月" + d.getDate() + "日 · " + title, context: ctx.text });
    job.progress = "整理第 " + (i + 1) + "/" + picked.length + " 次";
  }
  job.progress = "AI 正在画画像（共 " + items.length + " 次记录）";
  const md = await callLLM(buildProfilePrompt(items),
    "你是一位善于观察学生的老师。只依据给定记录下结论，每条结论都要有证据；不打分、不排名、不评等级。");
  fs.mkdirSync(RECAP_DIR, { recursive: true });
  fs.writeFileSync(path.join(RECAP_DIR, "profile-" + username + ".md"), md);
  job.status = "done"; job.progress = "完成"; job.report = md; job.at = Date.now();
}
function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(s);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    // ── 公开路由 ─────────────────────────────────────────────
    if (url.pathname === "/api/me") {
      const u = currentUser(req);
      return json(res, 200, { user: publicUser(u) });
    }
    if (url.pathname === "/api/login" && req.method === "POST") {
      const { username, password } = JSON.parse((await readBody(req)) || "{}");
      const data = loadUsers(USERS_FILE);
      const u = findUser(data, username);
      if (!u || !verifyPassword(String(password ?? ""), u.passwordHash)) {
        return json(res, 401, { error: "用户名或密码不对" });
      }
      const token = signSession({ u: u.username, exp: Date.now() + SESSION_MS }, SECRET);
      res.setHeader("set-cookie", SESSION_COOKIE + "=" + encodeURIComponent(token) +
        "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_MS / 1000));
      return json(res, 200, { user: publicUser(u) });
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      res.setHeader("set-cookie", SESSION_COOKIE + "=; Path=/; HttpOnly; Max-Age=0");
      return json(res, 200, { ok: true });
    }

    // ── 注册（凭邀请码）：公开路由，注册成功直接发登录态 ──
    if (url.pathname === "/api/register" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const u = String(body.username ?? "").trim();
      const p = String(body.password ?? "");
      const code = String(body.code ?? "");
      if (!/^[a-zA-Z0-9_]{2,20}$/.test(u)) return json(res, 400, { error: "用户名要 2~20 位，只能用字母、数字、下划线" });
      if (p.length < 6) return json(res, 400, { error: "密码至少 6 位" });
      const data = loadUsers(USERS_FILE);
      if (findUser(data, u)) return json(res, 409, { error: "这个用户名已经有人用了" });
      const inv = consumeInvite(INVITES_FILE, code, u);
      if (!inv.ok) return json(res, 403, { error: inv.reason });
      const user = {
        username: u, displayName: u, role: "student",
        passwordHash: hashPassword(p),
        createdAt: new Date().toISOString(),
        instance: { kind: "managed", label: "未分配实例", status: "none" },
      };
      data.users.push(user);
      saveUsers(USERS_FILE, data);
      const token = signSession({ u: u, exp: Date.now() + SESSION_MS }, SECRET);
      res.setHeader("set-cookie", SESSION_COOKIE + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_MS / 1000));
      return json(res, 200, { user: publicUser(user) });
    }

    // ── 以下都要登录 ─────────────────────────────────────────
    const me = currentUser(req);
    if (!me) return json(res, 401, { error: "未登录" });

    if (url.pathname === "/api/users") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看用户列表" });
      return json(res, 200, loadUsers(USERS_FILE).users.map(publicUser));
    }

    // ── 工作台实例：由平台按账号现场启动，不依赖任何手动起的进程 ──
    if (url.pathname === "/api/instance") {
      const host = (req.headers.host ?? "127.0.0.1").split(":")[0];
      const cur = running.get(me.username);
      if (cur && isAlive(cur.pid)) {
        return json(res, 200, {
          managed: true, status: "running", port: cur.port,
          // 用请求的 host 拼（同 host 才共享 cookie）；带 token 是为了第一次能自动登录
          url: "http://" + host + ":" + cur.port + "/?token=" + cur.token,
          hasToken: true,
        });
      }
      const cfg = me.instance ?? {};
      if (cfg.kind === "external" && cfg.port) {
        return json(res, 200, { managed: false, status: "running", port: cfg.port,
          url: "http://" + host + ":" + cfg.port + "/", hasToken: false, label: cfg.label });
      }
      return json(res, 200, { managed: true, status: "stopped", url: null });
    }

    if (url.pathname === "/api/instance/start" && req.method === "POST") {
      // 地址必须按「访问者用的 Host」拼，不能用实例自己报的 127.0.0.1 ——
      // 否则手机/别的电脑上点「打开工作台」，iframe 会指向访问者自己的机器（真踩过）。
      const host = (req.headers.host ?? "127.0.0.1").split(":")[0];
      const cur = running.get(me.username);
      if (cur && isAlive(cur.pid)) return json(res, 200, { status: "running", port: cur.port,
        url: "http://" + host + ":" + cur.port + "/?token=" + cur.token, hasToken: true, managed: true, already: true });
      try {
        const inst = await startInstance(me.username, { workspaceDir: me.instance?.workspaceDir });
        running.set(me.username, inst);
        return json(res, 200, { status: "running", port: inst.port,
          url: "http://" + host + ":" + inst.port + "/?token=" + inst.token, hasToken: true, managed: true, fresh: inst.fresh });
      } catch (e) {
        return json(res, 500, { error: String(e.message ?? e) });
      }
    }

    if (url.pathname === "/api/instance/stop" && req.method === "POST") {
      const cur = running.get(me.username);
      if (cur) { stopInstance(cur.pid); running.delete(me.username); }
      forgetInstance(me.username);
      return json(res, 200, { status: "stopped" });
    }

    // ── 往工作区上传文件（"把文件放到服务器上"）──
    if (url.pathname === "/api/workspace/upload" && req.method === "POST") {
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const files = Array.isArray(body.files) ? body.files : [];
        if (!files.length) return json(res, 400, { error: "没有文件" });
        const dir = path.join(INSTANCES_ROOT, me.username, "workspace");
        fs.mkdirSync(dir, { recursive: true });
        const saved = [];
        for (const f of files) {
          const safe = path.basename(String(f.name ?? ""));   // 只取文件名，防路径穿越
          if (!safe || safe.startsWith(".")) continue;
          fs.writeFileSync(path.join(dir, safe), Buffer.from(String(f.dataBase64 ?? ""), "base64"));
          saved.push(safe);
        }
        return json(res, 200, { saved, dir });
      } catch (err) { return json(res, 500, { error: String(err.message ?? err) }); }
    }

    // ── 工作区文件列表（"我的文件"）──
    if (url.pathname === "/api/workspace/files") {
      const dir = workspaceDirOf(me);
      const files = listFiles(dir, 2);
      return json(res, 200, { dir, files: files.slice(0, 400) });
    }

    // ── 概览统计（给个人界面用）──
    if (url.pathname === "/api/overview") {
      const dir = workspaceDirOf(me);
      const files = listFiles(dir, 3);
      const real = files.filter((f) => !f.dir);
      const sessions = listSessions();
      let reports = 0;
      try { reports = fs.readdirSync(RECAP_DIR).filter((f) => f.endsWith(".recap.md")).length; } catch {}
      return json(res, 200, {
        workspace: { dir, files: real.length, bytes: real.reduce((s, f) => s + f.size, 0) },
        sessions: sessions.length,
        reports,
        managed: Boolean(me.instance?.kind === "managed" || me.instance?.workspaceDir),
      });
    }

    if (url.pathname === "/api/projects") {
      const dir = path.join(ROOT, "data", "projects");
      if (!fs.existsSync(dir)) return json(res, 200, []);
      const out = [];
      for (const n of fs.readdirSync(dir)) {
        const p = path.join(dir, n);
        if (!fs.statSync(p).isDirectory()) continue;
        let manifest = null;
        try { manifest = JSON.parse(fs.readFileSync(path.join(p, "manifest.json"), "utf8")); } catch {}
        let files = 0;
        const walk = (d, depth) => {
          if (depth > 4 || !fs.existsSync(d)) return;
          for (const x of fs.readdirSync(d)) {
            const xp = path.join(d, x);
            let st; try { st = fs.statSync(xp); } catch { continue; }
            if (st.isDirectory()) walk(xp, depth + 1); else files++;
          }
        };
        walk(path.join(p, "workspace"), 0);
        out.push({ name: n, files, counts: manifest?.counts ?? null, goal: manifest?.goal ?? null, packedAt: manifest?.packedAt ?? null });
      }
      return json(res, 200, out);
    }

    // ── AI 个人能力画像：综合多次协作 ──
    if (url.pathname === "/api/profile") {
      const key = "profile:" + me.username;
      const job = jobs.get(key);
      const f = path.join(RECAP_DIR, "profile-" + me.username + ".md");
      if (req.method === "GET") {
        const has = fs.existsSync(f);
        return json(res, 200, {
          report: has ? fs.readFileSync(f, "utf8") : null,
          mtime: has ? fs.statSync(f).mtimeMs : null,
          status: job?.status === "running" ? "running" : (job?.status === "error" ? "error" : "idle"),
          progress: job?.progress ?? "", error: job?.error ?? null,
        });
      }
      if (job?.status === "running") return json(res, 200, { status: "running", progress: job.progress });
      jobs.set(key, { id: ++jobSeq, status: "running", progress: "排队中" });
      runProfile(me.username, workspaceDirOf(me)).catch((e) => { const j = jobs.get(key); j.status = "error"; j.error = String(e.message ?? e); });
      return json(res, 200, { status: "running", progress: "排队中" });
    }

    if (url.pathname === "/api/sessions") return json(res, 200, listSessions());

    if (url.pathname === "/api/report") {
      const key = url.searchParams.get("id") ?? "";
      const { meta } = resolveSession(key);
      const f = path.join(RECAP_DIR, meta.session + ".recap.md");
      if (!fs.existsSync(f)) return json(res, 404, { error: "还没有报告" });
      return json(res, 200, { report: fs.readFileSync(f, "utf8") });
    }

    if (url.pathname === "/api/analyze" && req.method === "POST") {
      const key = JSON.parse((await readBody(req)) || "{}").id;
      if (!key) return json(res, 400, { error: "缺少 id" });
      if (jobs.get(key)?.status === "running") return json(res, 200, { status: "running", progress: jobs.get(key).progress });
      jobs.set(key, { id: ++jobSeq, status: "running", progress: "排队中" });
      runAnalyze(key).catch((e) => { const j = jobs.get(key); j.status = "error"; j.error = String(e.message ?? e); });
      return json(res, 200, { status: "running", progress: "排队中" });
    }

    if (url.pathname.startsWith("/api/jobs/")) {
      const key = decodeURIComponent(url.pathname.slice("/api/jobs/".length));
      const j = jobs.get(key);
      if (!j) return json(res, 404, { error: "没有这个任务" });
      return json(res, 200, { status: j.status, progress: j.progress, error: j.error, report: j.report });
    }

    json(res, 404, { error: "未知路径 " + url.pathname });
  } catch (e) {
    json(res, 500, { error: String(e.message ?? e) });
  }
});

server.listen(PORT, "127.0.0.1", () => console.log("[api] listening on http://127.0.0.1:" + PORT));