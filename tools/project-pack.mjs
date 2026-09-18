// 把「一个工作目录 + 它的 dsh 会话」打包成一个**项目文件夹**。
//
// 依据：方案 §4「核心数据设计：一个项目 = 一个文件夹」——
//   "这是整件事的支点，也是最该先定死的东西"：把元认知从"服务里的日志"
//   变成"可携带的物件"（能带走、能给别人看、能自己回头读）。
//
// 产出结构（照方案 §4 定死）：
//   项目名/
//     manifest.json     # 谁 / 什么时候 / 目标 / 标签
//     chat/             # 原始对话，追加写、永不改写（事实来源）
//     workspace/        # 代码与其他产物（带版本）
//     events.jsonl      # 派生层：可重建的结构化事件
//
// 用法: node tools/project-pack.mjs <工作目录> [--out data/projects] [--name 项目名]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { decodeFrames, parseEvents } from "./dsh-session-export.mjs";
import { groupTurns } from "./dsh-session-recap.mjs";

const SESSIONS_ROOT = path.join(os.homedir(), ".dsh", "sessions");
const SKIP_DIRS = [".git", "node_modules", ".runtime", "data", ".DS_Store"];

/** 找到 cwd 指向某个目录的全部会话（顺序：导出器 → 这次打包的对象）*/
function sessionsFor(cwd) {
  const hits = [];
  for (const proj of fs.readdirSync(SESSIONS_ROOT)) {
    const pd = path.join(SESSIONS_ROOT, proj);
    if (!fs.statSync(pd).isDirectory()) continue;
    for (const sess of fs.readdirSync(pd)) {
      const sd = path.join(pd, sess);
      if (!fs.statSync(sd).isDirectory()) continue;
      const f = fs.readdirSync(sd).find((x) => x.endsWith(".jsonl.zstd"));
      if (!f) continue;
      const file = path.join(sd, f);
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(8192);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      let head = null;
      try { head = JSON.parse(decodeFrames(buf.subarray(0, n)).split("\n")[0]); } catch {}
      if (head?.cwd === cwd) hits.push({ id: sess, file, createdAt: head.createdAt ?? 0 });
    }
  }
  return hits.sort((a, b) => a.createdAt - b.createdAt);
}

/** 从会话事件里抽「结构化事件」——派生层，可随时重建 */
function toEvents(events, sessionId) {
  const rows = [];
  let turn = 0;
  const pending = new Map();
  for (const e of events) {
    const t = e.type;
    if (t === "turn/start") { turn++; rows.push({ t: "turn_start", turn, at: e.time }); }
    else if (t === "user/message") {
      const txt = JSON.stringify(e.data?.content ?? "").slice(0, 200);
      rows.push({ t: "user_ask", turn, at: e.time, chars: txt.length, preview: txt.slice(0, 80) });
    } else if (t === "tool/call") {
      pending.set(e.data?.callId, { at: e.time, name: e.data?.name });
    } else if (t === "tool/result") {
      const txt = JSON.stringify(e.data?.message?.content ?? "");
      const err = /\b(error|failed|denied|ENOENT|EPERM)\b/i.test(txt.slice(0, 400));
      rows.push({ t: err ? "error" : "tool_ok", turn, at: e.time, chars: txt.length });
    } else if (t === "deliverables/presented") {
      for (const f of e.data?.files ?? []) rows.push({ t: "deliverable", turn, at: e.time, path: f.path });
    }
  }
  // 方案 §4：文件夹里最值钱的是转折点 —— 先给一个最朴素的规则
  const errs = rows.filter((r) => r.t === "error").map((r) => r.turn);
  const marked = rows.map((r) => {
    if (r.t === "tool_ok" && errs.filter((x) => x === r.turn).length >= 2) return { ...r, signpost: "卡过但解决了" };
    return r;
  });
  return { session: sessionId, count: marked.length, rows: marked };
}

const args = process.argv.slice(2);
const target = args[0];
if (!target) { console.error("用法: node tools/project-pack.mjs <工作目录> [--out data/projects]"); process.exit(1); }
const arg = (n, d) => { const i = args.indexOf(n); return i > 0 ? args[i + 1] : d; };
const outRoot = path.resolve(arg("--out", "data/projects"));
const cwd = path.resolve(target);
const name = arg("--name", path.basename(cwd));
const projDir = path.join(outRoot, name);

console.log("打包项目:", name);
console.log("  来源目录:", cwd);
fs.mkdirSync(path.join(projDir, "chat"), { recursive: true });

// 1) chat/ —— 原始层，事实来源
const sessions = sessionsFor(cwd);
let totalEvents = 0;
for (const s of sessions) {
  const text = decodeFrames(fs.readFileSync(s.file));
  fs.writeFileSync(path.join(projDir, "chat", s.id + ".jsonl"), text);
  totalEvents += text.split("\n").filter(Boolean).length;
}
console.log("  chat/ :", sessions.length, "个会话 /", totalEvents, "个事件");

// 2) events.jsonl —— 派生层，可从 chat/ 重建
const allRows = [];
for (const s of sessions) {
  const text = fs.readFileSync(path.join(projDir, "chat", s.id + ".jsonl"), "utf8");
  const { events } = parseEvents(text);
  allRows.push(...toEvents(events, s.id).rows);
}
fs.writeFileSync(path.join(projDir, "events.jsonl"), allRows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const signposts = allRows.filter((r) => r.signpost).length;
console.log("  events.jsonl :", allRows.length, "条事件，其中转折点候选", signposts, "个");

// 3) workspace/ —— 产物（排除重目录，避免把 .git 和 data 也搬进去）
const excl = SKIP_DIRS.flatMap((d) => ["--exclude=./" + d]);
const wsDir = path.join(projDir, "workspace");
fs.mkdirSync(wsDir, { recursive: true });
// 走临时 tar 文件而不是管道：管道版本会因没人读 stdout 触发 EPIPE（踩过）
const tmpTar = path.join(projDir, ".workspace.tar");
try {
  execFileSync("tar", [...excl, "-cf", tmpTar, "-C", cwd, "."], { stdio: "pipe" });
  execFileSync("tar", ["-xf", tmpTar, "-C", wsDir], { stdio: "pipe" });
  const n = execFileSync("sh", ["-c", 'find "' + wsDir + '" -type f | wc -l']).toString().trim();
  console.log("  workspace/ :", n, "个文件（" + SKIP_DIRS.join("/") + " 已排除）");
} catch (err) { console.log("  workspace/ 复制警告:", String(err.message).slice(0, 160)); }
finally { try { fs.unlinkSync(tmpTar); } catch {} }

// 4) manifest.json —— 谁 / 什么时候 / 目标 / 标签
const manifest = {
  name,
  sourceDir: cwd,
  packedAt: new Date().toISOString(),
  owner: "(待填)",
  goal: "(待填：这个项目想解决什么)",
  tags: [],
  sessions: sessions.map((s) => ({ id: s.id, createdAt: new Date(s.createdAt).toISOString() })),
  counts: { sessions: sessions.length, events: totalEvents, derivedEvents: allRows.length, signposts },
  format: "ai-learning-platform/project@1",
};
fs.writeFileSync(path.join(projDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("  manifest.json : 已写（owner/goal 待你填）");
console.log("\n✅ 项目已生成:", projDir);