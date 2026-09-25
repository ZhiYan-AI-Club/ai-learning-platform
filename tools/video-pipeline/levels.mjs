// 给一条音轨画"每 5 秒 RMS"条形图：判断开头是不是很轻、有没有忽然变响的段落
// 用法：node e2e/record/levels.mjs .runtime/music/source.wav [窗口秒数]
import fs from "node:fs";
const file = process.argv[2] || ".runtime/music/source.wav";
const WIN = Number(process.argv[3]) || 5;
const b = fs.readFileSync(file);
const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22), bits = b.readUInt16LE(34);
const bytes = bits / 8, n = (b.length - 44) / (ch * bytes);
const win = Math.floor(sr * WIN);
console.log(file, sr + "Hz", ch + "ch", (n / sr).toFixed(1) + "s", "窗口 " + WIN + "s");
const rows = [];
for (let s = 0; s < n; s += win) {
  let sum = 0, c = 0;
  for (let i = s; i < Math.min(s + win, n); i++) {
    for (let k = 0; k < ch; k++) {
      const v = b.readInt16LE(44 + (i * ch + k) * 2) / 32768;
      sum += v * v; c++;
    }
  }
  rows.push({ t: s / sr, db: 20 * Math.log10(Math.sqrt(sum / c) + 1e-9) });
}
const max = Math.max(...rows.map((r) => r.db));
for (const r of rows) {
  const bars = Math.max(0, Math.round((r.db - (max - 42)) / 1.5));
  console.log(String(Math.round(r.t)).padStart(4) + "s " + r.db.toFixed(1).padStart(6) + " dB " + "#".repeat(bars));
}
