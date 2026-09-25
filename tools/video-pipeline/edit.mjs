// 剪辑引擎（两段式）：
//   第一段 每段单独渲染成规整 mp4（裁剪/推拉/提速/拖影/章节标签都在这里做）
//   第二段 拿规整 mp4 做 xfade 转场拼接 + 全局统一调色/进度条/水印/淡入淡出
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const FF = process.env.FF || process.env.HOME + "/.local/bin/ffmpeg";
const specPath = process.argv[2] || ".runtime/video/edit-spec.json";
const stage = (process.argv.find((a) => a.startsWith("--stage=")) || "--stage=all").split("=")[1];
const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
const W = spec.width ?? 1600, H = spec.height ?? 1000, FPS = spec.fps ?? 25;
// 字体：macOS 自带中文字体；别的系统用 DRAW_FONT 指一个 .ttf/.ttc
const FONT = process.env.DRAW_FONT || spec.font || "/System/Library/Fonts/Hiragino Sans GB.ttc";
const XF = spec.transition === undefined ? 0.4 : spec.transition;
// 分段中间产物放成片旁边（spec 里可以用 segDir 覆盖）
const SEG = path.resolve(spec.segDir || path.join(path.dirname(path.resolve(spec.out || ".runtime/video/out.mp4")), "seg"));
fs.mkdirSync(SEG, { recursive: true });

const dur = (s) => (s.to - s.from) / (s.speed || 1);
const nominalTotal = spec.segments.reduce((a, s) => a + dur(s), 0) - XF * (spec.segments.length - 1);

// 渲染出来的每段实际时长和标称值有零点几秒的偏差，累加后会让最后一段转场的偏移超出前文总长
// （xfade 遇到越界偏移会直接吞掉后一段），所以偏移必须按实际时长算。
function probe(p) {
  let out = "";
  try { execFileSync(FF, ["-i", p], { stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { out = String((e && e.stderr) || "") + String((e && e.stdout) || ""); }
  const m = out.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : 0;
}
const segPath = (i) => path.join(SEG, "seg" + String(i).padStart(2, "0") + ".mp4");

// 量一遍素材的真实响度（LUFS）。配乐是别人的成品母带时，凭耳朵猜音量不靠谱，
// 用 loudnorm 的测量模式拿到 input_i 等四个值，再线性压到目标响度。
function measureLoudness(src, from, len, target) {
  const p = spawnSync(FF, ["-hide_banner", "-ss", String(from), "-t", len.toFixed(3), "-i", src,
    "-af", "loudnorm=I=" + target + ":TP=-1.5:LRA=13:print_format=json", "-f", "null", "-"], { encoding: "utf8" });
  const out = String(p.stderr || "") + String(p.stdout || "");
  const m = out.match(/\{[^{}]*"input_i"[\s\S]*?\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}
let total = nominalTotal;   // 实际时长要等第一段渲染完再探，见第二段开头

function dt(text, o) {
  const x = o.x === undefined ? 48 : o.x, y = o.y === undefined ? 40 : o.y;
  const size = o.size || 34, en = o.enable ? ":enable='" + o.enable + "'" : "";
  return "drawtext=fontfile='" + FONT + "':text='" + text + "':x=" + x + ":y=" + y +
    ":fontsize=" + size + ":fontcolor=" + (o.color || "white@0.94") +
    ":box=1:boxcolor=" + (o.box || "0x0a1020@0.6") + ":boxborderw=16" + en;
}

// 飘字：关键信息从左侧滑入、停留、滑出
function calloutFilter(c) {
  const y = c.y === undefined ? H - 210 : c.y;
  const size = c.size || 40;
  const at = c.at === undefined ? 1.0 : c.at;
  const until = c.until === undefined ? 6.5 : c.until;
  const xin = "60-46*(1-clip((t-" + at + ")/0.35,0,1))";
  const xout = "60-46*clip((t-" + (until - 0.35) + ")/0.35,0,1)";
  return dt(c.text, { x: "'" + xin + "-(" + xin + "-(" + xout + "))'", y: y, size: size,
    color: "white@0.97", box: "0x0b1220@0.8", enable: "between(t," + at + "," + until + ")" });
}

function segFilter(s, src) {
  const f = ["trim=start=" + s.from + ":end=" + s.to, "setpts=PTS-STARTPTS"];
  if (s.speed && s.speed !== 1) f.push("setpts=PTS/" + s.speed);
  if (s.pan) {
    const p = s.pan, d = Math.max(dur(s) - 0.6, 0.1);
    f.push("crop=w=" + p.w + ":h=" + p.h +
      ":x='" + (p.x0 || 0) + "+(" + ((p.x1 || 0) - (p.x0 || 0)) + ")*clip((t-0.25)/" + d + ",0,1)'" +
      ":y='" + (p.y0 === undefined ? (H - p.h) / 2 : p.y0) + "'");
    f.push("scale=" + W + ":" + H);
  } else if (s.zoom) {
    const amt = s.zoom.amount || 0.09, d = Math.max(dur(s), 0.1);
    f.push("scale=w='iw*(1+" + amt + "*clip(t/" + d + ",0,1))':h='ih*(1+" + amt + "*clip(t/" + d + ",0,1))':eval=frame");
    f.push("crop=" + W + ":" + H + ":x='(iw-" + W + ")/2':y='(ih-" + H + ")/2'");
  } else if (s.crop) {
    const c = s.crop;
    f.push("crop=" + c.w + ":" + c.h + ":x=" + c.x + ":y=" + c.y, "scale=" + W + ":" + H);
  }
  if (s.smooth) f.push("minterpolate=fps=" + FPS + ":mi_mode=mci:mc_mode=aobmc");   // 慢放补帧，不卡顿
  if (s.trail) f.push("tmix=frames=3:weights='1 1 1'");
  if (s.settle) {                                                                  // 切镜头时「推入落定」
    f.push("scale=w='iw*(1+" + s.settle + "*(1-clip(t/0.34,0,1)))':h='ih*(1+" + s.settle + "*(1-clip(t/0.34,0,1)))':eval=frame");
    f.push("crop=" + W + ":" + H + ":x='(iw-" + W + ")/2':y='(ih-" + H + ")/2'");
  }
  f.push("format=yuv420p", "fps=" + FPS, "setpts=PTS-STARTPTS");
  if (s.label) f.push(dt(s.label, { enable: "lt(t,2.8)", size: 36 }));
  if (s.badge) f.push(dt(s.badge, { x: W - 330, y: 40, size: 30, color: "0xffd479", box: "0x2a1c05@0.75" }));
  if (s.callouts) s.callouts.forEach((c) => f.push(calloutFilter(c)));
  return "[" + src + ":v]" + f.join(",");
}

if (stage === "all" || stage === "a") {
  console.log("第一段：渲染 " + spec.segments.length + " 个分镜");
  spec.segments.forEach((s, i) => {
    const out = path.join(SEG, "seg" + String(i).padStart(2, "0") + ".mp4");
    const srcPath = (spec.sources || [spec.src])[s.src || 0];
    try {
      execFileSync(FF, ["-y", "-i", srcPath, "-filter_complex", segFilter(s, 0) + "[v]",
        "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-r", String(FPS), out], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      console.log("  第 " + (i + 1) + " 段失败（" + (s.label || "") + "）：");
      console.log(String((e && e.stderr) || "").split("\n").filter((l) => /rror|nvalid|No such|Unable/i.test(l)).slice(0, 6).join("\n"));
      process.exit(1);
    }
    console.log("  " + (i + 1) + "/" + spec.segments.length + "  " + (s.label || "") + "  " + dur(s).toFixed(1) + "s");
  });
}

if (stage === "all" || stage === "b") {
  const n = spec.segments.length;
  const realDurs = spec.segments.map((_, i) => probe(segPath(i)));
  total = realDurs.reduce((a, b) => a + b, 0) - XF * (n - 1);
  const ins = [];
  for (let i = 0; i < n; i++) ins.push("-i", path.join(SEG, "seg" + String(i).padStart(2, "0") + ".mp4"));
  const parts = [];
  const D = realDurs || spec.segments.map(dur);
  let cur = "0:v", off = D[0] - XF;
  for (let i = 1; i < n; i++) {
    const tr = spec.segments[i].trans || "fade", tag = "x" + i;
    parts.push("[" + cur + "][" + i + ":v]xfade=transition=" + tr + ":duration=" + XF + ":offset=" + off.toFixed(3) + "[" + tag + "]");
    cur = tag;
    if (i < n - 1) off += D[i] - XF;
  }
  const post = [
    "unsharp=5:5:0.45:5:5:0",
    "eq=contrast=1.03:saturation=1.05",
    "vignette=PI/7",
    "noise=alls=4:allf=t",
    "drawbox=x=0:y=ih-6:w='iw*t/" + total.toFixed(3) + "':h=6:color=0x5b8cff@0.9:t=fill",
    dt(spec.watermark || "零基础 AI 学习平台", { x: 40, y: H - 66, size: 24, color: "white@0.55", box: "0x000000@0.0" }),
    "fade=t=in:st=0:d=0.7",
    "fade=t=out:st=" + (total - 0.9).toFixed(3) + ":d=0.9",
    "format=yuv420p",
  ];
  // 背景音乐：自制纯合成音床（见 make-music.mjs），作为最后一个输入混进来
  const audio = [];
  let aout = null;
  if (spec.music && spec.music.src) {
    if (fs.existsSync(spec.music.src)) {
      const mi = n;                       // 音乐输入排在所有分镜之后
      ins.push("-i", spec.music.src);
      const mu = spec.music;
      const from = mu.from || 0;
      const fi = mu.fadeIn === undefined ? 1.2 : mu.fadeIn;
      const fo = mu.fadeOut === undefined ? 6.0 : mu.fadeOut;
      const af = ["atrim=" + from + ":" + (from + total).toFixed(3), "asetpts=PTS-STARTPTS", "highpass=f=45"];
      if (typeof mu.loudnorm === "number") {                       // 目标响度（LUFS），线性压，不动动态
        const mm = measureLoudness(mu.src, from, total, mu.loudnorm);
        if (mm) {
          af.push("loudnorm=I=" + mu.loudnorm + ":TP=-1.5:LRA=13:linear=true" +
            ":measured_I=" + mm.input_i + ":measured_LRA=" + mm.input_lra +
            ":measured_TP=" + mm.input_tp + ":measured_thresh=" + mm.input_thresh +
            ":offset=" + mm.target_offset + ":print_format=summary");
          console.log("配乐实测 " + mm.input_i + " LUFS / 真峰 " + mm.input_tp + " dBTP → 线性压到 " + mu.loudnorm + " LUFS");
        } else {
          console.log("响度测量失败，退回固定音量");
          af.push("volume=" + (mu.volume === undefined ? 0.8 : mu.volume));
        }
      } else {
        af.push("volume=" + (mu.volume === undefined ? 0.8 : mu.volume));
      }
      if (mu.compressor === true) af.push("acompressor=threshold=-20dB:ratio=2:attack=25:release=300");
      af.push("afade=t=in:st=0:d=" + fi);
      af.push("afade=t=out:st=" + Math.max(total - fo, 0).toFixed(3) + ":d=" + fo);
      af.push("aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo");
      audio.push("[" + mi + ":a]" + af.join(",") + "[aout]");
      aout = "aout";
      console.log("背景音乐：" + mu.src + "  从 " + from + "s 起  尾部淡出 " + fo + "s");
    } else {
      console.log("找不到音乐文件，将输出无声成片：" + spec.music.src);
    }
  }
  if (spec.credit && spec.credit.text) {      // 用了别人的曲子就得署名，放右下角
    // 底部的字幕条是录屏本身带的，署名要抬到它上面一行，否则两块字叠在一起
    post.splice(post.length - 2, 0, dt(spec.credit.text, { x: W - 470, y: H - 150, size: 22,
      color: "white@0.5", box: "0x000000@0.0", enable: "gt(t," + (spec.credit.sec || total - 18).toFixed(2) + ")" }));
  }
  const graph = [parts.join(";"), "[" + cur + "]" + post.join(",") + "[out]", audio.join(";")].filter(Boolean).join(";");
  const maps = aout ? ["-map", "[out]", "-map", "[" + aout + "]", "-c:a", "aac", "-b:a", "192k"] : ["-map", "[out]", "-an"];
  console.log("第二段：拼接成片 " + total.toFixed(1) + "s");
  execFileSync(FF, ["-y", ...ins, "-filter_complex", graph, ...maps,
    "-c:v", "libx264", "-preset", "medium", "-crf", "21", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", spec.out], { stdio: ["ignore", "ignore", "inherit"] });
  let info = "";
  try { execFileSync(FF, ["-i", spec.out], { stdio: ["ignore", "pipe", "pipe"] }); }
  catch (err) { info = String((err && err.stderr) || ""); }
  const vline = (info.match(/Stream #0:0.*/) || [""])[0];
  const aline = (info.match(/Stream #0:1.*/) || [""])[0];
  console.log("成片时长 " + probe(spec.out).toFixed(2) + "s");
  console.log("视频流 " + vline.replace(/^Stream #0:0[^:]*: /, "").trim());
  console.log("音频流 " + (aline ? aline.replace(/^Stream #0:1[^:]*: /, "").trim() : "无（静音）"));
  console.log("产物 " + spec.out + "  " + (fs.statSync(spec.out).size / 1048576).toFixed(1) + "MB");
}
