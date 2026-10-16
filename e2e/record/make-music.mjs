// 合成演示视频的背景音乐（100% 纯代码合成，无版权问题，零噪声）
//
// 设计原则（对照“为什么要有噪声”这个问题）：
//   - 噪声不是音乐的必需。上一版用白噪声造军鼓/踩镲 → 短噪声经混响抹成连续嘶声，听感很脏。
//   - 这一版彻底不用噪声：节奏完全由“有音高的乐器”建立——
//       底鼓 = 正弦波快速掉音高（808 式，纯音、零噪声）
//       贝斯 = 锯齿/方波过低通（有音高，不是噪声）
//       和声铺底 pad = 失谐锯齿叠加
//       旋律点缀 lead = 三角波短促拨弦
//   - 没有军鼓、没有踩镲、没有任何噪声爆发。干净、不嘶、适合做讲解类背景音乐。
//   - 段落能量是“设计”出来的（intro 稀、chorus 密），不是线性爬升 → 不呆板。
//   - 母带：混响（只喂音高总线，所以不会带出嘶声）+ 软限幅 + 归一。
//
// 用法：node make-music.mjs [时长秒] [输出路径] [BPM]
//   默认：node make-music.mjs 170            → .runtime/music/bed.wav
//   示例：node make-music.mjs 24 ./a.wav 104

import fs from "node:fs";
import path from "node:path";
import { argv } from "node:process";

const DUR = Number(argv[2]) || 170;
const OUT = argv[3] || ".runtime/music/bed.wav";
const BPM = Number(argv[4]) || 104;

const SR = 44100;
const N = Math.ceil(DUR * SR);
const L = new Float32Array(N);   // 干声总线（底鼓+贝斯，不过混响）
const R = new Float32Array(N);
const WL = new Float32Array(N);  // 湿声总线（pad+lead，过混响）
const WR = new Float32Array(N);

// 种子化随机，保证可复现（不用 Math.random）
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261002);

// MIDI → 频率
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// 波形（输入为相位 p=2πft）
const W = {
  sine: (p) => Math.sin(p),
  saw: (p) => { const fr = ((p / (2 * Math.PI)) % 1 + 1) % 1; return 2 * fr - 1; },
  sq: (p) => (Math.sin(p) >= 0 ? 1 : -1),
  tri: (p) => { const fr = ((p / (2 * Math.PI)) % 1 + 1) % 1; return 2 * Math.abs(2 * fr - 1) - 1; },
};

// 通用音高声部：写进 dry 或 wet 总线，支持声像与一阶低通
function voice(t0, dur, freqFn, wave, gain, opt = {}) {
  const destL = opt.wet ? WL : L;
  const destR = opt.wet ? WR : R;
  const s0 = Math.floor(t0 * SR);
  const len = Math.floor(dur * SR);
  const lp = opt.lp == null ? 1 : opt.lp;     // 1=不过滤，越小越暗
  const a = Math.min(0.012, dur * 0.2);
  const r = Math.min(0.12, dur * 0.5);
  const pan = opt.pan || 0;
  const gl = gain * Math.cos(((pan + 1) / 2) * Math.PI / 2);
  const gr = gain * Math.sin(((pan + 1) / 2) * Math.PI / 2);
  let lpState = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let v = wave(2 * Math.PI * freqFn(t) * t);
    if (lp < 1) { lpState += (v - lpState) * lp; v = lpState; }
    let env = 1;
    if (t < a) env = t / a;
    else if (t > dur - r) env = Math.max(0, (dur - t) / r);
    const idx = s0 + i;
    if (idx >= 0 && idx < N) {
      const s = v * env;
      destL[idx] += s * gl;
      destR[idx] += s * gr;
    }
  }
}

// 808 式底鼓：纯正弦快速掉音高（零噪声）
function kick(t0, gain = 0.9) {
  const len = Math.floor(0.34 * SR);
  const s0 = Math.floor(t0 * SR);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const f = 45 + (120 - 45) * Math.exp(-t * 38);   // 音高下滑
    const env = Math.exp(-t * 6.5);
    const s = Math.sin(2 * Math.PI * f * t) * env * gain;
    const idx = s0 + i;
    if (idx >= 0 && idx < N) { L[idx] += s; R[idx] += s; }
  }
}

// 立体声反馈延迟混响（只喂 wet 总线，所以不会带出噪声嘶声）
function reverb(inL, inR, wet) {
  const taps = [0.0297, 0.0371, 0.0411, 0.0533].map((t) => Math.max(1, Math.floor(SR * t)));
  const fb = 0.55, damp = 0.4;
  const hL = taps.map((t) => new Float32Array(t));
  const hR = taps.map((t) => new Float32Array(t));
  const pL = taps.map(() => 0), pR = taps.map(() => 0);
  const lpL = taps.map(() => 0), lpR = taps.map(() => 0);
  for (let i = 0; i < N; i++) {
    let accL = 0, accR = 0;
    for (let k = 0; k < taps.length; k++) {
      const hl = hL[k][pL[k]], hr = hR[k][pR[k]];
      lpL[k] += (hl - lpL[k]) * damp; lpR[k] += (hr - lpR[k]) * damp;
      const ol = hl + inL[i] * 0.5, or = hr + inR[i] * 0.5;
      hL[k][pL[k]] = ol * fb; hR[k][pR[k]] = or * fb;
      accL += ol; accR += or;
      pL[k] = (pL[k] + 1) % taps[k]; pR[k] = (pR[k] + 1) % taps[k];
    }
    inL[i] = inL[i] * (1 - wet) + (accL / taps.length) * wet;
    inR[i] = inR[i] * (1 - wet) + (accR / taps.length) * wet;
  }
}

// ---- 编曲 ----
// 和弦进行（每 4 拍换一次，A 小调氛围）：Am - F - C - G
const CHORDS = [
  { bass: 45, pad: [57, 60, 64] }, // Am
  { bass: 41, pad: [53, 57, 60] }, // F
  { bass: 48, pad: [60, 64, 67] }, // C
  { bass: 43, pad: [55, 59, 62] }, // G
];
// 旋律用 A 小调五声（避免不和谐）：A C D E G
const LEAD = [57, 60, 62, 64, 67, 69];

const beat = 60 / BPM;
const totalBeats = Math.floor(DUR / beat);
const secAt = (b) => b * beat;

// 段落：按时间比例划分能量等级（设计出来的起伏，而非线性爬升）
// 0=最稀(intro/bridge) 1=中(verse) 2=最密(chorus)
function energyAt(beatIdx) {
  const frac = beatIdx / totalBeats;
  if (frac < 0.18) return 0;            // intro：只有 pad + 稀疏底鼓
  if (frac < 0.45) return 1;            // verse
  if (frac < 0.72) return 2;            // chorus：全编制
  if (frac < 0.85) return 0;            // bridge：pad 独奏
  return 1;                             // outro：verse 级收束
}

for (let b = 0; b < totalBeats; b++) {
  const e = energyAt(b);
  const chord = CHORDS[Math.floor(b / 4) % CHORDS.length];
  const t = secAt(b);

  // 底鼓：4-on-the-floor（纯音，无噪声），但 intro/bridge 只在第 1、3 拍
  const kickOn = e === 0 ? (b % 2 === 0) : true;
  if (kickOn) kick(t, e === 2 ? 0.95 : 0.8);

  // 贝斯：每拍一个根音（八度起伏），verse 起
  if (e >= 1) {
    const bf = mtof(chord.bass + (b % 2 ? 12 : 0));
    voice(t, beat * 0.92, () => bf, W.saw, e === 2 ? 0.34 : 0.26, { lp: 0.18, pan: -0.15 });
  }

  // 和声铺底：每小节（4 拍）铺一次，失谐叠加给宽度
  if (b % 4 === 0) {
    for (const m of chord.pad) {
      const f = mtof(m);
      const detunes = [-6, 6]; // cents
      for (const c of detunes) {
        voice(t, beat * 4 * 0.98, () => f * Math.pow(2, c / 1200), W.saw, 0.10, { lp: 0.12, wet: true, pan: c < 0 ? -0.3 : 0.3 });
      }
    }
  }

  // 旋律点缀 lead：chorus 在弱拍点缀五声音阶，带一点 humanize 偏移
  if (e === 2 && b % 2 === 1) {
    const m = LEAD[(b * 3 + (rng() * 3 | 0)) % LEAD.length];
    const f = mtof(m + 12);
    const off = (rng() - 0.5) * 0.04; // 轻微 timing 偏移，去死板
    voice(t + off, beat * 0.6, () => f, W.tri, 0.18, { lp: 0.5, wet: true, pan: (rng() - 0.5) * 0.6 });
  }
}

// 混响只作用于 wet 总线（pad+lead），干声（底鼓+贝斯）保持干净
reverb(WL, WR, 0.22);

// 合并 + 软限幅 + 归一
let peak = 0;
for (let i = 0; i < N; i++) {
  let v = L[i] + WL[i];
  let vr = R[i] + WR[i];
  // 软限幅（tanh 黏合），避免削顶爆音
  v = Math.tanh(v * 1.1);
  vr = Math.tanh(vr * 1.1);
  L[i] = v; R[i] = vr;
  if (Math.abs(v) > peak) peak = Math.abs(v);
  if (Math.abs(vr) > peak) peak = Math.abs(vr);
}
const norm = peak > 0 ? 0.92 / peak : 1;
for (let i = 0; i < N; i++) { L[i] *= norm; R[i] *= norm; }

// 写 16-bit PCM WAV
const out = Buffer.alloc(44 + N * 4);
out.write("RIFF", 0); out.writeUInt32LE(36 + N * 4, 4); out.write("WAVE", 8);
out.write("fmt ", 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20);
out.writeUInt16LE(2, 22); out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28);
out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
out.write("data", 36); out.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  const cl = Math.max(-1, Math.min(1, L[i])), cr = Math.max(-1, Math.min(1, R[i]));
  out.writeInt16LE((cl * 32767) | 0, 44 + i * 4);
  out.writeInt16LE((cr * 32767) | 0, 46 + i * 4);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);
console.log(`✓ 已生成（零噪声版）: ${OUT} | ${DUR}s @ ${BPM} BPM | peak=${(0.92).toFixed(2)}`);
