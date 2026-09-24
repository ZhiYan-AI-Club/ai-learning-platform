// 合成演示视频的背景音乐（100% 自制，无版权问题）
// 结构：中层 pad（Am → F → C → G，每和弦 35s）+ 上层稀疏琶音（0.75s 一格）
// 目标：手机外放也听得到 → 主要能量放在 200~1500Hz，不做极低频轰鸣
import fs from "node:fs";
import path from "node:path";

const DUR = Number(process.argv[2]) || 170;          // 时长跟着成片走，命令行可覆盖
const SR = 44100, N = SR * DUR;
const L = new Float32Array(N), R = new Float32Array(N);
const F = (n) => 440 * Math.pow(2, (n - 69) / 12);

// 和弦整体抬高一个八度（根音落在 A3/F3/C4/G3 附近）
const CHORDS = [
  [57, 60, 64, 67, 69],   // A3 C4 E4 G4 A4 → Am7
  [53, 57, 60, 65, 69],   // F3 A3 C4 F4 A4 → F
  [48, 55, 60, 64, 67],   // C3 G3 C4 E4 G4 → C
  [55, 59, 62, 67, 71],   // G3 B3 D4 G4 B4 → G
];
const SEG = 35, XF = 4;

function addPad(startT, len, freq, amp, pan) {
  const i0 = Math.max(0, Math.floor(startT * SR));
  const i1 = Math.min(N, Math.floor((startT + len) * SR));
  const gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
  for (let i = i0; i < i1; i++) {
    const t = i / SR - startT;
    let e = 0;
    if (t < 3.5) e = t / 3.5;
    else if (t < len - 6) e = 1;
    else e = Math.max(0, 1 - (t - (len - 6)) / 6);
    if (e <= 0) continue;
    const w = Math.sin(2 * Math.PI * freq * t)
      + 0.30 * Math.sin(4 * Math.PI * freq * t)
      + 0.12 * Math.sin(6 * Math.PI * freq * t)
      + 0.30 * Math.sin(2 * Math.PI * freq * 1.002 * t);
    const v = w * e * amp;
    L[i] += v * gl; R[i] += v * gr;
  }
}

// 上层琶音：0.75s 一格，音高在 500~1000Hz，指数衰减 → 手机上也清楚
function addPluck(startT, freq, amp, pan) {
  const i0 = Math.floor(startT * SR), len = Math.floor(1.4 * SR);
  const gl = Math.cos((pan + 1) * Math.PI / 4) * 1.2, gr = Math.sin((pan + 1) * Math.PI / 4) * 1.2;
  for (let i = 0; i < len; i++) {
    const idx = i0 + i; if (idx >= N) break;
    const t = i / SR;
    const e = Math.exp(-t * 3.2) * Math.min(1, t / 0.015);
    const w = Math.sin(2 * Math.PI * freq * t) + 0.35 * Math.sin(4 * Math.PI * freq * t) + 0.15 * Math.sin(6 * Math.PI * freq * t);
    const v = w * e * amp;
    L[idx] += v * gl; R[idx] += v * gr;
  }
}

for (let ci = 0; ci * SEG < DUR + XF; ci++) {
  const t0 = ci * SEG;
  const chord = CHORDS[ci % CHORDS.length];   // 和弦进行循环，够长就再走一遍
  // pad：根音 + 五度 + 三度，音量递减
  chord.forEach((n, k) => addPad(t0, SEG + XF, F(n), [0.16, 0.12, 0.10, 0.07, 0.05][k] || 0.05, (k % 5) / 2.5 - 1));
  // 琶音：上行两遍，选高八度的和弦音
  const arp = [chord[0] + 12, chord[2] + 12, chord[3] + 12, chord[2] + 12, chord[4] + 12, chord[2] + 12, chord[1] + 12, chord[4] + 12];
  for (let step = 0; step < Math.floor(SEG / 0.75); step++) {
    const t = t0 + step * 0.75;
    if (t > DUR - 1) break;
    addPluck(t, F(arp[step % arp.length]), step % 4 === 0 ? 0.055 : 0.038, ((step % 8) / 4) - 1);
  }
}

// 轻微低通（削掉刺耳的高次谐波，保留中频）+ 呼吸起伏 + 首尾淡入淡出
let lpL = 0, lpR = 0;
const al = 1 - Math.exp(-2 * Math.PI * 3600 / SR);
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const breathe = 1 + 0.10 * Math.sin(2 * Math.PI * 0.05 * t);
  lpL += al * (L[i] - lpL); lpR += al * (R[i] - lpR);
  let fade = 1;
  if (t < 2.5) fade = t / 2.5;
  else if (t > DUR - 6) fade = Math.max(0, (DUR - t) / 6);
  L[i] = lpL * breathe * fade;
  R[i] = lpR * breathe * fade;
}

let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = peak > 0 ? 0.30 / peak : 1;   // 归一化到约 −10 dBFS，混音时再压
const out = Buffer.alloc(44 + N * 4);
out.write("RIFF", 0); out.writeUInt32LE(36 + N * 4, 4); out.write("WAVE", 8);
out.write("fmt ", 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
out.write("data", 36); out.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  out.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(L[i] * g * 32767))), 44 + i * 4);
  out.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(R[i] * g * 32767))), 46 + i * 4);
}
const p = path.resolve(".runtime/music/bed.wav");
fs.mkdirSync(path.dirname(p), { recursive: true });
fs.writeFileSync(p, out);
console.log("生成 " + p + "  " + (out.length / 1048576).toFixed(1) + "MB  " + DUR + "s");