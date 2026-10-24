#!/usr/bin/env node
/**
 * 平台同步命令行（2026-10-25）—— 给社团电脑用：登录一次，之后 pull / push / status。
 *
 * 为什么要有它（而不是只给 MCP 工具）：
 *   远程 MCP 跑在平台那边，**写不了社团电脑的磁盘**；批量同步（几百个文件、图片）
 *   也不该塞进 JSON-RPC。所以真正的同步在这一层，MCP 负责让 AI 看和取。
 *
 * 登录：设备码（和 dsh 的远程 MCP 同一把 token）—— 浏览器确认一次，本机存 0600 凭据。
 * 同步口径（三条都是故意的）：
 *   · **不自动删**：平台上删了文件，本机不会跟着删（误删找不回来）；
 *   · **冲突不覆盖**：两边都改过的文件先跳过、列出来，人决定；`--force` 才用本机覆盖；
 *   · **base 只记同步过的那一版**：冲突文件不推进 base，下次还会提示，不会悄悄吞掉对方的改动。
 *
 * 用法：
 *   node platform.mjs login --url https://你的平台域名
 *   node platform.mjs status [目录]
 *   node platform.mjs pull [目录] [--ws 工作区id]
 *   node platform.mjs push [目录] [--ws 工作区id] [--force]
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const CRED = process.env.PLATFORM_CRED ? path.resolve(process.env.PLATFORM_CRED) : path.join(os.homedir(), ".platform", "credentials.json");
const STATE = ".platform-sync.json";
const SKIP = new Set([".git", "node_modules", ".platform-sync.json", ".DS_Store"]);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const [k, v] = a.slice(2).split("="); out[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true); }
    else out._.push(a);
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const CMD = args._[0];
const DIR = path.resolve(args._[1] || ".");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const fmt = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + "MB" : n > 1024 ? (n / 1024).toFixed(1) + "KB" : n + "B");

function die(msg) { console.error("❌ " + msg); process.exit(1); }
function loadCred() { try { return JSON.parse(fs.readFileSync(CRED, "utf8")); } catch { return null; } }
function saveCred(j) { fs.mkdirSync(path.dirname(CRED), { recursive: true }); fs.writeFileSync(CRED, JSON.stringify(j, null, 2), { mode: 0o600 }); }

async function api(cred, p, { method = "GET", body } = {}) {
  const r = await fetch(cred.base + p, {
    method,
    headers: { authorization: "Bearer " + cred.token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) throw new Error((j && (j.error || j.message)) || (r.status + " " + text.slice(0, 120)));
  return j ?? {};
}

// ── 本地清单 ────────────────────────────────────────────────────────────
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
  try { return JSON.parse(fs.readFileSync(path.join(dir, STATE), "utf8")); } catch { return { files: {} }; }
}
function saveState(dir, st) {
  fs.writeFileSync(path.join(dir, STATE), JSON.stringify(st, null, 2));
}

// ── 登录 ────────────────────────────────────────────────────────────────
async function login() {
  let base = String(args.url || "").replace(/\/+$/, "");
  if (!base) die("要给平台地址：--url https://你的域名（就是平时打开平台的那个）");
  const name = String(args.name || os.hostname() || "社团电脑").slice(0, 40);
  const code = await (await fetch(base + "/api/mcp/device/code", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }),
  })).json();
  if (!code.device_code) die(code.error || "拿不到授权代码");
  console.log("\n用浏览器打开：\n  " + code.verification_uri_complete);
  console.log("\n代码：" + code.user_code + "（10 分钟内有效）");
  console.log("登录平台后点「授权这台电脑」。\n");
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const r = await fetch(base + "/api/mcp/device/token", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: code.device_code }),
    });
    const j = await r.json();
    if (j.access_token) {
      const cred = { base, token: j.access_token, user: j.user, name: j.name, at: Date.now() };
      saveCred(cred);
      console.log("✅ 已登录：" + j.user + "（这台电脑叫「" + j.name + "」）");
      console.log("\n把下面这段加进 dsh 的 settings.yaml，就能让那台电脑的 AI 直接读写工作区：\n");
      console.log("- id: mcp-platform-remote\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: platform\n    transport: streamable-http\n    url: " + base + "/mcp\n    headers:\n      Authorization: 'Bearer " + j.access_token + "'");
      console.log("\n之后用 `node platform.mjs pull` / `push` 同步文件（凭据存在 " + CRED + "）。");
      return;
    }
    if (j.error && j.error !== "authorization_pending" && j.error !== "slow_down") die(j.error);
  }
  die("等太久了，重新运行一次登录");
}

// ── 同步 ────────────────────────────────────────────────────────────────
async function remoteManifest(cred) {
  return api(cred, "/api/mcp/sync/manifest" + (args.ws ? "?ws=" + encodeURIComponent(args.ws) : ""));
}
async function fetchFile(cred, rel) {
  const q = "?path=" + encodeURIComponent(rel) + (args.ws ? "&ws=" + encodeURIComponent(args.ws) : "");
  const j = await api(cred, "/api/mcp/sync/get" + q);
  if (j.url) {
    const r = await fetch(j.url);
    if (!r.ok) throw new Error("下载链接失败：" + r.status);
    return Buffer.from(await r.arrayBuffer());
  }
  return Buffer.from(j.data || "", "base64");
}
async function putFile(cred, rel, buf, { expectSha256, overwrite }) {
  return api(cred, "/api/mcp/sync/put", { method: "POST", body: {
    path: rel, content: buf.toString("base64"), encoding: "base64",
    overwrite: Boolean(overwrite), expectSha256, ws: args.ws || undefined,
  } });
}

async function pull(cred) {
  const remote = await remoteManifest(cred);
  const state = loadState(DIR);
  const base = state.files || {};
  let got = 0, same = 0; const conflicts = [];
  for (const r of remote.files) {
    const local = path.join(DIR, ...r.path.split("/"));
    let localHash = null;
    try { localHash = sha(fs.readFileSync(local)); } catch {}
    if (localHash === r.sha256) { base[r.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime }; same++; continue; }
    const baseHash = base[r.path]?.sha256;
    if (localHash && baseHash && localHash !== baseHash) { conflicts.push(r.path); continue; }
    const data = await fetchFile(cred, r.path);
    if (sha(data) !== r.sha256) { console.error("⚠️ " + r.path + " 下载后校验不对，跳过"); conflicts.push(r.path); continue; }
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, data);
    base[r.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime };
    got++;
    if (got % 20 === 0) console.log("  已下载 " + got + " 个…");
  }
  saveState(DIR, { base: cred.base, user: cred.user, ws: remote.ws, syncedAt: Date.now(), files: base });
  console.log("✅ 拉取完成：下载 " + got + " 个，未变 " + same + " 个" + (conflicts.length ? "，冲突 " + conflicts.length + " 个（本机也改过，没覆盖）" : ""));
  if (conflicts.length) console.log("  冲突文件：\n   - " + conflicts.slice(0, 30).join("\n   - ") + (conflicts.length > 30 ? "\n   …" : ""));
}

async function push(cred) {
  const remote = await remoteManifest(cred);
  const byPath = new Map(remote.files.map((f) => [f.path, f]));
  const state = loadState(DIR);
  const base = state.files || {};
  const local = localManifest(DIR);
  let up = 0, same = 0; const conflicts = [];
  for (const l of local) {
    const r = byPath.get(l.path);
    if (r && r.sha256 === l.sha256) { base[l.path] = { sha256: r.sha256, size: r.size, mtime: r.mtime }; same++; continue; }
    const baseHash = base[l.path]?.sha256;
    const canWrite = !r || baseHash === r.sha256 || args.force;
    if (!canWrite) { conflicts.push(l.path); continue; }
    const data = fs.readFileSync(path.join(DIR, ...l.path.split("/")));
    const res = await putFile(cred, l.path, data, { overwrite: Boolean(r), expectSha256: r?.sha256 });
    base[l.path] = { sha256: res.sha256, size: data.length, mtime: Date.now() };
    up++;
  }
  saveState(DIR, { base: cred.base, user: cred.user, ws: remote.ws, syncedAt: Date.now(), files: base });
  console.log("✅ 推送完成：上传 " + up + " 个，未变 " + same + " 个" + (conflicts.length ? "，冲突 " + conflicts.length + " 个（平台上的版本也改过，没覆盖；确认后用 --force）" : ""));
  if (conflicts.length) console.log("  冲突文件：\n   - " + conflicts.slice(0, 30).join("\n   - ") + (conflicts.length > 30 ? "\n   …" : ""));
}

async function status(cred) {
  const remote = await remoteManifest(cred);
  const byPath = new Map(remote.files.map((f) => [f.path, f]));
  const state = loadState(DIR);
  const base = state.files || {};
  const local = localManifest(DIR);
  const localBy = new Map(local.map((f) => [f.path, f]));
  let newLocal = 0, newRemote = 0, changedLocal = 0, changedRemote = 0, conflict = 0, same = 0;
  for (const l of local) {
    const r = byPath.get(l.path);
    if (!r) { newLocal++; continue; }
    if (r.sha256 === l.sha256) { same++; continue; }
    const baseHash = base[l.path]?.sha256;
    if (baseHash && l.sha256 !== baseHash && r.sha256 !== baseHash) { conflict++; continue; }
    if (l.sha256 !== baseHash) changedLocal++; else changedRemote++;
  }
  for (const r of remote.files) if (!localBy.has(r.path)) newRemote++;
  console.log("本地 " + DIR);
  console.log("  未变 " + same + " · 本地新增 " + newLocal + " · 平台新增 " + newRemote +
    " · 本地改了 " + changedLocal + " · 平台改了 " + changedRemote + " · 冲突 " + conflict);
  console.log(conflict || changedLocal || newLocal ? "→ push 会上传本地的改动（冲突要 --force）" : "→ 没有要推的");
  console.log(changedRemote || newRemote ? "→ pull 会拉下平台的改动" : "→ 没有要拉的");
}

// ── 入口 ────────────────────────────────────────────────────────────────
const cred = loadCred();
if (CMD === "login") await login();
else if (!cred) die("还没登录：先运行 `node platform.mjs login --url https://你的平台域名`");
else if (CMD === "pull") await pull(cred);
else if (CMD === "push") await push(cred);
else if (CMD === "status") await status(cred);
else {
  console.log("用法：\n  node platform.mjs login --url https://平台域名\n  node platform.mjs status [目录]\n  node platform.mjs pull [目录] [--ws 工作区]\n  node platform.mjs push [目录] [--ws 工作区] [--force]");
}
