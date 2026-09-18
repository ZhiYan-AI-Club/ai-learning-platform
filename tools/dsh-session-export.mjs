// 把 dsh 的会话文件解成【可分析的事件流】。
//
// 背景：dsh 把"与 AI 协作的过程"按会话记在 ~/.dsh/sessions/<项目>/<会话id>/session*.jsonl.zstd。
//       但它是【边写边追加】的 —— 每个事件压成一个独立的 zstd frame 拼在一起，
//       当前这个项目就有 426 个 frame。直接用 zstdDecompressSync 只能解出第一个（只有 session 头），
//       会得到"事件总数 1"的假象。
//
// 做法：扫描 zstd magic(28 B5 2F FD) 得到候选边界 → 逐段解压 → 失败就并到下一个候选边界。
//
// 用法: node tools/dsh-session-export.mjs <session.jsonl.zstd> [--out data/raw]
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 把多 frame 拼接的 zstd 文件解成完整文本 */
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
      } catch { /* 切在 frame 中间（magic 假阳性）→ 把边界往后并一个 */ }
    }
    if (!done) i++;   // 这段彻底解不开，跳过，保证不卡死
  }
  return parts.join("");
}

export function parseEvents(text) {
  const events = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { events.push(JSON.parse(line)); } catch { bad++; }
  }
  return { events, bad };
}

/** 只统计，不打印内容（对话里有个人信息） */
export function summarize(events, file) {
  const kinds = {};
  let firstTs = null, lastTs = null;
  for (const e of events) {
    const k = e.type ?? "unknown";
    kinds[k] = (kinds[k] ?? 0) + 1;
    const t = e.time ?? e.createdAt ?? e.timestamp ?? e.ts;   // 事件统一用 time 字段
    if (typeof t === "number") { if (firstTs === null) firstTs = t; lastTs = t; }
  }
  const minutes = firstTs !== null && lastTs !== null ? Math.round((lastTs - firstTs) / 60000) : null;
  return {
    file: path.basename(path.dirname(file)) + "/" + path.basename(file),
    事件数: events.length,
    轮次: kinds["turn/start"] ?? 0,
    用户消息: kinds["user/message"] ?? 0,
    AI消息: kinds["assistant/message"] ?? 0,
    工具调用: kinds["tool/call"] ?? 0,
    交付物: kinds["deliverables/presented"] ?? 0,
    起: firstTs ? new Date(firstTs).toISOString() : null,
    止: lastTs ? new Date(lastTs).toISOString() : null,
    时长分钟: minutes,
    全部类型: kinds,
  };
}

// ── CLI ──────────────────────────────────────────────────────
if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? "")) {
  const file = process.argv[2];
  if (!file) { console.error("用法: node tools/dsh-session-export.mjs <session.jsonl.zstd> [--out 目录]"); process.exit(1); }
  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx > 0 ? process.argv[outIdx + 1] : null;

  const buf = fs.readFileSync(file);
  const text = decodeFrames(buf);
  const { events, bad } = parseEvents(text);
  console.log("压缩字节:", buf.length);
  console.log("解压字节:", Buffer.byteLength(text));
  console.log("事件数:", events.length, " 解析失败行:", bad);
  console.log(JSON.stringify(summarize(events, file), null, 1));

  if (outDir) {
    const project = path.basename(path.dirname(path.dirname(file)));
    const session = path.basename(path.dirname(file));
    const target = path.join(outDir, project, session + ".jsonl");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    console.log("已写出:", target);
  }
}