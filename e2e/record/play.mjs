// 单独补录：真打一局（同一台机器、同一个产物，不含 AI 等待）
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const B = "http://43.128.43.12.sslip.io";
const SEC = Number(process.env.PLAY_SEC || 20);
const OUT = path.resolve(".runtime/video/play");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADLESS = process.env.HOME + "/Library/Caches/ms-playwright/chromium_headless_shell-1161/chrome-mac/headless_shell";
const T0 = Date.now();
const log = (m) => console.log("[" + ((Date.now() - T0) / 1000).toFixed(1) + "s] " + m);

const r = await fetch(B + "/api/login", {
  method: "POST", headers: { "content-type": "application/json", Host: "43.128.43.12.sslip.io" },
  body: JSON.stringify({ username: "again", password: process.env.RECORD_PASS }),
});
const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""];
const pair = raw.map((c) => c.split(";")[0]).find((c) => c.indexOf("platform_session") === 0) || "";
log("登录: " + (pair ? "拿到登录态" : "失败 " + JSON.stringify(raw)));

const browser = await chromium.launch({ executablePath: fs.existsSync(HEADLESS) ? HEADLESS : undefined });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, recordVideo: { dir: OUT, size: { width: 1600, height: 1000 } } });
await ctx.addInitScript({ path: path.resolve("e2e/record/demo-init.js") });
const c = pair.split("=");
await ctx.addCookies([{ name: c[0], value: c.slice(1).join("="), domain: ".43.128.43.12.sslip.io", path: "/" }]);
const page = await ctx.newPage();
const video = page.video();
const cap = (t) => page.evaluate((x) => window.__cap(x), t).catch(() => {});
const shot = async (n) => { try { await page.screenshot({ path: path.resolve(".runtime/video/" + n + ".png") }); } catch (e) {} };
async function moveTo(loc) {
  const b = await loc.boundingBox(); if (!b) return;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.evaluate(([a, c2]) => window.__cur(a, c2), [x, y]).catch(() => {});
  await sleep(480);
  await page.evaluate(([a, c2]) => window.__ripple(a, c2), [x, y]).catch(() => {});
  await sleep(140);
}

await page.goto(B + "/view.html?path=breakout.html", { waitUntil: "domcontentloaded" });
await sleep(3000);
await cap("点开就能玩 —— 真跑在浏览器里");
await sleep(1600);
const g = page.frameLocator("iframe.doc");
let started = false;
for (const cand of [g.getByRole("button", { name: /开\s*始/ }), g.locator("text=开始").last(), g.locator("button").last()]) {
  if (await cand.count().catch(() => 0)) { await moveTo(cand); await cand.click({ timeout: 8000 }).catch(() => {}); started = true; break; }
}
log("点开始: " + started);
await sleep(1200);
// 点一下屏幕发球（游戏提示：点屏幕 / 空格键发球）
await g.locator("body").click({ position: { x: 600, y: 520 } }).catch(() => {});
await sleep(700);
const t1 = Date.now();
let i = 0;
while (Date.now() - t1 < SEC * 1000) {
  const dir = i % 10 < 5 ? "ArrowRight" : "ArrowLeft";
  await page.keyboard.down(dir); await sleep(430); await page.keyboard.up(dir);
  await sleep(120);
  if (i % 3 === 2) await page.keyboard.press("Space");     // 掉球后自动重发
  if (i % 4 === 3) await page.mouse.move(600 + (i % 5) * 120, 700);   // 鼠标也能带一下挡板
  i++;
}
await shot("play-end");
await cap("分数、关卡、生命，都是它自己算的");
await sleep(1800);
await ctx.close();
const vp = await video.path().catch(() => null);
if (vp) { fs.copyFileSync(vp, path.resolve(".runtime/video/play.webm")); log("片段: " + vp); }
await browser.close();
log("补录完成");
