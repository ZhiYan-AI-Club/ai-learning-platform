// 补录：让 AI 给刚做出来的 breakout 写一份复盘（这一段最有说服力）
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const B = "http://43.128.43.12.sslip.io";
const OUT = path.resolve(".runtime/video/recap");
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
const ck = pair;
const api = async (p) => { try { const x = await fetch(B + p, { headers: { cookie: ck, Host: "43.128.43.12.sslip.io" } }); return x.ok ? await x.json() : null; } catch (e) { return null; } };

const ss = await api("/api/sessions");
const newest = (ss || []).slice().sort((a, b) => Number(b.mtime) - Number(a.mtime))[0];
log("最新会话: " + (newest ? newest.session.slice(0, 24) + " 报告=" + newest.report : "无"));

const browser = await chromium.launch({ executablePath: fs.existsSync(HEADLESS) ? HEADLESS : undefined });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, recordVideo: { dir: OUT, size: { width: 1600, height: 1000 } } });
await ctx.addInitScript({ path: path.resolve("e2e/record/demo-init.js") });
const c = pair.split("=");
await ctx.addCookies([{ name: c[0], value: c.slice(1).join("="), domain: ".43.128.43.12.sslip.io", path: "/" }]);
const page = await ctx.newPage();
const video = page.video();
const cap = (t) => page.evaluate((x) => window.__cap(x), t).catch(() => {});
const shot = async (n) => { try { await page.screenshot({ path: path.resolve(".runtime/video/" + n + ".png") }); } catch (e) {} };
async function click(loc) {
  const b = await loc.boundingBox(); if (!b) { await loc.click().catch(() => {}); return; }
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.evaluate(([a, d]) => window.__cur(a, d), [x, y]).catch(() => {});
  await sleep(520);
  await page.evaluate(([a, d]) => window.__ripple(a, d), [x, y]).catch(() => {});
  await sleep(140);
  await loc.click().catch(() => {});
}

try {
  await page.goto(B + "/workbench.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#list > *", { timeout: 30000 }).catch(() => {});
  await sleep(2200);
  await cap("刚才那件事，AI 还能写成一份复盘");
  await click(page.locator("#list > .sess").first());   // 第一项是项目分组标题，真正的会话是 .sess
  await sleep(2500);
  await page.waitForSelector("#go, #view .rp, #view h1, #view h2", { timeout: 20000 }).catch(() => {});
  const go = page.locator("#go");
  if (await go.count()) {
    await click(go);
    log("点了「让 AI 讲讲这次做了什么」");
  } else {
    log("没找到生成按钮，直接展示已有报告");
  }
  await cap("AI 正在读这次的全部经过 —— 这段加速");
  const t1 = Date.now();
  let ok = false;
  while (Date.now() - t1 < 180000) {
    const j = await api("/api/report?id=" + encodeURIComponent(newest.id));
    if (j && j.report) { ok = true; break; }
    await sleep(5000);
  }
  log("复盘生成: " + ok + "，用时 " + ((Date.now() - t1) / 1000).toFixed(0) + "s");
  await sleep(2500);
  await cap("");
  await sleep(1200);
  await cap("AI 写下了：这次你做成了什么、怎么配合的、卡在哪");
  await sleep(2000);
  await page.mouse.wheel(0, 260); await sleep(2600);
  await page.mouse.wheel(0, 300); await sleep(2600);
  await shot("recap-end");
  await sleep(600);
} catch (e) {
  log("出错: " + (e && e.message));
  await shot("recap-error");
} finally {
  await ctx.close();
  const vp = await video.path().catch(() => null);
  if (vp) { fs.copyFileSync(vp, path.resolve(".runtime/video/recap.webm")); log("片段: " + vp); }
  await browser.close();
  log("补录完成");
}
