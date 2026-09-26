#!/usr/bin/env node
/**
 * 反馈收件箱 CLI —— 把平台上的反馈拉到手边，不用再开管理页。
 *
 * 反馈现在有三条进来的路（都落到服务器上同一个 `data/platform/feedback.json`）：
 *   1. 学生在网页上点「反馈」
 *   2. 工作台里的 AI 用 MCP 工具 `send_feedback`（学生只要说"帮我报个 bug"）
 *   3. 这个 CLI 的 `send`（你或别的 agent 在命令行里提）
 * 出去的路就是三条子命令：`list` 看、`watch` 盯着并弹通知、`done` 标记处理完。
 *
 * 用法：
 *   node tools/feedback.mjs list [--open] [--limit 20] [--json]
 *   node tools/feedback.mjs watch [--every 20] [--once] [--no-notify] [--all]
 *   node tools/feedback.mjs done <id> [--undo]
 *   node tools/feedback.mjs send "文本" [--page 页面] [--as 账号]
 *
 * 连接方式：默认走 SSH（和 deploy.sh 同一台机器、同一把钥匙），所以本机不用存任何密码：
 *   PLATFORM_HOST    默认 root@43.128.43.12
 *   PLATFORM_SSH_KEY 默认 ~/.ssh/id_ed25519
 *   PLATFORM_FEEDBACK_FILE 默认 /opt/ai-platform/data/platform/feedback.json
 * 只在"确实没有 SSH"的机器上才需要 `--http <基址> --key <平台钥匙>`（走 /api/feedback）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST = process.env.PLATFORM_HOST ?? "root@43.128.43.12";
const KEY = process.env.PLATFORM_SSH_KEY ?? path.join(os.homedir(), ".ssh", "id_ed25519");
const REMOTE = process.env.PLATFORM_FEEDBACK_FILE ?? "/opt/ai-platform/data/platform/feedback.json";
const STATE = path.join(ROOT, ".runtime", "feedback-seen.json");
const INBOX = path.join(ROOT, ".runtime", "feedback-inbox.md");

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "list";
const flag = (name, def = undefined) => {
  const i = argv.indexOf("--" + name);
  if (i < 0) return def;
  const next = argv[i + 1];
  return next === undefined || next.startsWith("--") ? true : next;
};

function ssh(args, input) {
  return execFileSync("ssh", ["-i", KEY, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", HOST, ...args],
    { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}
function fetchAll() {
  const raw = ssh(["cat " + REMOTE]);
  try { return JSON.parse(raw); } catch { throw new Error("反馈文件读不出来（不是 JSON？）：" + raw.slice(0, 120)); }
}
function when(ms) {
  const d = new Date(ms), p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function line(x, i) {
  const flag = x.done ? "已处理" : "待处理";
  return `${i + 1}. [${flag}] ${when(x.at)} ${x.name ?? x.user}${x.page ? " @ " + x.page : ""}\n` +
    `   ${String(x.text ?? "").split("\n").join("\n   ")}\n   id: ${x.id}`;
}
function notify(title, body) {
  if (process.platform !== "darwin") return;
  try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`]); }
  catch { /* 通知弹不出来不该影响看反馈 */ }
}
function loadState() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return { seen: [] }; } }
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify({ ...s, at: Date.now() }, null, 2) + "\n");
}
function appendInbox(items) {
  fs.mkdirSync(path.dirname(INBOX), { recursive: true });
  const text = items.map((x) => `## ${when(x.at)} ${x.name ?? x.user}${x.page ? " @" + x.page : ""}\n\n${x.text}\n\nid: \`${x.id}\`\n`).join("\n");
  fs.appendFileSync(INBOX, text);
}

if (cmd === "list") {
  const all = fetchAll();
  const onlyOpen = Boolean(flag("open"));
  const limit = Number(flag("limit", 20));
  const items = (onlyOpen ? all.filter((x) => !x.done) : all).slice(0, limit);
  if (flag("json")) { console.log(JSON.stringify(items, null, 2)); }
  else if (!items.length) { console.log(onlyOpen ? "没有待处理的反馈。" : "收件箱是空的。"); }
  else {
    console.log(`反馈 ${items.length} 条（共 ${all.length} 条，其中待处理 ${all.filter((x) => !x.done).length} 条）\n`);
    console.log(items.map(line).join("\n\n"));
  }
} else if (cmd === "watch") {
  const every = Math.max(5, Number(flag("every", 20)));
  const once = Boolean(flag("once"));
  const quiet = Boolean(flag("no-notify"));
  const first = !fs.existsSync(STATE);
  const state = loadState();
  const tick = () => {
    let all;
    try { all = fetchAll(); } catch (e) { console.log(`[${new Date().toLocaleTimeString()}] 拉取失败：${e.message}`); return; }
    // 第一次跑：把**所有待处理**的当作新的（它们本来就是没人看过的），之后只报没见过的
    const unseen = all.filter((x) => !state.seen.includes(x.id) && (flag("all") || first ? true : !x.done));
    if (unseen.length) {
      state.seen.push(...unseen.map((x) => x.id));
      saveState(state);
      appendInbox(unseen);
      const head = unseen[0];
      const body = `${unseen.length} 条新反馈｜${head.name ?? head.user}：${String(head.text).replace(/\s+/g, " ").slice(0, 80)}`;
      console.log(`\n===== ${new Date().toLocaleString()} 新反馈 ${unseen.length} 条 =====`);
      console.log(unseen.map(line).join("\n\n"));
      console.log(`（原文也追加到了 ${path.relative(ROOT, INBOX)}）`);
      if (!quiet) notify("平台反馈", body);
    } else if (!once && !quiet) {
      process.stdout.write(".");   // 活着的心跳，别刷屏
    }
  };
  tick();
  if (!once) {
    console.log(`\n盯着收件箱（每 ${every} 秒一次，Ctrl-C 停）。新反馈会弹 macOS 通知并打印在这里。`);
    setInterval(tick, every * 1000);
  }
} else if (cmd === "done") {
  const id = argv[1];
  if (!id) { console.error("用法：node tools/feedback.mjs done <id> [--undo]"); process.exit(2); }
  const undo = Boolean(flag("undo"));
  const script = [
    "import json,sys",
    `p = ${JSON.stringify(REMOTE)}`,
    `target = ${JSON.stringify(id)}`,
    `val = ${undo ? "False" : "True"}`,
    "d = json.load(open(p))",
    "hit = [x for x in d if x.get('id') == target]",
    "if not hit: print('NO_SUCH_ID'); sys.exit(0)",
    "for x in hit: x['done'] = val",
    "json.dump(d, open(p, 'w'), ensure_ascii=False, indent=2)",
    "print('OK', target, 'done =', val)",
  ].join("\n");
  const out = ssh(["python3 -"], script);
  console.log(out.trim());
} else if (cmd === "send") {
  const text = argv[1];
  if (!text || text.startsWith("--")) { console.error('用法：node tools/feedback.mjs send "文本" [--page 页面] [--as 账号]'); process.exit(2); }
  if (text.trim().length < 4) { console.error("多写两句吧（至少 4 个字）"); process.exit(2); }
  const as = String(flag("as", "again"));
  const page = String(flag("page", "命令行"));
  const script = [
    "import json,time",
    `p = ${JSON.stringify(REMOTE)}`,
    `text = ${JSON.stringify(text)}`,
    `user = ${JSON.stringify(as)}`,
    `page = ${JSON.stringify(page)}`,
    "try: d = json.load(open(p))",
    "except Exception: d = []",
    "item = {'id': 'f-' + format(int(time.time()*1000), 'x'), 'user': user, 'name': user, 'text': text,",
    "        'page': page, 'ua': 'tools/feedback.mjs', 'at': int(time.time()*1000), 'done': False}",
    "d.insert(0, item)",
    "json.dump(d[:500], open(p, 'w'), ensure_ascii=False, indent=2)",
    "print('OK', item['id'])",
  ].join("\n");
  console.log(ssh(["python3 -"], script).trim());
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*?/, "").replace(/^ \* ?/gm, ""));
  process.exit(cmd === "help" || cmd === "--help" ? 0 : 2);
}
