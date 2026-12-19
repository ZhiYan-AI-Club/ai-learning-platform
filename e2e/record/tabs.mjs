// 补录：工作台右侧三个页签（作品 / 收获 / 习惯）+ 作品页签里当场玩 HTML
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const B = "http://43.128.43.12.sslip.io";
const USER = "again", PASS = process.env.RECORD_PASS;
const OUT = path.resolve(".runtime/video");
const HEADLESS = process.env.HOME + "/Library/Caches/ms-playwright/chromium_headless_shell-1161/chrome-mac/headless_shell";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (m) => console.log("[" + ((Date.now() - T0) / 1000).toFixed(1) + "s] " + m);
const marks = { t0: 0 };

const browser = await chromium.launch({ executablePath: fs.existsSync(HEADLESS) ? HEADLESS : undefined });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, recordVideo: { dir: OUT, size: { width: 1600, height: 1000 } } });
await ctx.addInitScript({ path: path.resolve("e2e/record/demo-init.js") });
const page = await ctx.newPage();
page.setDefaultTimeout(60000);
const video = page.video();
const cap = (t) => page.evaluate((x) => window.__cap(x), t).catch(() => {});
async function moveTo(loc) {
  const b = await loc.boundingBox().catch(() => null);
  if (!b) return;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.evaluate(([a, c]) => window.__cur(a, c), [x, y]).catch(() => {});
  await sleep(480);
  await page.evaluate(([a, c]) => window.__ripple(a, c), [x, y]).catch(() => {});
  await sleep(130);
}
async function click(loc) { await moveTo(loc); await loc.click().catch(() => {}); }

try {
  log("登录");
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await sleep(1200);
  await page.fill("#u", USER); await page.fill("#p", PASS);
  await click(page.locator("#loginBtn"));
  await page.waitForSelector("#app:not(.hide)", { timeout: 40000 });
  await sleep(1500);

  log("打开工作台");
  await cap("回到工作台 —— 再看一眼 AI 替你记着的东西");
  await sleep(1800);
  await click(page.locator("#openWs"));
  const ws = page.frameLocator("#wsFrame");
  await ws.locator('[contenteditable="true"]').first().waitFor({ timeout: 150000 });
  await sleep(2500);
  for (let i = 0; i < 3; i++) {
    const btn = ws.locator('div[role="presentation"] button').first();
    if (!(await btn.count().catch(() => 0))) break;
    await click(btn); await sleep(1000);
  }

  log("学习中心浮层");
  await cap("左侧最下面：学习中心");
  await sleep(1500);
  await click(ws.locator('button:has-text("学习中心")').first());
  await sleep(2800);
  await cap("作品、收获、习惯 —— 攒下来的东西一眼看到");
  await sleep(2800);

  log("作品页签");
  await click(ws.locator('[data-tab="works"]').first());
  await sleep(3500);
  await cap("「我的作品」直接在右侧打开，不用下载、不用装东西");
  await sleep(2800);

  log("点开游戏");
  const row = ws.locator('span', { hasText: /\.html?$/ }).first();
  if (await row.count()) { await click(row); await sleep(4000); }
  else log("没找到 html 作品行");
  await cap("点开就能当场玩 —— 它真跑在浏览器里");
  await sleep(2200);
  const g = ws.frameLocator("iframe");
  await g.locator("body").click({ position: { x: 300, y: 220 } }).catch(() => {});
  for (let i = 0; i < 22; i++) {
    const k = i % 4 === 0 || i % 4 === 1 ? "ArrowRight" : "ArrowLeft";
    await page.keyboard.down(k); await sleep(220); await page.keyboard.up(k);
    await sleep(150);
  }
  await sleep(1200);

  log("收获页签");
  await click(ws.locator('[data-tab="recap"]').first());
  await sleep(3200);
  await cap("「我的收获」= 每次做完，AI 写的那份复盘");
  await sleep(3000);
  const firstItem = ws.locator('div').filter({ hasText: /有复盘|还没复盘/ }).first();
  if (await firstItem.count()) { await click(firstItem); await sleep(3600); }
  await cap("这一段不是老师写的 —— 是它自己看完全过程总结的");
  await sleep(3000);
  await cap("");
  await sleep(600);
  log("录制结束");
} catch (e) {
  log("出错: " + (e && e.message));
  marks.error = String((e && e.message) || e).slice(0, 300);
  await page.screenshot({ path: ".runtime/video/tabs-error.png" }).catch(() => {});
} finally {
  marks.elapsed = (Date.now() - T0) / 1000;
  await ctx.close();
  const vp = await video.path().catch(() => null);
  fs.writeFileSync(path.resolve(".runtime/video/tabs-marks.json"), JSON.stringify(marks, null, 1));
  if (vp && fs.existsSync(vp)) { fs.copyFileSync(vp, path.resolve(".runtime/video/tabs.webm")); log("视频: " + vp); }
  else log("没拿到视频");
  await browser.close();
  log("总耗时 " + marks.elapsed.toFixed(1) + "s");
}