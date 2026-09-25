/**
 * 通用录制器：只管「浏览器 + 录像 + 叠加层(假光标/字幕/标题卡) + 时间标记」。
 * 具体点什么 → 由适配器决定（config.adapter 指向的 .mjs）。
 *
 * 用法：node tools/video-pipeline/record.mjs --config ./demo.config.mjs
 *
 * 产物：
 *   <outDir>/<name>.webm    原始录像（Playwright 的 VP8 webm）
 *   <outDir>/marks.json     { t0, elapsed, marks:{ 标记名 → 秒 } }
 *   <outDir>/frames/*.png   每个 shot() 的静帧（抽帧核对用）
 *
 * 设计上只做三件事，别往里加项目逻辑：
 *   1. 录像上下文 + 注入 overlay.js
 *   2. 把 wf（光标/字幕/卡片/点击/标记）交给适配器
 *   3. 无论成功失败都把录像和 marks 落盘（失败也要留视频：先看视频再读日志更快）
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

// ── 参数 ──
const argv = process.argv.slice(2);
const cfgArg = (() => {
  const i = argv.findIndex((a) => a === "--config" || a.startsWith("--config="));
  if (i < 0) return null;
  return argv[i].includes("=") ? argv[i].split("=").slice(1).join("=") : argv[i + 1];
})();
if (!cfgArg) {
  console.error("用法: node record.mjs --config <config.mjs>");
  console.error("（config 例子见 config.example.mjs）");
  process.exit(2);
}
const cfgPath = path.resolve(cfgArg);
const cfg = (await import(pathToFileURL(cfgPath).href)).default;
if (!cfg || !cfg.adapter) { console.error("config 里必须写 adapter（适配器文件路径）"); process.exit(2); }

// 注意：必须用 fileURLToPath —— new URL(...).pathname 在中文目录下会变成 %E5%AD%A6… 取不到文件
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(cfg.outDir || ".runtime/video");
const NAME = cfg.name || "demo";
const SHOT = path.join(OUT, "frames");
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(SHOT, { recursive: true, force: true });
fs.mkdirSync(SHOT, { recursive: true });

const T0 = Date.now();
const marks = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log("[" + ((Date.now() - T0) / 1000).toFixed(1) + "s] " + m);

// ── 浏览器（录像 + 叠加层）──
// 为什么要有这段"找浏览器"：Playwright 自带的 chromium 常常没下载（`npx playwright install` 不是人人都会跑），
// 而本机缓存里通常已经有一个 headless_shell（本仓的录制脚本一直用它）。找不到再退回系统 Chrome。
function findBrowser() {
  const os = process.platform;
  const home = process.env.HOME || "";
  const cands = [process.env.CHROME_BIN, cfg.chromePath].filter(Boolean);
  try {
    const cache = path.join(home, "Library/Caches/ms-playwright");
    if (fs.existsSync(cache)) {
      for (const d of fs.readdirSync(cache)) {
        if (os === "darwin") {
          cands.push(path.join(cache, d, "chrome-mac/headless_shell"));
          cands.push(path.join(cache, d, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"));
        } else {
          cands.push(path.join(cache, d, "chrome-linux/headless_shell"));
          cands.push(path.join(cache, d, "chrome-linux/chrome"));
        }
      }
    }
  } catch {}
  if (os === "darwin") cands.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  else cands.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  return cands.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}
const exe = findBrowser();
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: "chrome" });
log("浏览器: " + (exe || "channel=chrome"));
const ctx = await browser.newContext({
  viewport: cfg.viewport || { width: 1600, height: 1000 },
  recordVideo: { dir: OUT, size: cfg.viewport || { width: 1600, height: 1000 } },
  locale: cfg.locale || "zh-CN",
});
await ctx.addInitScript({ path: path.join(HERE, "overlay.js") });   // 假光标 + 字幕 + 标题卡
const page = await ctx.newPage();
page.setDefaultTimeout(cfg.timeout || 45000);
const video = page.video();
if (cfg.credentials) await ctx.addCookies(cfg.credentials).catch(() => {});

// ── 交给适配器的工具箱 ──
const wf = {
  page, ctx, browser,
  base: cfg.base || "",
  log, sleep,
  /** 录像相对时间（秒）—— 剪辑要用 */
  now: () => (Date.now() - T0) / 1000,
  /** 打一个时间标记：适配器在"开始等 AI/结束等 AI"处各打一个，to-mp4.sh 用它提速 */
  mark: (name) => { marks[name] = Number(wf.now().toFixed(2)); log("标记 " + name + " @ " + marks[name] + "s"); },
  cap: (t) => page.evaluate((x) => window.__cap(x), t).catch(() => {}),
  card: (a, b) => page.evaluate(([x, y]) => window.__card(x, y), [a, b]).catch(() => {}),
  cardOff: () => page.evaluate(() => window.__cardOff()).catch(() => {}),
  /** 把假光标缓动移到元素上（观感的关键：没有它操作像"自己发生"） */
  moveTo: async (loc) => {
    const box = await loc.boundingBox();
    if (!box) return null;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.evaluate(([a, b]) => window.__cur(a, b), [x, y]).catch(() => {});
    await sleep(500);
    await page.evaluate(([a, b]) => window.__ripple(a, b), [x, y]).catch(() => {});
    return { x, y };
  },
  click: async (loc) => { await wf.moveTo(loc); await loc.click(); },
  shot: async (n) => { try { await page.screenshot({ path: path.join(SHOT, n + ".png") }); } catch {} },
  /** 停顿（看片节奏） */
  hold: (ms) => sleep(ms),
  /** 拿当前 cookie，适配器要轮询自己项目的接口时用 */
  cookies: async () => (await ctx.cookies()).map((c) => c.name + "=" + c.value).join("; "),
};

// ── 跑适配器；失败也留视频 ──
let failed = null;
try {
  const adapter = await import(pathToFileURL(path.resolve(cfg.adapter)).href);
  if (typeof adapter.run !== "function") throw new Error("适配器要 export async function run(wf)");
  await adapter.run(wf, cfg);
  log("跑完了");
} catch (e) {
  failed = e;
  log("出错: " + (e && e.message));
  await wf.shot("error");
} finally {
  marks.elapsed = Number(((Date.now() - T0) / 1000).toFixed(2));
  fs.writeFileSync(path.join(OUT, "marks.json"), JSON.stringify({ t0: T0, elapsed: marks.elapsed, marks }, null, 1));
  // 顺序很关键：**先 close 上下文，录像才落盘**；反过来拿到的 path 是个 0 字节空文件（踩过）
  await ctx.close().catch(() => {});
  const vp = await video.path().catch(() => null);
  if (vp && fs.existsSync(vp) && fs.statSync(vp).size > 0) {
    fs.copyFileSync(vp, path.join(OUT, NAME + ".webm"));
    log("录像: " + path.join(OUT, NAME + ".webm") + "（" + (fs.statSync(vp).size / 1048576).toFixed(1) + " MB）");
  } else log("没拿到录像文件（看 Playwright 日志）");
  await browser.close().catch(() => {});
  log("总耗时 " + marks.elapsed + "s；标记: " + JSON.stringify(marks));
}
process.exit(failed ? 1 : 0);
