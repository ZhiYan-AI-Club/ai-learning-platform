// 复盘器（阶段 1）：把会话事件流压缩成"少量但保真"的上下文，交给 AI 复盘。
//
// 解决的核心问题：一次会话有 1162 个事件 / 4.3MB，直接喂给模型既贵又超上下文。
// 但其中 60% 是调度噪声（tool/ptc-dispatch、step/start…），真正有信息量的是
// 用户说了什么、AI 回了什么、调了哪些工具、产出了什么文件。
//
// 做法：按"信息密度"分层 —— 噪声直接丢，工具结果只留结论，用户/  AI 消息截断，
//       交付物完整保留；超预算时按固定顺序逐级降级（先砍结果、最后才砍用户消息）。
//
// 用法: node tools/dsh-session-recap.mjs <session.jsonl.zstd> [--budget 24000] [--out data/derived]
import fs from "node:fs";
import path from "node:path";
import { decodeFrames, parseEvents } from "./dsh-session-export.mjs";

// 纯调度噪声：丢了不影响任何结论
const DROP = new Set(["tool/ptc-dispatch", "tool/ptc-dispatch-start", "agent/inbox/spliced",
  "step/start", "step/end", "request/header", "request/context", "session/title-llm-request",
  "web/deepseek-search-llm-request", "permission/preset", "sandbox/mode", "approval/policy",
  "agent-preset/selected", "system/message"]);

function extractText(v) {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(extractText).filter(Boolean).join("\n");
  if (v && typeof v === "object") {
    if (typeof v.text === "string") return v.text;
    if (v.content !== undefined) return extractText(v.content);
  }
  return "";
}
/** 用户消息里混着系统注入（跨会话记忆提醒等），先剥掉 —— 它们不是用户说的话 */
function cleanUserText(s) {
  return String(s ?? "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<[^>]{1,80}>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
/** 工具参数里装的是整段代码；只提取"要干什么"，不搬代码 */
function toolIntent(args) {
  let o; try { o = JSON.parse(args); } catch { return oneLine(args, 70); }
  const code = o.code ?? o.command ?? "";
  if (!code) return oneLine(args, 70);
  const m = code.match(/tools\.(\w+)\(\s*\{?\s*([^\n]{0,90})/);
  if (m) return m[1] + " · " + oneLine(m[2].replace(/[`"]/g, ""), 60);
  const firstMeaningful = code.split("\n").find((l) => l.trim() && !/^(\/\/|import|const|let|var|\}|\{)/.test(l.trim()));
  return oneLine(firstMeaningful ?? code, 70);
}
function classifyInner(args) {
  const pats = [
    [/tools\.bash\(/, "Bash"], [/tools\.read\(/, "Read"], [/tools\.edit\(/, "Edit"],
    [/tools\.write\(/, "Write"], [/tools\.grep\(/, "Grep"], [/tools\.glob\(|fast_locate/, "查找"],
    [/tools\.present\(/, "交付"], [/tools\.web_search|tools\.web_fetch/, "联网"],
    [/tools\.skill\(/, "技能"], [/tools\.memory\(/, "记忆"], [/tools\.subagent/, "子代理"],
  ];
  for (const [re, name] of pats) if (re.test(args)) return name;
  return "其他";
}
const cut = (s, n) => (!s ? "" : s.length <= n ? s : s.slice(0, n) + " …[+" + (s.length - n) + "字]");
const oneLine = (s, n) => cut(String(s).replace(/\s+/g, " ").trim(), n);

/** 把事件流整理成"轮 → 条目"的结构 */
export function groupTurns(events) {
  const turns = [];
  let cur = null;
  const stats = { title: "", first: null, last: null, tools: {}, inner: {}, usage: { in: 0, out: 0 },
    userMsgs: 0, aiMsgs: 0, toolCalls: 0, toolErrors: 0, deliverables: [], deliverSet: new Set() };

  for (const e of events) {
    const t = e.type;
    if (typeof e.time === "number") { if (stats.first === null) stats.first = e.time; stats.last = e.time; }
    if (DROP.has(t)) continue;

    if (t === "session/title") { stats.title = e.data?.title ?? stats.title; continue; }
    if (t === "turn/start") { cur = { turn: turns.length + 1, time: e.time, items: [] }; turns.push(cur); continue; }
    if (cur === null) { cur = { turn: 1, time: e.time, items: [] }; turns.push(cur); }

    if (t === "user/message") {
      const utext = cleanUserText(extractText(e.data?.content));
      // 纯系统注入（记忆提醒 / runtime context）剥完就空了，别留空壳占预算
      if (utext && !/^Current runtime context/i.test(utext)) {
        stats.userMsgs++;
        cur.items.push({ k: "user", text: utext, time: e.time });
      }
    } else if (t === "assistant/message") {
      stats.aiMsgs++;
      const u = e.data?.usage;
      if (u) { stats.usage.in += u.inputTokens ?? 0; stats.usage.out += u.outputTokens ?? 0; }
      cur.items.push({ k: "ai", text: extractText(e.data?.message?.content), time: e.time });
    } else if (t === "tool/call") {
      stats.toolCalls++;
      const name = e.data?.name ?? "?";
      stats.tools[name] = (stats.tools[name] ?? 0) + 1;
      const innerName = classifyInner(e.data?.arguments ?? "");
      stats.inner[innerName] = (stats.inner[innerName] ?? 0) + 1;
      cur.items.push({ k: "tool", name, args: toolIntent(e.data?.arguments ?? ""), callId: e.data?.callId });
    } else if (t === "tool/result") {
      const txt = extractText(e.data?.message?.content);
      const isErr = /\b(error|failed|denied|not found|ENOENT|EPERM)\b/i.test(txt.slice(0, 400));
      if (isErr) stats.toolErrors++;
      const last = [...cur.items].reverse().find((i) => i.k === "tool" && !i.result);
      if (last) last.result = { len: txt.length, err: isErr, head: oneLine(txt, 160) };
    } else if (t === "deliverables/presented") {
      for (const f of e.data?.files ?? []) {
        if (stats.deliverSet.has(f.path)) continue;
        stats.deliverSet.add(f.path);
        stats.deliverables.push(f.path);
        cur.items.push({ k: "deliver", path: f.path, desc: f.description ?? "" });
      }
    }
  }
  return { turns, stats };
}

/** 按预算渲染；超预算就逐级降级 */
export function render(turns, stats, budget) {
  const head = [
    "# 会话骨架",
    "",
    "- 标题：" + (stats.title || "(无)"),
    "- 轮次：" + turns.length + " ｜ 用户消息 " + stats.userMsgs + " ｜ AI 消息 " + stats.aiMsgs,
    "- 内部动作：" + Object.entries(stats.inner).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + "×" + v).join(" / "),
    "- 工具调用：" + stats.toolCalls + " 次 —— " +
      Object.entries(stats.tools).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + "×" + v).join(" / "),
    "- Token：输入 " + stats.usage.in.toLocaleString() + " ｜ 输出 " + stats.usage.out.toLocaleString(),
    "- 工具报错：" + stats.toolErrors + " 次",
    "- 交付物 " + stats.deliverables.length + " 个：" + stats.deliverables.map((p) => path.basename(p)).join("、"),
    "",
    "## 时间线",
    "",
  ].join("\n");

  // 降级档位：[用户消息上限, AI 消息上限, 是否保留工具结果详情]
  const levels = [[800, 700, true], [600, 400, true], [400, 250, false], [250, 120, false], [120, 60, false]];

  for (let li = 0; li < levels.length; li++) {
    const [uMax, aMax, keepResult] = levels[li];
    const body = turns.map((tn) => {
      const lines = ["### 轮 " + tn.turn];
      for (const it of tn.items) {
        if (it.k === "user") lines.push("**用户**：" + oneLine(it.text, uMax));
        else if (it.k === "ai") lines.push("**AI**：" + oneLine(it.text, aMax));
        else if (it.k === "tool") {
          const r = it.result;
          const rTxt = r ? (r.err ? "❌" : "✅") + (keepResult ? " " + r.head : " (" + r.len + "字)") : "";
          lines.push("  - " + oneLine(it.args, 110) + " " + rTxt);
        } else if (it.k === "deliver") lines.push("  - 交付 " + it.path + (it.desc ? "（" + it.desc + "）" : ""));
      }
      return lines.join("\n");
    }).join("\n\n");
    const out = head + body;
    if (out.length <= budget || li === levels.length - 1) {
      return { text: out, level: li, chars: out.length };
    }
  }
  return { text: head, level: 99, chars: head.length };
}

/** 把压缩上下文包成一份可直接投喂的复盘任务书 */
export function buildPrompt(context, stats) {
  return [
    "# 任务：复盘一次「与 AI 协作」的过程",
    "",
    "你看到的是一份**压缩后的会话骨架**（原文约 3.5MB 的事件流，已压到几十 KB）。",
    "请基于它产出一份结构化复盘。",
    "",
    "## 硬性要求",
    "1. **不要编造**骨架里没有的内容；不确定的地方明说「骨架里看不出」。",
    "2. 聚焦**协作过程本身**（怎么问、怎么推进、卡在哪、怎么解决），不是复述技术细节。",
    "3. **不打分、不排名、不给 KPI**（这是明确约定：分析不做量化）。",
    "4. 用 Markdown，中文，大白话优先。",
    "",
    "## 输出结构",
    "1. **一句话**：这次协作解决了什么",
    "2. **过程分段**：按阶段拆（每个阶段：目标 / 怎么推进 / 卡在哪 / 怎么解决）",
    "3. **协作模式观察**：提问质量、返工与绕路、关键决策点、哪些地方 AI 明显帮上了 / 明显没帮上",
    "4. **可复用的做法**：3~5 条，写成人能照着做的动作",
    "5. **下次可以改进的地方**：2~3 条，要具体到「下次遇到 X 就 Y」",
    "6. **数据附录**：轮次/工具调用/交付物等客观数字",
    "",
    "---",
    "",
    "<会话骨架>",
    context,
    "</会话骨架>",
  ].join("\n");
}
// ── CLI ──────────────────────────────────────────────────────
if (path.resolve(process.argv[1] ?? "") === (await import("node:url")).fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error("用法: node tools/dsh-session-recap.mjs <session.jsonl.zstd> [--budget N] [--out DIR]"); process.exit(1); }
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const budget = Number(arg("--budget", 60000));   // 字符数；中文约 1.6 字符/token
  const outDir = arg("--out", "data/derived");

  const raw = fs.readFileSync(file);
  const { events } = parseEvents(decodeFrames(raw));
  const { turns, stats } = groupTurns(events);
  const r = render(turns, stats, budget);

  const rawChars = decodeFrames(raw).length;
  console.log("原始：", (rawChars / 1024 / 1024).toFixed(2), "MB /", events.length, "事件");
  console.log("压缩：", (r.chars / 1024).toFixed(1), "KB（降级档位 L" + r.level + "）");
  console.log("压缩比：", (r.chars / rawChars * 100).toFixed(2) + "%");
  console.log("关键事实保留：交付物 " + stats.deliverables.length + " / 工具种类 " + Object.keys(stats.tools).length + " / 工具报错 " + stats.toolErrors + " / 用户消息 " + stats.userMsgs);

  const project = path.basename(path.dirname(path.dirname(file)));
  const session = path.basename(path.dirname(file));
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, session + ".context.md");
  fs.writeFileSync(target, r.text);
  console.log("已写出：", target);
  const pTarget = path.join(outDir, session + ".prompt.md");
  fs.writeFileSync(pTarget, buildPrompt(r.text, stats));
  console.log("已写出：", pTarget, "（可直接投喂给 AI）");
}