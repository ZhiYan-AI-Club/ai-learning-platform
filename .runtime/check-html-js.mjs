// 部署前自检：把 HTML 里的内联 <script> 抽出来做语法检查
// （工程经验第十条：曾经把语句插进 catch/finally 之间，整页脚本挂掉，部署前必须自检）
// 跑法：node .runtime/check-html-js.mjs web/index.html [更多文件…]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const files = process.argv.slice(2);
if (!files.length) { console.error("用法: node .runtime/check-html-js.mjs <file.html> …"); process.exit(2); }

let bad = 0;
for (const f of files) {
  const html = fs.readFileSync(f, "utf8");
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!blocks.length) { console.log(`· ${f}：没有内联脚本，跳过`); continue; }
  blocks.forEach((code, i) => {
    const tmp = path.join(os.tmpdir(), `htmljs-${process.pid}-${i}.mjs`);
    fs.writeFileSync(tmp, code);
    try {
      execFileSync(process.execPath, ["--check", tmp], { stdio: "pipe" });
      console.log(`✅ ${f} 第 ${i + 1} 段内联脚本（${code.split("\n").length} 行）语法 OK`);
    } catch (e) {
      bad++;
      console.log(`❌ ${f} 第 ${i + 1} 段内联脚本语法错误：\n${String(e.stderr || e.message).trim()}`);
    } finally { fs.unlinkSync(tmp); }
  });
}
process.exit(bad ? 1 : 0);
