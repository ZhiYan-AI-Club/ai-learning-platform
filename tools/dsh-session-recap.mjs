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
  const base = (v) => path.basename(String(v ?? ""));
  // 常见工具：按参数形状认出来，直接说人话（别把原始 JSON 塞进记录里）
  if (Array.isArray(o.todos)) return "记下待办 " + o.todos.length + " 条";
  if (o.file_path && typeof o.content === "string" && o.new_string === undefined && o.old_string === undefined) {
    return "写文件 " + base(o.file_path) + "（" + o.content.length + " 字）";
  }
  if (o.file_path && (o.old_string !== undefined || o.new_string !== undefined)) return "改文件 " + base(o.file_path);
  if (o.pattern !== undefined) return "搜索「" + oneLine(o.pattern, 30) + "」";
  if (o.file_path && !o.content) return "读文件 " + base(o.file_path);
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
/** 安全截断：绝不在 emoji 的代理对中间切开 —— 切开会产生非法字符，
 *  上游 JSON 解析会直接报 unexpected end of hex escape（已踩过） */
function safeCut(s, n) {
  const str = String(s ?? "");
  if (str.length <= n) return str;
  let head = str.slice(0, n);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);   // 末尾是半个 emoji，丢掉
  return head;
}
const cut = (s, n) => (!s ? "" : s.length <= n ? s : safeCut(s, n) + " …[+" + (s.length - n) + "字]");
/** 时间点：骨架里用它分段，避免出现「第几轮」这种机械编号 */
function clock(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "（时间不明）";
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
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
    "# 这次协作的经过（线索是「你说的话」）",
    "",
    "- 一共 " + turns.length + " 段 ｜ 你开口 " + stats.userMsgs + " 次 ｜ AI 自己动手 " + stats.toolCalls + " 步",
    "- 做出东西：" + (stats.deliverables.length ? stats.deliverables.map((p) => path.basename(p)).join("、") : "（没有落成文件）"),
    (stats.first && stats.last ? "- 时间：从 " + clock(stats.first) + " 到 " + clock(stats.last) : "- 时间：记录里看不出"),
    "",
    "> 下面**以你说的话为线索**：每说一句，就跟一段「AI 照着做了什么」。",
    "",
  ].join("\n");

  // 降级档位：[用户消息上限, AI 消息上限, 是否保留工具结果详情]
  const levels = [[800, 700, true], [600, 400, true], [400, 250, false], [250, 120, false], [120, 60, false]];
  let spoke = 0;   // 数"你第几次开口"

  for (let li = 0; li < levels.length; li++) {
    const [uMax, aMax, keepResult] = levels[li];
    const body = turns.map((tn) => {
      const lines = [];
      const users = tn.items.filter((it) => it.k === "user");
      if (users.length) {
        spoke++;
        lines.push("### 第 " + spoke + " 次开口 ｜ " + clock(tn.time));
        for (const u of users) lines.push("**你说**：" + oneLine(u.text, uMax));
      } else {
        lines.push("### " + clock(tn.time) + " ｜ 这一段你没说话，AI 自己继续");
      }
      const steps = [];
      let aiSaid = "";
      for (const it of tn.items) {
        if (it.k === "ai") { if (aMax > 0 && String(it.text || "").trim()) aiSaid = oneLine(it.text, aMax); }
        else if (it.k === "tool") {
          if (aMax === 0) continue;   // 最后一档只留你说了什么
          const r = it.result;
          // 写文件/改文件/记待办/读文件/搜索 这类，结果是英文样板（"The file … updated"），
          // 对复盘没用；只有"跑命令"的输出才保留（里面常有真正的证据，如"升级次数: 0"）
          const noisy = /^(写文件|改文件|记下待办|读文件|搜索)/.test(String(it.args));
          const detail = r && keepResult && !noisy ? " " + r.head : "";
          const rTxt = r ? (r.err ? "❌ 失败" : "✅") + detail : "";
          steps.push(oneLine(it.args, 100) + " " + rTxt);
        } else if (it.k === "deliver") steps.push("交付 " + it.path + (it.desc ? "（" + it.desc + "）" : ""));
      }
      if (steps.length) {
        lines.push("**AI 接着做了 " + steps.length + " 步**：");
        steps.forEach((s, i) => lines.push("  " + (i + 1) + ". " + s));
      } else {
        lines.push("**AI 只回话，没动手。**");
      }
      if (aiSaid) lines.push("**AI 说**：" + aiSaid);
      return lines.join("\n");
    }).join("\n\n");
    const out = head + body;
    if (out.length <= budget) return { text: out, level: li, chars: out.length };
    if (li === levels.length - 1) {
      // 降到底还超预算：**绝不能从尾部砍** —— 那丢掉的正好是最近发生的事，
      // 复盘出来会变成"只讲到一半"（真踩过：5.3MB 的会话，报告只覆盖到中午，
      // 下午刚做完的服务器部署整段不见了）。
      // 改成保两头：尾部（最新进展）优先占 6 成，剩下给开头（定调），中间标注省略。
      const segs = body.split("\n\n");            // 每个 turn 一段（段内没有空行）
      const keep = Math.max(0, budget - head.length - 140);
      const backBudget = Math.floor(keep * 0.6);
      const back = [];
      let bLen = 0, j = segs.length - 1;
      while (j >= 0 && bLen + segs[j].length + 2 <= backBudget) { back.unshift(segs[j]); bLen += segs[j].length + 2; j--; }
      const front = [];
      let fLen = 0, i = 0;
      const frontBudget = keep - bLen;
      while (i <= j && fLen + segs[i].length + 2 <= frontBudget) { front.push(segs[i]); fLen += segs[i].length + 2; i++; }
      const omitted = j - i + 1;
      const mid = omitted > 0
        ? "\n\n（中间省略了 " + omitted + " 段 —— 这次记录太长，先保开头和最近的）\n\n"
        : "\n\n";
      const t = head + front.join("\n\n") + mid + back.join("\n\n");
      return { text: safeCut(t, budget), level: 99, chars: t.length, truncated: true, omitted };
    }
  }
  return { text: head, level: 99, chars: head.length };
}

/** 把压缩上下文包成一份可直接投喂的复盘任务书 */
export function buildPrompt(context, stats) {
  return [
    "# 任务：给这位学生写一份「这次和 AI 协作」的复盘",
    "",
    "读的人是**这位学生本人**。唯一目的：让他下次和 AI 配合时更省事、更有掌控感。",
    "所以整篇的主语必须是「**你**」——AI 做了什么，只是「你的指令产生了什么结果」的证据。",
    "",
    "## 硬性要求",
    "1. **不要编造**；记录里看不出来的，就说「记录里看不出」。",
    "2. **绝对不要出现技术词**：不写 token、工具调用、会话、骨架、轮次、模型、prompt、脚本语言名。",
    "   该说「你说了一句话」「AI 动手改了 3 次」「花了约 3 分钟」。",
    "3. **不打分、不排名、不评等级**。",
    "4. **多用符号和表格**，让人扫一眼就抓到重点。",
    "5. 中文、短句、Markdown。像坐在同学旁边，指着屏幕跟他讲一遍。",
    "6. **归功要分清**：AI 自己完成的事，不能写成你的功劳；反过来，你说得清楚、或及时纠偏，一定要点出来。",
    "7. **如果你几乎没参与**（只给了一句方向就放手），不要硬夸。如实写「这次你只在开头说了一句，后面都是 AI 自己跑的」，",
    "   然后给「下次怎么参与」的具体动作。**如实 > 好听。**",
    "8. 记录按时间顺序排；结尾就是最近发生的事，漏掉它是最严重的错误。",
    "",
    "## 输出结构（标题照抄，符号不要改）",
    "### 🎯 这次你做成了什么",
    "一句话，不超过 40 字，主语是「你」。",
    "### 🧭 你和 AI 是怎么配合的",
    "按时间写，每一步三小段：**你说了什么**（引用你的原话）→ **AI 做了什么**（压成一句）→ **结果**。",
    "3~6 步。每步用状态符号开头：🟢 顺利 / 🟡 绕了一下 / 🔴 卡住过。",
    "### 🔀 你拍板的地方",
    "你定方向、喊停、纠偏、加要求的地方，逐条列。",
    "如果你全程没介入，就写：「这次你只在开头给了一句方向，后面都是 AI 自己跑完的」——并说清这带来的好处和代价。",
    "### 🧱 卡住的地方",
    "卡在哪 → **是谁、怎么把它拉回来的**（你出手了，还是 AI 自己解决的）。",
    "一次都没卡就写「这次很顺，没卡住」。",
    "### 💡 你做得好的协作动作",
    "2~3 条，每条必须能**引用你的原话或你的动作**作依据（例如「你说清了要给谁玩」）。",
    "如果找不到依据，不要硬凑；直接写「这次你的话太少，还看不出你的判断」，再给一条下次马上能用的动作。",
    "### 🚀 下次换个说法",
    "2 条，写成「下次别只说 X，试着说 Y」。X 用你这次的原话，Y 给一句可以直接照抄的话。",
    "",
    "---",
    "",
    "<这次协作的记录>",
    context,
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