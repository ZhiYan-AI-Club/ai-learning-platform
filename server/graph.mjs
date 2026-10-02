/**
 * 「功能图」= 一份可编辑的结构化数据（2026-09-29）—— 见 doc/多人协作-Git-方案.md §16。
 *
 * 为什么把图变成数据，而不是每次让模型现算：
 *   · 图随项目积累：能存、能回退、能 diff（以后可以提交进仓库，真正随 Git 版本化）；
 *   · **人和 AI 改同一份东西**；
 *   · 归属不再靠模型猜：节点带 `paths`，谁改了多少行**由 Git 按路径精确算**；
 *   · 改完图不用叫模型，随时重画。
 *
 * 铁规矩（不遵守就会出事）：**AI 只提 patch、绝不覆盖人工改动**。
 * 每个节点带 `source: "ai" | "human"`；`human` 的节点，AI 的 update/remove 一律跳过。
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { collectCommits, callFreeModel } from "./ai-contrib.mjs";

const pexec = promisify(execFile);
const graphFile = (root, id) => path.join(root, "data", "git", "graph", id + ".json");
const bareDir = (root, id) => path.join(root, "data", "git", "repos", id + ".git");
async function git(args) { return String((await pexec("git", args, { maxBuffer: 32 * 1024 * 1024 })).stdout); }

export function blankGraph() { return { version: 1, nodes: [], edges: [], updatedAt: 0, updatedBy: null }; }

export function readGraph(root, id) {
  try {
    const g = JSON.parse(fs.readFileSync(graphFile(root, id), "utf8"));
    if (g && Array.isArray(g.nodes)) return { edges: [], ...g };
  } catch {}
  return blankGraph();
}
export function saveGraph(root, id, g, by) {
  const out = { version: 1, edges: [], ...g, updatedAt: Date.now() };
  if (by) out.updatedBy = by;
  fs.mkdirSync(path.dirname(graphFile(root, id)), { recursive: true });
  fs.writeFileSync(graphFile(root, id), JSON.stringify(out, null, 2));
  return out;
}

// ── 归属：文件 → 节点（最长前缀匹配），数字全来自 Git ─────────────────────

export function nodeForFile(nodes, file) {
  let best = null, bestLen = -1;
  const f = String(file).replace(/^\/+/, "");
  for (const n of nodes || []) {
    for (const p of n.paths || []) {
      const pp = String(p).replace(/^\/+/, "");
      if (pp && (f === pp || f.startsWith(pp)) && pp.length > bestLen) { best = n; bestLen = pp.length; }
    }
  }
  return best ? best.id : "其它";
}

/** 提交（带每文件 ±行数）+ 节点 → 每节点每人贡献。纯函数。 */
export function attribute(commits, nodes) {
  const byId = new Map();
  const ensure = (id, name) => {
    if (!byId.has(id)) byId.set(id, { id, name: name || id, commits: 0, add: 0, del: 0, authors: {} });
    return byId.get(id);
  };
  for (const n of nodes || []) ensure(n.id, n.name);
  ensure("其它", "其它");
  for (const c of commits || []) {
    const touched = new Set();
    for (const f of c.files || []) {
      const nid = nodeForFile(nodes, f.path);
      const node = byId.get(nid) || ensure(nid, nid);
      node.add += f.add; node.del += f.del;
      const a = (node.authors[c.author] = node.authors[c.author] || { user: c.author, commits: 0, add: 0, del: 0 });
      a.add += f.add; a.del += f.del;
      touched.add(nid);
    }
    for (const nid of touched) {
      const node = byId.get(nid);
      node.commits++;
      node.authors[c.author].commits++;
    }
  }
  const list = [...byId.values()].filter((n) => n.commits > 0);
  for (const n of list) {
    n.people = Object.values(n.authors).sort((a, b) => (b.add + b.del) - (a.add + a.del));
    n.total = n.add + n.del;
    n.main = n.people[0] ? n.people[0].user : null;
  }
  list.sort((a, b) => b.total - a.total || b.commits - a.commits);
  const people = {};
  for (const n of list) for (const p of n.people) {
    people[p.user] = people[p.user] || { user: p.user, commits: 0, add: 0, del: 0 };
    people[p.user].commits += p.commits; people[p.user].add += p.add; people[p.user].del += p.del;
  }
  return { features: list, people: Object.values(people).sort((a, b) => (b.add + b.del) - (a.add + a.del)) };
}

// ── AI：生成 / 提建议（都只产 patch，不直接落盘覆盖）──────────────────────

function extractJson(text) {
  let t = String(text || "").trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s >= 0 && e > s) t = t.slice(s, e + 1);
  return JSON.parse(t);
}
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
function cleanNodes(arr) {
  const out = [], seen = new Set();
  for (const n of Array.isArray(arr) ? arr : []) {
    if (!n) continue;
    // 中文名 slug 会为空 → 兜底给个稳定随机 id（不能因为 id 是中文就把节点丢了）
    const id = slug(n.id) || slug(n.name) || ("n-" + Math.random().toString(36).slice(2, 8));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(n.name || id).slice(0, 40), desc: String(n.desc || "").slice(0, 120),
      paths: (Array.isArray(n.paths) ? n.paths : []).map((p) => String(p).replace(/^\/+/, "")).filter(Boolean).slice(0, 20) });
  }
  return out.slice(0, 12);
}

async function listFiles(root, repo, cap = 220) {
  try {
    const out = await git(["-C", bareDir(root, repo.id), "ls-tree", "-r", "--name-only", repo.defaultBranch || "main"]);
    return out.split("\n").filter(Boolean).slice(0, cap);
  } catch { return []; }
}
function commitLines(commits, cap = 50) {
  return commits.slice(0, cap).map((c) => c.sha.slice(0, 8) + " | " + c.author + " | " + String(c.subject).slice(0, 60) +
    " | " + c.files.slice(0, 6).map((f) => f.path).join(", ").slice(0, 120));
}

/** 首次：让模型从文件+提交归纳功能节点（失败则按顶层目录兜底） */
export async function aiGenerateGraph(root, repo, { callModel = callFreeModel } = {}) {
  const commits = await collectCommits(root, repo);
  const files = await listFiles(root, repo);
  let nodes = null;
  try {
    const system = "你是代码结构分析助手。只输出 JSON，不要解释。";
    const user = "项目文件：\n" + files.join("\n") + "\n\n最近的提交：\n" + commitLines(commits).join("\n") +
      "\n\n请把项目归纳成 3~8 个**功能节点**（中文短名）。每个节点给出：id（英文短横线）、name（中文）、desc（一句话）、" +
      "paths（这个功能对应的**文件或目录前缀**数组，必须来自上面的文件）。\n只输出：{\"nodes\":[{\"id\":\"\",\"name\":\"\",\"desc\":\"\",\"paths\":[]}]}";
    const res = await callModel(root, { system, user, maxTokens: 1800 });
    nodes = cleanNodes(extractJson(res.text).nodes);
    if (!nodes.length) nodes = null;
  } catch { nodes = null; }
  if (!nodes) {
    const top = [...new Set(files.map((f) => f.split("/")[0]).filter(Boolean))].slice(0, 8);
    nodes = (top.length ? top : ["其它"]).map((d) => ({ id: slug(d) || "other", name: d, desc: "（自动按目录归类）", paths: d.includes(".") ? [d] : [d + "/"] }));
  }
  const g = saveGraph(root, repo.id, { nodes: nodes.map((n) => ({ ...n, source: "ai", updatedAt: Date.now() })) });
  return g;
}

/** 之后：模型只提 patch；`source:"human"` 的节点由 applyPatch 保护 */
export async function aiSuggestPatch(root, repo, graph, { callModel = callFreeModel } = {}) {
  const commits = await collectCommits(root, repo);
  const files = await listFiles(root, repo);
  const cur = graph.nodes.map((n) => ({ id: n.id, name: n.name, paths: n.paths, source: n.source || "ai" }));
  try {
    const system = "你是代码结构分析助手。只输出 JSON，不要解释。";
    const user = "当前功能图：\n" + JSON.stringify(cur) +
      "\n\n项目文件：\n" + files.join("\n") + "\n\n最近的提交：\n" + commitLines(commits).join("\n") +
      "\n\n请根据项目现状，给出对功能图的**修改建议**（只提变化，不要重复没变的）。" +
      "**source 为 human 的节点不要动**（不要 update、不要 remove）。\n" +
      "只输出：{\"add\":[{\"id\":\"\",\"name\":\"\",\"desc\":\"\",\"paths\":[]}],\"update\":[{\"id\":\"\",\"name\":\"\",\"paths\":[]}],\"remove\":[\"id\"]}";
    const res = await callModel(root, { system, user, maxTokens: 1800 });
    const j = extractJson(res.text);
    return { add: cleanNodes(j.add), update: Array.isArray(j.update) ? j.update.map((u) => ({ id: slug(u.id), name: u.name ? String(u.name).slice(0, 40) : undefined, paths: Array.isArray(u.paths) ? u.paths.map((p) => String(p).replace(/^\/+/, "")).slice(0, 20) : undefined })).filter((u) => u.id) : [], remove: Array.isArray(j.remove) ? j.remove.map(slug).filter(Boolean) : [] };
  } catch (e) {
    return { add: [], update: [], remove: [], error: String(e?.message ?? e).slice(0, 120) };
  }
}

/** 把 AI 的建议合并进图：**只有 source:"ai" 的节点能被 AI 改**；人工(commit/human)节点一律让路 */
export function applyPatch(graph, patch, by = "ai") {
  const nodes = (graph.nodes || []).map((n) => ({ ...n }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const id of patch.remove || []) {
    const n = byId.get(id);
    if (n && n.source === "ai") { nodes.splice(nodes.indexOf(n), 1); byId.delete(id); }
  }
  for (const u of patch.update || []) {
    const n = byId.get(u.id);
    if (!n || n.source !== "ai") continue;   // 不是 AI 建的，AI 碰不得
    if (u.name) n.name = u.name;
    if (Array.isArray(u.paths)) n.paths = u.paths;
    n.source = "ai"; n.updatedBy = by; n.updatedAt = Date.now();
  }
  for (const a of cleanNodes(patch.add || [])) {
    if (byId.has(a.id)) continue;
    const n = { ...a, source: "ai", updatedBy: by, updatedAt: Date.now() };
    nodes.push(n); byId.set(n.id, n);
  }
  return { ...graph, nodes };
}

// ── 提交时带参数：AI 在提交信息里写 `Feature:` → 脚本解析后直接接进图 ──────
//
// 约定（Git trailer，标准写法，放在提交信息最后）：
//   加上角色移动
//
//   Feature: 角色移动
//   Feature-Paths: player/, input.js        ← 可省；省了就按这次改动的顶层目录推
//
// 为什么这样最好：**AI 在提交那一刻最清楚"这是哪个功能"**，不用事后猜，也不用调模型。
// 优先级：human（人工在页面改的） > commit（提交里声明的） > ai（模型建议）。

/** 某次提交改了哪些顶层目录（Feature-Paths 没给时的兜底） */
async function inferPaths(root, repo, sha) {
  try {
    const out = await git(["-C", bareDir(root, repo.id), "show", "--numstat", "--format=", sha]);
    const set = new Set();
    for (const line of out.split("\n")) {
      const m = /^(?:\d+|-)\t(?:\d+|-)\t(.+)$/.exec(line);
      if (m) { const seg = m[1].split("/"); set.add(seg.length > 1 ? seg[0] + "/" : seg[0]); }
    }
    return [...set].slice(0, 10);
  } catch { return []; }
}

/** 解析提交里的 Feature trailer，把提交声明接进图（幂等：同一 shah 只吃一次） */
export async function ingestTrailers(root, repo) {
  const dir = bareDir(root, repo.id);
  let out;
  try {
    out = await git(["-C", dir, "log",
      "--format=%H\x1f%(trailers:key=Feature,valueonly)\x1f%(trailers:key=Feature-Paths,valueonly)\x1e",
      "-n", "300", repo.defaultBranch || "main"]);
  } catch { return { added: 0, updated: 0, scanned: 0 }; }
  const recs = out.split("\x1e").map((s) => s.replace(/^\n+/, "")).filter(Boolean);
  const graph = readGraph(root, repo.id);
  const byName = new Map((graph.nodes || []).map((n) => [n.name, n]));
  const applied = graph.trailerCommits && typeof graph.trailerCommits === "object" ? graph.trailerCommits : {};
  let added = 0, updated = 0, changed = false;
  for (const rec of recs) {
    const [sha, featureRaw, pathsRaw] = rec.split("\x1f");
    const feature = String(featureRaw || "").split("\n")[0].trim();
    if (!sha || !feature || applied[sha]) continue;
    let node = byName.get(feature);
    const paths = String(pathsRaw || "").split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    if (!node) {
      node = { id: slug(feature) || ("n-" + Math.random().toString(36).slice(2, 8)), name: feature, desc: "",
        paths: paths.length ? paths : await inferPaths(root, repo, sha),
        source: "commit", updatedBy: "commit", updatedAt: Date.now() };
      graph.nodes = graph.nodes || [];
      graph.nodes.push(node); byName.set(feature, node); added++; changed = true;
    } else if (node.source === "ai") {
      // AI 建的节点，允许提交里的声明补路径
      if (paths.length) node.paths = [...new Set([...(node.paths || []), ...paths])];
      node.updatedAt = Date.now(); updated++; changed = true;
    }
    applied[sha] = node.id; changed = true;
  }
  if (changed) saveGraph(root, repo.id, { ...graph, trailerCommits: applied }, graph.updatedBy || "commit");
  return { added, updated, scanned: recs.length };
}

/** 人工保存：新加/改动的节点标 source:"human"（就这样让 AI 以后不敢碰） */
export function saveManual(root, repo, incoming, by) {
  const cur = readGraph(root, repo.id);
  const curById = new Map((cur.nodes || []).map((n) => [n.id, n]));
  const nodes = [];
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const id = slug(raw.id) || slug(raw.name) || ("n-" + Math.random().toString(36).slice(2, 8));
    if (!id) continue;
    const name = String(raw.name || id).slice(0, 40);
    const desc = String(raw.desc || "").slice(0, 120);
    const paths = (Array.isArray(raw.paths) ? raw.paths : String(raw.paths || "").split(","))
      .map((p) => String(p).trim().replace(/^\/+/, "")).filter(Boolean).slice(0, 20);
    const old = curById.get(id);
    const changed = !old || old.name !== name || (old.desc || "") !== desc || JSON.stringify(old.paths || []) !== JSON.stringify(paths);
    nodes.push({ id, name, desc, paths,
      source: changed ? "human" : (old.source || "human"),
      updatedBy: changed ? by : old.updatedBy, updatedAt: changed ? Date.now() : old.updatedAt });
  }
  return saveGraph(root, repo.id, { nodes, edges: cur.edges || [] }, by);
}

/** 图 + 现算的贡献（页面一次拿全） */
export async function graphView(root, repo) {
  const graph = readGraph(root, repo.id);
  const commits = await collectCommits(root, repo);
  const contrib = attribute(commits, graph.nodes);
  return { graph, contrib, commitCount: commits.length };
}
