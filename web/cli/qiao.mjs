#!/usr/bin/env node
/**
 * qiao —— 平台连接器：一把钥匙接上平台的全部能力。
 *
 * 这是「一个登录、多个能力」的统一入口，替代三样零散工具：
 *   · platform.mjs（工作区文件同步）→ qiao sync
 *   · 设备页里的 MCP 配置模板       → qiao dsh config
 *   · 单独的 git 小工具             → qiao git
 *
 * 设计取舍：
 *   · 每台电脑一把 mcp_ 设备钥匙（可单独吊销），不用复制 pk_；
 *   · 钥匙只写 ~/.config/qiao/credentials.json（0600），不进 git remote URL；
 *   · 设备钥匙的身份永远是学生本人（scope 收权），管理员也一样；
 *   · 同步不自动删、冲突不覆盖（和 platform.mjs 同一套口径）。
 *
 * 用法：
 *   qiao login --url http://平台地址
 *   qiao git repos | clone <id> [目录] | push
 *   qiao sync pull|push|status [目录] [--ws 工作区id] [--force]
 *   qiao dsh config
 *   qiao doctor / status / logout
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const HOME = process.env.QIAO_HOME || path.join(os.homedir(), ".config", "qiao");
const CRED = path.join(HOME, "credentials.json");
const LEGACY = path.join(os.homedir(), ".platform", "credentials.json");
const SYNC_STATE = ".platform-sync.json";
const SKIP = new Set([".git", "node_modules", SYNC_STATE, ".DS_Store"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => { console.error("✗ " + msg); process.exit(1); };
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const baseOf = (c) => String(c.base || "").replace(/\/+$/, "");

// ── 凭据（带一次旧版迁移：~/.platform/credentials.json）──────────────────
function loadCred() {
  try { return JSON.parse(fs.readFileSync(CRED, "utf8")); } catch {}
  try {
    const old = JSON.parse(fs.readFileSync(LEGACY, "utf8"));
    if (old?.token && old?.base) {
      saveCred(old);
      console.error("（已把 " + LEGACY + " 的登录态迁移到 " + CRED + "）");
      return old;
    }
  } catch {}
  return null;
}
function saveCred(c) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CRED, JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.chmodSync(CRED, 0o600);
}
function needCred() {
  const c = loadCred();
  if (!c?.token) fail("还没登录：先跑 qiao login --url <平台地址>");
  return c;
}

async function api(cred, p, { method = "GET", body } = {}) {
  const r = await fetch(baseOf(cred) + p, {
    method,
    headers: { authorization: "Bearer " + cred.token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  if (!r.ok) throw new Error((j && (j.error || j.message)) || r.status + " " + text.slice(0, 120));
  return j ?? {};
}

// ── 登录 ──────────────────────────────────────────────────────────────
async function cmdLogin(opts) {
  let base = String(opts.url || "").replace(/\/+$/, "");
  if (!base) fail("用法：qiao login --url http://平台地址");
  if (!/^https?:\/\//.test(base)) base = "http://" + base;
  const name = String(opts.name || os.hostname() || "我的电脑").slice(0, 40);
  const r = await api({ base }, "/api/mcp/device/code", { body: { name } });
  if (!r.device_code) fail("拿不到设备码：" + (r.error || "未知错误"));
  console.log("1. 打开：" + r.verification_uri_complete);
  console.log("2. 或在 " + r.verification_uri + " 输入代码：" + r.user_code);
  console.log("3. 网页里点确认，这里会自动继续（10 分钟内有效）…");

  const deadline = Date.now() + (r.expires_in || 600) * 1000;
  const wait = Math.max(2, r.interval || 2) * 1000;
  while (Date.now() < deadline) {
    await sleep(wait);
    const t = await api({ base }, "/api/mcp/device/token", { body: { device_code: r.device_code } });
    if (t.access_token) {
      saveCred({ base, token: t.access_token, user: t.user, name: t.name || name });
      console.log("已登录：" + t.user + " @ " + base);
      console.log("\n接下来：\n  qiao git repos\n  qiao sync pull .\n  qiao dsh config");
      return;
    }
    const e = t.error;
    if (e === "authorization_pending" || e === "slow_down") continue;
    if (e === "expired_token") break;
    if (e) fail("登录失败：" + e);
  }
  fail("超时或被拒绝。重跑 qiao login。");
}

// ── git ───────────────────────────────────────────────────────────────
function gitEnv(c) {
  const basic = Buffer.from(c.user + ":" + c.token, "utf8").toString("base64");
  return {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: "Authorization: Basic " + basic,
  };
}
function runGit(list, c) {
  const r = spawnSync("git", list, { stdio: "inherit", env: gitEnv(c) });
  if (r.error) fail("调不动 git：" + r.error.message);
  return r.status ?? 1;
}
async function reposOf(c) {
  const j = await api(c, "/api/repos");
  return j.repos || [];
}

async function cmdGit(sub, rest, opts) {
  const c = needCred();
  if (sub === "repos") {
    const repos = await reposOf(c);
    if (!repos.length) { console.log("还没有仓库。到平台上建一个，或在平台里发布作品后 push。"); return; }
    for (const r of repos) console.log([r.id, r.name, r.visibility, r.role, r.isMine ? "我的" : ""].filter(Boolean).join("  "));
    return;
  }
  if (sub === "clone") {
    const want = rest[0];
    if (!want) fail("用法：qiao git clone <仓库id或名字> [目录]");
    const repos = await reposOf(c);
    const repo = repos.find((r) => r.id === want) || repos.find((r) => r.name === want);
    if (!repo) fail("没有叫「" + want + "」的仓库，先 qiao git repos 看看");
    const url = baseOf(c) + "/git/" + repo.id + ".git";
    const dir = rest[1] || repo.name;
    console.log("克隆 " + url + " → " + dir);
    process.exit(runGit(["clone", url, dir], c));
  }
  if (sub === "push") {
    const extra = opts.force ? ["--force"] : [];
    process.exit(runGit(["push", ...extra, ...rest], c));
  }
  fail("git 支持：repos / clone / push");
}

// ── 同步（口径和 platform.mjs 一致：不自动删、冲突不覆盖）────────────────
function localManifest(dir) {
  const files = [];
  const walk = (d, prefix) => {
    for (const name of fs.readdirSync(d).sort()) {
      if (SKIP.has(name) || name.startsWith(".git")) continue;
      const full = path.join(d, name);
      let st; try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(full, prefix + name + "/"); continue; }
      if (!st.isFile()) continue;
      const data = fs.readFileSync(full);
      files.push({ path: prefix + name, size: data.length, sha256: sha(data), mtime: st.mtimeMs });
    }
  };
  if (fs.existsSync(dir)) walk(dir, "");
  return files;
}
function loadState(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, SYNC_STATE), "utf8")); } catch { return { files: {} }; }
}
function saveState(dir, st) {
  fs.writeFileSync(path.join(dir, SYNC_STATE), JSON.stringify(st, null, 2));
}
const remoteManifest = (c, ws) => api(c, "/api/mcp/sync/manifest" + (ws ? "?ws=" + encodeURIComponent(ws) : ""));

async function fetchFile(c, rel, ws) {
  const q = "?path=" + encodeURIComponent(rel) + (ws ? "&ws=" + encodeURIComponent(ws) : "");
  const j = await api(c, "/api/mcp/sync/get" + q);
  if (j.url) {
    const r = await fetch(j.url);
    if (!r.ok) throw new Error("下载链接失败：" + r.status);
    return Buffer.from(await r.arrayBuffer());
  }
  return Buffer.from(j.data || "", "base64");
}
function putFile(c, rel, buf, { expectSha256, overwrite, ws }) {
  return api(c, "/api/mcp/sync/put", { method: "POST", body: {
    path: rel, content: buf.toString("base64"), encoding: "base64",
    overwrite: Boolean(overwrite), expectSha256, ws: ws || undefined,
  } });
}

async function syncPull(c, dir, ws) {
  const remote = await remoteManifest(c, ws);
  const state = loadState(dir);
  const base = state.files || {};
  let got = 0, same = 0; const conflicts = [];
  for (const r of remote.files) {
    const local = path.join(dir, ...r.path.split("/"));
    let localHash = null;
    try { localHash = sha(fs.readFileSync(local)); } catch {}
    if (localHash === r.sha256) { base[r.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime }; same++; continue; }
    const baseHash = base[r.path]?.sha256;
    if (localHash && baseHash && localHash !== baseHash) { conflicts.push(r.path); continue; }
    const data = await fetchFile(c, r.path, ws);
    if (sha(data) !== r.sha256) { console.error("⚠️ " + r.path + " 下载后校验不对，跳过"); conflicts.push(r.path); continue; }
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, data);
    base[r.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime };
    got++;
    if (got % 20 === 0) console.log("  已下载 " + got + " 个…");
  }
  saveState(dir, { base: baseOf(c), user: c.user, ws: remote.ws, syncedAt: Date.now(), files: base });
  console.log("拉取完成：下载 " + got + " 个，未变 " + same + " 个" + (conflicts.length ? "，冲突 " + conflicts.length + " 个（本机也改过，没覆盖）" : ""));
  if (conflicts.length) console.log("  冲突文件：\n   - " + conflicts.slice(0, 30).join("\n   - ") + (conflicts.length > 30 ? "\n   …" : ""));
}

async function syncPush(c, dir, ws, force) {
  const remote = await remoteManifest(c, ws);
  const byPath = new Map(remote.files.map((f) => [f.path, f]));
  const state = loadState(dir);
  const base = state.files || {};
  const local = localManifest(dir);
  let up = 0, same = 0; const conflicts = [];
  for (const l of local) {
    const r = byPath.get(l.path);
    if (r && r.sha256 === l.sha256) { base[l.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime }; same++; continue; }
    const baseHash = base[l.path]?.sha256;
    if (!(!r || baseHash === r.sha256 || force)) { conflicts.push(l.path); continue; }
    const data = fs.readFileSync(path.join(dir, ...l.path.split("/")));
    const res = await putFile(c, l.path, data, { overwrite: Boolean(r), expectSha256: r?.sha256, ws });
    base[l.path] = { sha256: res.sha256, size: data.length, mtime: Date.now() };
    up++;
  }
  saveState(dir, { base: baseOf(c), user: c.user, ws: remote.ws, syncedAt: Date.now(), files: base });
  console.log("推送完成：上传 " + up + " 个，未变 " + same + " 个" + (conflicts.length ? "，冲突 " + conflicts.length + " 个（平台版本也改过，没覆盖；确认后用 --force）" : ""));
  if (conflicts.length) console.log("  冲突文件：\n   - " + conflicts.slice(0, 30).join("\n   - ") + (conflicts.length > 30 ? "\n   …" : ""));
}

async function syncStatus(c, dir, ws) {
  const remote = await remoteManifest(c, ws);
  const byPath = new Map(remote.files.map((f) => [f.path, f]));
  const state = loadState(dir);
  const base = state.files || {};
  const local = localManifest(dir);
  const localBy = new Map(local.map((f) => [f.path, f]));
  let newLocal = 0, newRemote = 0, changedLocal = 0, changedRemote = 0, conflict = 0, same = 0;
  for (const l of local) {
    const r = byPath.get(l.path);
    if (!r) { newLocal++; continue; }
    if (r.sha256 === l.sha256) { same++; continue; }
    const baseHash = base[l.path]?.sha256;
    if (baseHash && l.sha256 !== baseHash && r.sha256 !== baseHash) { conflict++; continue; }
    if (!baseHash) { changedRemote++; continue; }
    if (l.sha256 !== baseHash) changedLocal++; else changedRemote++;
  }
  for (const r of remote.files) if (!localBy.has(r.path)) newRemote++;
  console.log("工作区：" + (remote.ws || "(默认)") + " · 文件 " + remote.files.length + " 个");
  console.log("  本机新增 " + newLocal + " · 平台新增 " + newRemote + " · 本机改过 " + changedLocal + " · 平台改过 " + changedRemote + " · 冲突 " + conflict + " · 未变 " + same);
  if (conflict) console.log("  有冲突：先 pull 看差异，别直接 push。");
}

// ── dsh 配置 ───────────────────────────────────────────────────────────
function cmdDshConfig() {
  const c = needCred();
  console.log("- id: mcp-platform-remote\n" +
    "  name: '@deepseek-ai/dsh-mcp-client'\n" +
    "  config:\n" +
    "    serverName: platform\n" +
    "    transport: streamable-http\n" +
    "    url: " + baseOf(c) + "/mcp\n" +
    "    headers:\n" +
    "      Authorization: 'Bearer " + c.token + "'");
  console.error("\n⚠️ 上面这段含钥匙，只贴进你自己电脑的 settings.yaml，别发群、别进仓库。");
}

// ── 发布到广场 ─────────────────────────────────────────────────────────
function repoIdFromCwd() {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" });
  const m = r.status === 0 ? /\/git\/(r-[a-z0-9]{6})\.git/.exec(r.stdout.trim()) : null;
  return m ? m[1] : null;
}
async function cmdPublish(opts, rest) {
  const c = needCred();
  const want = rest[0] || repoIdFromCwd();
  if (!want) fail("用法：qiao publish <仓库id或名字>；在仓库目录里可以直接 qiao publish");
  const repos = await reposOf(c);
  const repo = repos.find((r) => r.id === want) || repos.find((r) => r.name === want);
  if (!repo) fail("没有叫「" + want + "」的仓库，先 qiao git repos 看看");
  const body = { branch: typeof opts.branch === "string" ? opts.branch : repo.defaultBranch };
  if (typeof opts.title === "string") body.title = opts.title;
  if (typeof opts.desc === "string") body.desc = opts.desc;
  const j = await api(c, "/api/repos/" + repo.id + "/plaza", { method: "POST", body });
  console.log("已发布：" + baseOf(c) + j.url);
  console.log("「" + repo.name + "」已绑定到广场；之后 qiao git push 会自动出新版本。");
}

// ── 给本地 AI 工具配模型（OpenAI 兼容）────────────────────────────────
function cmdConnect(opts) {
  const c = needCred();
  const cfg = { baseURL: baseOf(c) + "/v1", apiKey: c.token, model: "pool" };
  if (opts.json) { console.log(JSON.stringify(cfg, null, 2)); return; }
  console.log("OpenAI 兼容接口（Cursor / Continue / 任意 OpenAI SDK 都能填）\n");
  console.log("  baseURL : " + cfg.baseURL);
  console.log("  apiKey  : " + c.token);
  console.log("  model   : pool（免费优先、付费兜底）或 pool-free（只用免费池）");
  console.log("\n想看有哪些模型：curl -H \"Authorization: Bearer <key>\" " + cfg.baseURL + "/models");
  console.log("⚠️ 这把 key 等于你本人，别发群；额度记在你自己账号上。");
}

// ── 人设（给 dsh / WorkBuddy）────────────────────────────────────────
async function cmdPersona(opts) {
  let base = typeof opts.url === "string" ? opts.url.replace(/\/+$/, "") : "";
  if (!base) {
    const c = loadCred();
    if (c?.base) base = baseOf(c);
  }
  if (!base) fail("用法：qiao persona [--url 平台地址] [--out AGENTS.md]");
  const r = await fetch(base + "/cli/persona.md");
  if (!r.ok) fail("平台上没有人设文件（" + r.status + "）");
  const text = await r.text();
  if (typeof opts.out === "string") {
    const p = path.resolve(opts.out);
    fs.writeFileSync(p, text);
    console.log("已写入 " + p);
    console.log("dsh 会自己读这份 AGENTS.md；WorkBuddy 就整段贴进「人设」。");
    return;
  }
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}

// ── 其它 ──────────────────────────────────────────────────────────────
function cmdStatus() {
  const c = loadCred();
  if (!c?.token) { console.log("未登录（qiao login --url <平台地址>）"); return; }
  console.log("已登录：" + c.user + " @ " + baseOf(c) + "（设备：" + (c.name || "?") + "）");
}

async function cmdLogout() {
  const c = loadCred();
  if (c?.token) {
    try {
      const r = await api(c, "/api/mcp/device/revoke-self", { body: {} });
      if (!r.ok && r.error) console.error("（服务器没确认撤销：" + r.error + "）");
    } catch (e) { console.error("（服务器没确认撤销：" + e.message + "）"); }
  }
  fs.rmSync(CRED, { force: true });
  console.log("已退出，这台电脑的钥匙已从平台作废。");
}

async function cmdDoctor() {
  const c = loadCred();
  console.log("node  " + process.version);
  const g = spawnSync("git", ["--version"], { encoding: "utf8" });
  console.log("git   " + (g.status === 0 ? g.stdout.trim() : "没装（clone/push 需要它）"));
  const d = spawnSync("dsh", ["--version"], { encoding: "utf8" });
  console.log("dsh   " + (d.status === 0 ? d.stdout.trim() : "没装（只有要用本地工作台才需要）"));
  if (!c?.token) { console.log("登录  未登录"); return; }
  console.log("登录  " + c.user + " @ " + baseOf(c));
  try {
    const r = await fetch(baseOf(c) + "/", { method: "HEAD" });
    console.log("平台  " + (r.ok || r.status === 401 ? "可达（" + r.status + "）" : "HTTP " + r.status));
  } catch (e) { console.log("平台  连不上：" + e.message); }
}

// ── 参数与分发 ─────────────────────────────────────────────────────────
function parse(argv) {
  const _ = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
      opts[k] = v;
    } else _.push(a);
  }
  return { _, opts };
}

const HELP = `qiao —— 平台连接器（一把钥匙，接上平台的全部能力）

登录
  qiao login --url <平台地址> [--name 这台电脑的名字]
  qiao status | logout | doctor

代码仓库
  qiao git repos
  qiao git clone <仓库id或名字> [目录]
  qiao git push [--force]

发布到广场（绑定后 push 自动出新版本）
  qiao publish [仓库id或名字] [--branch 分支] [--title 标题] [--desc 说明]

工作区文件（不自动删、冲突不覆盖）
  qiao sync pull  [目录] [--ws 工作区id]
  qiao sync push  [目录] [--ws 工作区id] [--force]
  qiao sync status [目录] [--ws 工作区id]

给 dsh 配 MCP
  qiao dsh config

给本地 AI 工具配模型（OpenAI 兼容）
  qiao connect [--json]

给 dsh / WorkBuddy 写人设
  qiao persona [--out AGENTS.md]

旧写法 qiao repos / clone / push 仍然可用。
`;

const { _, opts } = parse(process.argv.slice(2));
const [cmd, sub] = _;
const rest = _.slice(2);

const run = async () => {
  switch (cmd) {
    case "login": return cmdLogin(opts);
    case "logout": return cmdLogout();
    case "status": return cmdStatus();
    case "doctor": return cmdDoctor();
    case "git": return cmdGit(sub, rest, opts);
    case "publish": return cmdPublish(opts, _.slice(1));
    case "repos":
    case "clone":
    case "push": return cmdGit(cmd, _.slice(1), opts);
    case "sync":
      if (sub === "pull") return syncPull(needCred(), path.resolve(rest[0] || "."), opts.ws);
      if (sub === "push") return syncPush(needCred(), path.resolve(rest[0] || "."), opts.ws, Boolean(opts.force));
      if (sub === "status") return syncStatus(needCred(), path.resolve(rest[0] || "."), opts.ws);
      return fail("sync 支持：pull / push / status");
    case "dsh":
      if (sub === "config") return cmdDshConfig();
      return fail("dsh 支持：config");
    case "connect": return cmdConnect(opts);
    case "persona": return cmdPersona(opts);
    case undefined:
    case "help":
    case "--help": console.log(HELP); return;
    default: fail("不认识这个命令：" + cmd + "\n\n" + HELP);
  }
};

await run();
