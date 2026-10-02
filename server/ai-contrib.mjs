/**
 * AI 识别「每次提交属于哪个功能」→ 接成「功能 ↔ 贡献者」图（2026-09-29）。
 *
 * 分工（这是这件事能成立的关键）：
 *   · **AI 只做语义**：把提交归到功能节点（短输入 → 短 JSON，小模型最擅长，也便宜）。
 *   · **Git 只做计量**：谁、改了多少行、几次提交 —— 全是确定值，绝不让 AI 数数。
 *
 * 为什么走免费小模型就行：这是个**分类/打标签**任务（提交说明 + 改了哪些文件 → 一个功能名），
 * 不是生成。批量喂（一批几十条提交）、按 head sha 缓存、路径明确的还能直接归属不叫模型。
 *
 * 兜底：模型失败或 JSON 不合法 → 退回"按顶层目录/文件名"的确定性归属，图照样画得出来，
 * 只是精度低一点。**绝不阻塞项目页**。
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadPool, liveChannels, keyOf, buildUpstreamBody } from "./llm-gateway.mjs";

const pexec = promisify(execFile);
const aiFile = (root, id) => path.join(root, "data", "git", "ai", id + ".json");
const bareDir = (root, id) => path.join(root, "data", "git", "repos", id + ".git");

async function git(args, opts = {}) {
  const { stdout } = await pexec("git", args, { maxBuffer: 32 * 1024 * 1024, ...opts });
  return String(stdout);
}

// ── 读提交（带每个提交的 +/- 行数与涉及文件）─────────────────────────────

export async function collectCommits(root, repo, { ref, limit = 80 } = {}) {
  const dir = bareDir(root, repo.id);
  const r = ref || repo.defaultBranch || "main";
  let out;
  try {
    out = await git(["-C", dir, "log", "--no-merges", "--numstat",
      "--format=@@%H\x1f%an\x1f%at\x1f%s", "-n", String(Math.min(limit, 200)), r]);
  } catch { return []; }   // 空仓
  const commits = [];
  let cur = null;
  for (const line of String(out).split("\n")) {
    if (line.startsWith("@@")) {
      const [sha, author, at, ...rest] = line.slice(2).split("\x1f");
      cur = { sha, author, at: Number(at) * 1000, subject: rest.join("\x1f"), files: [], add: 0, del: 0 };
      commits.push(cur);
    } else if (cur && line.trim()) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
      if (m) {
        const add = m[1] === "-" ? 0 : Number(m[1]);
        const del = m[2] === "-" ? 0 : Number(m[2]);
        cur.files.push({ path: m[3], add, del });   // 按文件留 ±行数：归属要按路径算，才不用模型猜
        cur.add += add; cur.del += del;
      }
    }
  }
  return commits;
}

// ── 调一个免费小模型（复用平台网关那套通道/关思考逻辑）────────────────────

export async function callFreeModel(root, { system, user, maxTokens = 1500, timeoutMs = 60000 }) {
  const pool = loadPool(root);
  // 只用免费通道（不含付费、不含"会思考"的测试通道）
  const chain = liveChannels(pool, root).filter((c) => c.kind === "free");
  if (!chain.length) throw new Error("没有可用的免费通道");
  let lastErr = "";
  for (const ch of chain) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const { body } = buildUpstreamBody(ch, {
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        max_tokens: maxTokens, temperature: 0,
      }, pool);
      const r = await fetch(ch.baseURL.replace(/\/+$/, "") + "/chat/completions", {
        method: "POST", signal: ac.signal,
        headers: { "content-type": "application/json", authorization: "Bearer " + keyOf(root, ch) },
        body: JSON.stringify(body),
      });
      clearTimeout(timer);
      const text = await r.text();
      if (r.status !== 200) { lastErr = ch.id + " HTTP " + r.status; continue; }
      let j = {}; try { j = JSON.parse(text); } catch {}
      const content = String(j?.choices?.[0]?.message?.content ?? "").trim();
      if (!content) { lastErr = ch.id + " 空回复"; continue; }
      return { text: content, channel: ch.id, model: ch.model };
    } catch (e) {
      clearTimeout(timer);
      lastErr = ch.id + " " + (e?.name === "AbortError" ? "超时" : String(e?.message ?? e));
    }
  }
  throw new Error("免费通道都失败了：" + lastErr);
}

// ── 确定性兜底：按顶层目录/文件名分组（AI 挂了也能出图）──────────────────

export function fallbackFeatures(commits) {
  const featOf = (file) => {
    const seg = String(file).split("/").filter(Boolean);
    if (seg.length > 1) return seg[0];
    const base = seg[0] || "其它";
    return base.replace(/\.[^.]+$/, "") || "其它";
  };
  const ids = new Map();
  for (const c of commits) {
    for (const f of c.files) {
      const id = featOf(f.path);
      if (!ids.has(id)) ids.set(id, id);
    }
  }
  const features = [...ids.keys()].map((id) => ({ id, name: id }));
  const map = {};
  for (const c of commits) map[c.sha] = c.files.length ? featOf(c.files[0].path) : "其它";
  if (!features.length) features.push({ id: "其它", name: "其它" });
  return { features, map };
}

// ── 解析模型给的 JSON（容忍```json 包裹/多余文字）────────────────────────

export function parseAiJson(text) {
  let t = String(text || "").trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const start = t.indexOf("{"), end = t.lastIndexOf("}");
  if (start >= 0 && end > start) t = t.slice(start, end + 1);
  const j = JSON.parse(t);
  if (!Array.isArray(j.features) || typeof j.map !== "object") throw new Error("结构不对");
  const features = j.features
    .filter((f) => f && f.id)
    .map((f) => ({ id: String(f.id).slice(0, 40), name: String(f.name || f.id).slice(0, 40) }))
    .slice(0, 12);
  if (!features.length) throw new Error("没有功能");
  const ids = new Set(features.map((f) => f.id));
  const map = {};
  for (const [sha, fid] of Object.entries(j.map)) map[sha] = ids.has(String(fid)) ? String(fid) : "其它";
  return { features, map };
}

// ── 纯函数：把提交 + 归属 聚合成图数据（可单测）──────────────────────────

export function aggregate(commits, features, map) {
  const byId = new Map(features.map((f) => [f.id, { id: f.id, name: f.name, commits: 0, add: 0, del: 0, authors: {} }]));
  if (!byId.has("其它")) byId.set("其它", { id: "其它", name: "其它", commits: 0, add: 0, del: 0, authors: {} });
  for (const c of commits) {
    let fid = map[c.sha];
    if (!fid || !byId.has(fid)) fid = "其它";
    const f = byId.get(fid);
    f.commits++;
    f.add += c.add; f.del += c.del;
    const a = (f.authors[c.author] = f.authors[c.author] || { user: c.author, commits: 0, add: 0, del: 0 });
    a.commits++; a.add += c.add; a.del += c.del;
  }
  const list = [...byId.values()].filter((f) => f.commits > 0);
  for (const f of list) {
    f.people = Object.values(f.authors).sort((a, b) => (b.add + b.del) - (a.add + a.del));
    f.total = f.add + f.del;
    f.main = f.people[0] ? f.people[0].user : null;   // 主要贡献者（按改动行数）
  }
  list.sort((a, b) => b.total - a.total);
  const people = {};
  for (const f of list) for (const p of f.people) {
    people[p.user] = people[p.user] || { user: p.user, commits: 0, add: 0, del: 0 };
    people[p.user].commits += p.commits; people[p.user].add += p.add; people[p.user].del += p.del;
  }
  return { features: list, people: Object.values(people).sort((a, b) => (b.add + b.del) - (a.add + a.del)) };
}

function headSha(root, repo) {
  return git(["-C", bareDir(root, repo.id), "rev-parse", "--verify", (repo.defaultBranch || "main") + "^{commit}"])
    .then((s) => s.trim()).catch(() => null);
}

export function readContribution(root, repoId) {
  try { return JSON.parse(fs.readFileSync(aiFile(root, repoId), "utf8")); } catch { return null; }
}
function saveContribution(root, repoId, data) {
  fs.mkdirSync(path.dirname(aiFile(root, repoId)), { recursive: true });
  fs.writeFileSync(aiFile(root, repoId), JSON.stringify(data, null, 2));
}

/**
 * 分析（或读缓存）。缓存键 = 当前 head sha：没有新提交就不重算。
 * @param {object} o.callModel 可注入（单测用假模型）；默认走免费小模型
 * @param {boolean} o.force 忽略缓存
 */
export async function analyzeContribution(root, repo, { ref, force = false, callModel = callFreeModel } = {}) {
  const head = await headSha(root, repo);
  if (!head) return { head: null, at: Date.now(), features: [], people: [], model: null, reason: "空项目" };
  const cached = readContribution(root, repo.id);
  if (!force && cached && cached.head === head && Array.isArray(cached.features)) return cached;

  const commits = await collectCommits(root, repo, { ref });
  if (!commits.length) return { head, at: Date.now(), features: [], people: [], model: null, reason: "还没有提交" };

  // 给模型的输入：只给"提交说明 + 改动文件名"，不给 diff（省 token）
  const lines = commits.slice(0, 80).map((c) =>
    c.sha.slice(0, 8) + " | " + c.author + " | " + String(c.subject).slice(0, 60) +
    " | 文件: " + c.files.slice(0, 6).join(", ").slice(0, 120));
  const system = "你是代码贡献分析助手。只输出 JSON，不要解释。";
  const user = "下面是一个项目的提交记录。请把它归纳成 3~8 个**功能节点**（用中文短名），" +
    "并给每条提交分配一个功能 id。只输出这个 JSON：\n" +
    '{"features":[{"id":"英文短id","name":"中文功能名"}],"map":{"<提交sha前8位>":"<功能id>"}}\n\n' +
    "提交记录：\n" + lines.join("\n");

  let parsed = null, usedModel = null;
  try {
    const res = await callModel(root, { system, user, maxTokens: 1500 });
    parsed = parseAiJson(res.text);
    usedModel = res.model || res.channel || "model";
  } catch (e) {
    parsed = null;
    usedModel = "兜底(按路径)：" + String(e?.message ?? e).slice(0, 80);
  }
  if (!parsed) parsed = fallbackFeatures(commits);

  // map 的键可能是 8 位短 sha → 补全成完整 sha
  const byShort = new Map(commits.map((c) => [c.sha.slice(0, 8), c.sha]));
  const fullMap = {};
  for (const c of commits) fullMap[c.sha] = parsed.map[c.sha] ?? parsed.map[c.sha.slice(0, 8)] ?? "其它";
  for (const [k, v] of Object.entries(parsed.map)) { const full = byShort.get(k); if (full) fullMap[full] = v; }

  const agg = aggregate(commits, parsed.features, fullMap);
  const data = { head, at: Date.now(), ref: ref || repo.defaultBranch, model: usedModel,
    commitCount: commits.length, ...agg };
  saveContribution(root, repo.id, data);
  return data;
}
