/**
 * 探测工具：打开任意网页，把「能点的东西」列出来 —— 写适配器之前先跑它。
 *
 * 为什么需要它：第三方站点会改版。写死的老选择器（例如百度曾经是 #kw / #su）
 * 某天就消失了，脚本会卡在 "element is not visible" 上重试几十秒（真踩过）。
 * 先探测 3 秒，比对着文档猜快得多。
 *
 * 用法：
 *   node tools/video-pipeline/probe.mjs https://www.baidu.com
 *   node tools/video-pipeline/probe.mjs https://example.com --shot .runtime/probe.png
 *   （想带登录态就先跑一次录制，或在这里自己加 cookies / 登录步骤）
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.argv[2];
if (!url) { console.error("用法: node probe.mjs <url> [--shot 输出.png] [--wait 3000]"); process.exit(2); }
const shotAt = (() => { const i = process.argv.indexOf("--shot"); return i > 0 ? process.argv[i + 1] : null; })();
const waitMs = Number((() => { const i = process.argv.indexOf("--wait"); return i > 0 ? process.argv[i + 1] : 2500; })());

const os = process.platform, home = process.env.HOME || "";
function findBrowser() {
  const cands = [process.env.CHROME_BIN].filter(Boolean);
  const cache = path.join(home, "Library/Caches/ms-playwright");
  if (fs.existsSync(cache)) for (const d of fs.readdirSync(cache)) {
    cands.push(path.join(cache, d, os === "darwin" ? "chrome-mac/headless_shell" : "chrome-linux/headless_shell"));
    cands.push(path.join(cache, d, os === "darwin" ? "chrome-mac/Chromium.app/Contents/MacOS/Chromium" : "chrome-linux/chrome"));
  }
  if (os === "darwin") cands.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  return cands.find((p) => { try { return p && fs.existsSync(p); } catch { return false; } }) || null;
}

const exe = findBrowser();
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: "chrome" });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" })).newPage();
console.log("打开 " + url);
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch((e) => console.log("  ⚠️ " + e.message.slice(0, 90)));
await new Promise((r) => setTimeout(r, waitMs));

const info = await page.evaluate(() => {
  const rows = [];
  for (const el of document.querySelectorAll("input,textarea,button,a[role=button],[role=button],select")) {
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6 || r.bottom < 0 || r.top > innerHeight * 3) continue;
    const label = (el.id ? "#" + el.id : "") + (el.name ? "[name=" + el.name + "]" : "");
    rows.push({
      选择器: el.id ? "#" + el.id : (el.name ? el.tagName.toLowerCase() + "[name=" + el.name + "]" : el.tagName.toLowerCase()),
      tag: el.tagName, 文本: (el.innerText || el.value || el.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 20),
      尺寸: Math.round(r.width) + "x" + Math.round(r.height), y: Math.round(r.top), note: label,
    });
  }
  return { title: document.title, url: location.href, rows: rows.slice(0, 25) };
});

console.log("标题: " + info.title);
console.log("落地: " + info.url);
console.log("\n能点/能填的元素（前 25 个，按出现顺序）：");
console.log("  " + "选择器".padEnd(26) + "标签".padEnd(10) + "尺寸".padEnd(11) + "文字/占位");
for (const r of info.rows) {
  console.log("  " + String(r.选择器).padEnd(26) + String(r.tag).padEnd(10) + String(r.尺寸).padEnd(11) + r.文本);
}
if (shotAt) { fs.mkdirSync(path.dirname(path.resolve(shotAt)), { recursive: true }); await page.screenshot({ path: shotAt }); console.log("\n截图: " + shotAt); }
console.log("\n写适配器就用上面「选择器」那一列：能找到 #id 就别用文字挑，文字最容易变。");
await browser.close();
