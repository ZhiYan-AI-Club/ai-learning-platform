/**
 * dsh-recap-tool —— 把「与 AI 协作的过程」注册成一个 agent 可调用的工具。
 *
 * 为什么是插件：方案 §9 轴 4「抗死设计，最重要的一条」——
 *   学习层分析器做成不依赖本平台服务器的独立插件：装在学校服务器上是平台核心，
 *   装在别人电脑上是开源工具；`dsh plugin add` 一行就能用。
 *   即使学校最终没批服务器，这份代码依然独立有价值。
 *
 * 设计：工具只负责"把过程压成骨架"，复盘由 agent 自己写 ——
 *   插件不碰任何 API key（模型就是调用它的那个 agent）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeFrames, parseEvents, groupTurns, render } from "../lib/recap-core.mjs";

export const name = "dsh-recap-tool";
export const inject = ["tools"];

const DEFAULT_CONFIG = {
  /** dsh 会话根目录；默认 ~/.dsh/sessions */
  sessionsRoot: path.join(os.homedir(), ".dsh", "sessions"),
  /** 压缩骨架的字符预算 */
  budget: 60000,
};

/** 会话 id 里的中文被编码成 ~XXXX（如 ~5B66 = 学），解码后才能用自然名匹配 */
const decodeId = (s) => s.replace(/~([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** 定位会话文件：接受完整 id、id 片段，或省略（取最近一个）*/
function resolveSession(root, key) {
  const all = [];
  for (const proj of fs.readdirSync(root)) {
    const pd = path.join(root, proj);
    if (!fs.statSync(pd).isDirectory()) continue;
    for (const sess of fs.readdirSync(pd)) {
      const sd = path.join(pd, sess);
      if (!fs.statSync(sd).isDirectory()) continue;
      const f = fs.readdirSync(sd).find((x) => x.endsWith(".jsonl.zstd"));
      if (!f) continue;
      const file = path.join(sd, f);
      all.push({ id: proj + "/" + sess, file, mtime: fs.statSync(file).mtimeMs });
    }
  }
  all.sort((a, b) => b.mtime - a.mtime);
  if (!key) return { hit: all[0], count: all.length };
  const exact = all.find((s) => s.id === key);
  if (exact) return { hit: exact, count: all.length };
  const partial = all.filter((s) => s.id.includes(key) || decodeId(s.id).includes(key));
  if (partial.length) return { hit: partial[0], count: all.length, ambiguous: partial.length };
  return { hit: all[0], count: all.length, fallback: true };
}

const INSTRUCTION = [
  "",
  "---",
  "",
  "请基于上面的骨架写一份**结构化复盘**（Markdown，中文，大白话优先）：",
  "1. 一句话：这次协作解决了什么",
  "2. 过程分段：每段写「目标 / 怎么推进 / 卡在哪 / 怎么解决」",
  "3. 协作模式观察：提问质量、返工与绕路、关键决策点、哪些地方 AI 明显帮上了或没帮上",
  "4. 可复用的做法：3~5 条，写成人能照着做的动作",
  "5. 下次可以改进的地方：2~3 条，具体到「下次遇到 X 就 Y」",
  "6. 数据附录：轮次 / 工具调用 / 交付物等客观数字",
  "",
  "硬性要求：**不要编造骨架里没有的内容**（不确定就写「骨架里看不出」）；**不打分、不排名**。",
].join("\n");

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  ctx.logger?.info?.("dsh-recap-tool: loaded (recap_process tool)");

  ctx.effect(() => ctx.tools.register({
    name: "recap_process",
    description: "把「与 AI 协作的过程」压成可复盘的骨架，交给 agent 写结构化复盘。" +
      "用于：回顾一次会话是怎么推进的、卡在哪、哪些做法可复用。" +
      "不指定 session 时取最近一次会话。返回压缩后的时间线骨架 + 复盘要求（原始事件流通常几 MB，这里压到几十 KB）。",
    parameters: {
      type: "object",
      properties: {
        session: { type: "string", description: "会话 id 或其中一段（如 ai学习平台开发）；省略则取最近一次会话" },
        budget: { type: "number", description: "骨架字符预算，默认 60000" },
      },
      required: [],
    },
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute(args) {
      const { hit, count, ambiguous, fallback } = resolveSession(cfg.sessionsRoot, args?.session);
      if (!hit) return "找不到任何会话（~/.dsh/sessions 是空的？）";
      const raw = fs.readFileSync(hit.file);
      const { events } = parseEvents(decodeFrames(raw));
      const { turns, stats } = groupTurns(events);
      const r = render(turns, stats, Number(args?.budget) || cfg.budget);
      const note = [
        fallback ? "（没匹配到你指定的会话，已改用最近一次）" : "",
        ambiguous ? "（有 " + ambiguous + " 个会话匹配，用了最近的一个）" : "",
      ].filter(Boolean).join(" ");
      const head = [
        "会话：" + hit.id,
        "原始：" + (raw.length / 1024 / 1024).toFixed(2) + " MB / " + events.length + " 事件 → 骨架 " +
          (r.chars / 1024).toFixed(1) + " KB（" + (r.chars / decodeFrames(raw).length * 100).toFixed(2) + "%）" +
          (note ? " " + note : ""),
        "（这是 " + count + " 个会话中的一个）",
        "",
      ].join("\n");
      return head + r.text + INSTRUCTION;
    },
  }), "dsh-recap-tool: register recap_process");
}