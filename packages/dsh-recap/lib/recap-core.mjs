// 会话解码 + 压缩核心。
// 单一事实源在仓库的 tools/ 下（dsh-session-export.mjs / dsh-session-recap.mjs），
// 本文件是"打进插件包的自包含副本" —— 插件装到别人机器上时不能依赖仓库路径。
// 同步方式：packages/dsh-recap/sync-lib.sh
import zlib from "node:zlib";

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function decodeFrames(buf) {
  const positions = [];
  let pos = 0;
  while ((pos = buf.indexOf(MAGIC, pos)) !== -1) { positions.push(pos); pos += 4; }
  if (positions.length === 0) return "";
  const parts = [];
  let i = 0;
  while (i < positions.length) {
    let done = false;
    for (let j = i + 1; j <= positions.length; j++) {
      const end = j < positions.length ? positions[j] : buf.length;
      try {
        parts.push(zlib.zstdDecompressSync(buf.subarray(positions[i], end)).toString("utf8"));
        i = j; done = true; break;
      } catch { /* magic 假阳性，边界往后并 */ }
    }
    if (!done) i++;
  }
  return parts.join("");
}

export function parseEvents(text) {
  const events = []; let bad = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { events.push(JSON.parse(line)); } catch { bad++; }
  }
  return { events, bad };
}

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
const cut = (s, n) => (!s ? "" : s.length <= n ? s : s.slice(0, n) + " …[+" + (s.length - n) + "字]");
const oneLine = (s, n) => cut(String(s).replace(/\s+/g, " ").trim(), n);

/** 用户消息里混着系统注入，剥掉 */
function cleanUserText(s) {
  return String(s ?? "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<[^>]{1,80}>/g, " ")
    .replace(/\s+/g, " ").trim();
}
/** 这个环境里所有工具都走 run_code，从参数里认出"真正在干什么" */
function toolIntent(args) {
  let o; try { o = JSON.parse(args); } catch { return oneLine(args, 70); }
  const code = o.code ?? o.command ?? "";
  if (!code) return oneLine(args, 70);
  const m = code.match(/tools\.(\w+)\(\s*\{?\s*([^\n]{0,90})/);
  if (m) return m[1] + " · " + oneLine(m[2].replace(/[`"]/g, ""), 60);
  const l = code.split("\n").find((x) => x.trim() && !/^(\/\/|import|const|let|var|\}|\{)/.test(x.trim()));
  return oneLine(l ?? code, 70);
}

export function groupTurns(events) {
  const turns = [];
  let cur = null;
  const stats = { title: "", first: null, last: null, inner: {}, usage: { in: 0, out: 0 },
    userMsgs: 0, aiMsgs: 0, toolCalls: 0, toolErrors: 0, deliverables: [], deliverSet: new Set() };
  for (const e of events) {
    const t = e.type;
    if (typeof e.time === "number") { if (stats.first === null) stats.first = e.time; stats.last = e.time; }
    if (DROP.has(t)) continue;
    if (t === "session/title") { stats.title = e.data?.title ?? stats.title; continue; }
    if (t === "turn/start") { cur = { turn: turns.length + 1, items: [] }; turns.push(cur); continue; }
    if (cur === null) { cur = { turn: 1, items: [] }; turns.push(cur); }
    if (t === "user/message") {
      const u = cleanUserText(extractText(e.data?.content));
      if (u && !/^Current runtime context/i.test(u)) { stats.userMsgs++; cur.items.push({ k: "user", text: u }); }
    } else if (t === "assistant/message") {
      stats.aiMsgs++;
      const us = e.data?.usage;
      if (us) { stats.usage.in += us.inputTokens ?? 0; stats.usage.out += us.outputTokens ?? 0; }
      cur.items.push({ k: "ai", text: extractText(e.data?.message?.content) });
    } else if (t === "tool/call") {
      stats.toolCalls++;
      const nm = toolIntent(e.data?.arguments ?? "").split(" · ")[0] || "其他";
      stats.inner[nm] = (stats.inner[nm] ?? 0) + 1;
      cur.items.push({ k: "tool", args: toolIntent(e.data?.arguments ?? "") });
    } else if (t === "tool/result") {
      const txt = extractText(e.data?.message?.content);
      const isErr = /\b(error|failed|denied|not found|ENOENT|EPERM)\b/i.test(txt.slice(0, 400));
      if (isErr) stats.toolErrors++;
      const last = [...cur.items].reverse().find((i) => i.k === "tool" && !i.result);
      if (last) last.result = { len: txt.length, err: isErr, head: oneLine(txt, 160) };
    } else if (t === "deliverables/presented") {
      for (const fl of e.data?.files ?? []) {
        if (stats.deliverSet.has(fl.path)) continue;
        stats.deliverSet.add(fl.path); stats.deliverables.push(fl.path);
        cur.items.push({ k: "deliver", path: fl.path });
      }
    }
  }
  return { turns, stats };
}

export function render(turns, stats, budget = 60000) {
  const head = [
    "# 会话骨架", "",
    "- 标题：" + (stats.title || "(无)"),
    "- 轮次：" + turns.length + " ｜ 用户消息 " + stats.userMsgs + " ｜ AI 消息 " + stats.aiMsgs,
    "- 内部动作：" + Object.entries(stats.inner).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + "×" + v).join(" / "),
    "- Token：输入 " + stats.usage.in.toLocaleString() + " ｜ 输出 " + stats.usage.out.toLocaleString(),
    "- 工具报错：" + stats.toolErrors + " 次",
    "- 交付物 " + stats.deliverables.length + " 个：" + stats.deliverables.map((p) => p.split("/").pop()).join("、"),
    "", "## 时间线", "",
  ].join("\n");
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
          lines.push("  - " + oneLine(it.args, 110) + " " + (r ? (r.err ? "❌" : "✅") + (keepResult ? " " + r.head : " (" + r.len + "字)") : ""));
        } else if (it.k === "deliver") lines.push("  - 交付 " + it.path);
      }
      return lines.join("\n");
    }).join("\n\n");
    const out = head + body;
    if (out.length <= budget || li === levels.length - 1) return { text: out, level: li, chars: out.length, stats };
  }
  return { text: head, level: 99, chars: head.length, stats };
}