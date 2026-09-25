/**
 * 成片自检：把"四个硬指标 + 抽帧"一次做完 —— 别靠"看着还行"。
 * 用法：node tools/video-pipeline/verify.mjs <成片.mp4> [抽帧目录]
 * 输出：时长 / 体积 / 视频编码与分辨率（含是否 yuv420p）/ 音轨 / 整体 LUFS；并抽 3 帧。
 * 退出码非 0 = 不合格（时长为 0、没有视频流）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const FF = process.env.FF || process.env.HOME + "/.local/bin/ffmpeg";
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error("用法: node verify.mjs <成片.mp4> [抽帧目录]"); process.exit(2); }
const OUT = process.argv[3] || path.join(path.dirname(path.resolve(file)), "check-frames");
fs.mkdirSync(OUT, { recursive: true });

let info = "";
try { execFileSync(FF, ["-i", file], { stdio: ["ignore", "pipe", "pipe"] }); }
catch (e) { info = String(e.stderr || "") + String(e.stdout || ""); }

const dur = (info.match(/Duration: (\d+):(\d+):([\d.]+)/) || [])[0];
const seconds = (() => {
  const m = info.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : 0;
})();
// 别想用一个正则吃下整行：像素格式里还带括号和逗号（yuv420p(tv, bt470bg/…, progressive)）。
// 分开抓更稳。
const vline = (info.split("\n").find((l) => /Stream #\d+:\d+.*: Video:/.test(l)) || "").trim();
const codec = (vline.match(/Video: ([^,(]+)/) || [])[1] || "";
const res = (vline.match(/(\d{2,5}x\d{2,5})/) || [])[1] || "";
const fps = (vline.match(/([\d.]+) fps/) || [])[1] || "";
const pixOk = /yuv420p/.test(vline);
const hasAudio = /Stream #\d+:\d+.*?: Audio:/.test(info);
const size = (fs.statSync(file).size / 1048576).toFixed(1);

console.log("── 成片自检 ──");
console.log("  文件      ", file);
console.log("  时长      ", dur || "（读不到 → 可能是空文件）");
console.log("  体积      ", size + " MB");
console.log("  视频      ", codec ? `${codec} / ${res} / ${fps || "?"}fps ${pixOk ? "/ yuv420p ✅" : "/ ⚠️ 不是 yuv420p，QuickTime/微信可能不认"}` : "❌ 没有视频流");
console.log("  音轨      ", hasAudio ? "有 ✅" : "没有（要声音得在剪辑 spec 里配 music）");

// 整体响度（有音轨才量）
if (hasAudio) {
  const p = spawnSync(FF, ["-hide_banner", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" });
  const out = String(p.stderr || "");
  const i = out.match(/I:\s*(-?[\d.]+)\s*LUFS/);
  const lra = out.match(/LRA:\s*(-?[\d.]+)\s*LU/);
  console.log("  整体响度  ", i ? `${i[1]} LUFS（LRA ${lra ? lra[1] : "?"} LU）` + (Math.abs(parseFloat(i[1]) + 18) < 1.5 ? " ✅ 接近 −18" : " ⚠️ 目标通常是 −18（无旁白）") : "（量不到）");
}

// 抽帧：开头 / 中间 / 结尾
const pts = [0.5, Math.max(0.6, seconds / 2), Math.max(0.7, seconds - 0.6)];
pts.forEach((t, k) => {
  const f = path.join(OUT, `frame${k + 1}-${t.toFixed(1)}s.png`);
  const r = spawnSync(FF, ["-y", "-ss", String(t), "-i", file, "-frames:v", "1", f], { encoding: "utf8" });
  console.log(`  抽帧 ${t.toFixed(1).padStart(6)}s → ${fs.existsSync(f) ? f : "❌ 抽不出来（时间点超出片长？）"}`);
});

const bad = !(seconds > 1) || !codec;
console.log(bad ? "\n❌ 不合格" : "\n✅ 硬指标都过（记得再open看两眼抽出来的帧：字幕在、标题卡在、没有 DevTools 遮罩）");
process.exit(bad ? 1 : 0);
