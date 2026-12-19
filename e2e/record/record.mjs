import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const B = "http://43.128.43.12.sslip.io";
const USER = "again", PASS = process.env.RECORD_PASS;
const ASK = "帮我写一个打砖块小游戏：一个单独的 HTML 文件 breakout.html，放在工作区根目录。双击就能玩，手机上也能玩。";
const OUT = path.resolve(".runtime/video");
const SHOT = path.join(OUT, "frames");
fs.rmSync(SHOT, { recursive: true, force: true });
fs.mkdirSync(SHOT, { recursive: true });

const HEADLESS = process.env.HOME + "/Library/Caches/ms-playwright/chromium_headless_shell-1161/chrome-mac/headless_shell";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const marks = { t0: 0, aiStart: 0, aiEnd: 0, aiWaitReal: 0 };
const log = (m) => console.log("[" + ((Date.now() - T0) / 1000).toFixed(1) + "s] " + m);

const browser = await chromium.launch({ executablePath: fs.existsSync(HEADLESS) ? HEADLESS : undefined });
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 1000 },
  recordVideo: { dir: OUT, size: { width: 1600, height: 1000 } },
});
await ctx.addInitScript({ path: path.resolve("e2e/record/demo-init.js") });
const page = await ctx.newPage();
page.setDefaultTimeout(45000);
const video = page.video();

const cap = (t) => page.evaluate((x) => window.__cap(x), t).catch(() => {});
const card = (a, b) => page.evaluate(([x, y]) => window.__card(x, y), [a, b]).catch(() => {});
const cardOff = () => page.evaluate(() => window.__cardOff()).catch(() => {});
const shot = async (n) => { try { await page.screenshot({ path: path.join(SHOT, n + ".png") }); } catch (e) {} };

async function moveTo(loc) {
  const box = await loc.boundingBox();
  if (!box) return null;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.evaluate(([a, b]) => window.__cur(a, b), [x, y]).catch(() => {});
  await sleep(500);
  await page.evaluate(([a, b]) => window.__ripple(a, b), [x, y]).catch(() => {});
  await sleep(140);
  return { x, y };
}
async function click(loc) { await moveTo(loc); await loc.click(); }

// dsh 首次进入会弹「Internal Testing Notice」，遮罩会挡住后面的点击
async function dismissModals(ws) {
  for (let i = 0; i < 3; i++) {
    const btn = ws.locator('div[role="presentation"] button').first();
    if (!(await btn.count().catch(() => 0))) return;
    log("关闭 dsh 提示弹窗");
    await click(btn);
    await sleep(1200);
  }
}

async function api(cookie, p) {
  try {
    const r = await fetch(B + p, { headers: { cookie } });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}
function cookieHeader() { return ctx.cookies().then((cs) => cs.filter((c) => c.name === "platform_session").map((c) => c.name + "=" + c.value).join("; ")); }

async function waitGame(cookie, before, timeoutMs) {
  const t = Date.now();
  let stable = 0, last = null, shotAt = 0;
  while (Date.now() - t < timeoutMs) {
    const f = await api(cookie, "/api/workspace/files");
    const fresh = ((f && f.files) || []).filter((x) => !x.dir && /\.html?$/i.test(x.name) && before.indexOf(x.name) < 0);
    const ss = await api(cookie, "/api/sessions");
    let sig = null;
    if (Array.isArray(ss) && ss.length) {
      const newest = ss.slice().sort((a, b) => Number(b.mtime) - Number(a.mtime))[0];
      sig = newest.session + ":" + newest.bytes;
    }
    if (fresh.length && sig && sig === last) stable++; else stable = 0;
    last = sig;
    if (Date.now() - shotAt > 25000) { shotAt = Date.now(); await shot("wait-" + Math.round((Date.now() - t) / 1000)); }
    if (fresh.length && stable >= 3) return fresh[0];
    await sleep(4000);
  }
  const f = await api(cookie, "/api/workspace/files");
  const fresh = ((f && f.files) || []).filter((x) => !x.dir && /\.html?$/i.test(x.name) && before.indexOf(x.name) < 0);
  return fresh[0] || null;
}

try {
  log("标题卡 + 登录页");
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await sleep(1500);
  await card("零基础 AI 学习平台", "校内服务器 · 一句话做出一个能玩的东西");
  await sleep(3400);
  await cardOff();
  await cap("同学的入口：登录后就是自己的空间");
  await sleep(2200);
  await page.fill("#u", USER);
  await page.fill("#p", PASS);
  await click(page.locator("#loginBtn"));
  await page.waitForSelector("#app:not(.hide)", { timeout: 40000 });
  await sleep(2500);
  await cap("主页：做出来的东西、复盘报告、用掉的算力，全在明面上");
  await sleep(3000);
  await page.mouse.wheel(0, 420); await sleep(2200);
  await shot("home");
  await page.mouse.wheel(0, -420); await sleep(1200);
  log("关于平台");
  await click(page.locator("#navAbout"));
  await page.waitForURL(/about\.html/, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  await cap("平台自己长什么样？用流程图讲给零基础的同学");
  for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, 300); await sleep(700); }
  await cap("切到「技术细节」，里面是平台真实的运转方式");
  await click(page.locator("#sgTech"));
  await sleep(1400);
  await page.locator("#arch").evaluate((el) => el.scrollIntoView({ block: "center" })).catch(() => {});
  await sleep(1000);
  await cap("点「播放请求路径」，能看到一次请求在平台里怎么走");
  await click(page.locator("#play"));
  await sleep(9000);
  await shot("about");
  log("怎么用");
  await page.goto(B + "/howto.html", { waitUntil: "domcontentloaded" });
  await sleep(1500);
  await cap("不知道跟 AI 说什么？这页写了三句万能话");
  await page.mouse.wheel(0, 340); await sleep(2000);
  await page.mouse.wheel(0, 340); await sleep(2000);
  log("打开工作台");
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app:not(.hide)", { timeout: 30000 });
  await sleep(1200);
  await cap("打开工作台：服务器给这位同学单独开一台，浏览器里直接用");
  await click(page.locator("#openWs"));
  const ws = page.frameLocator("#wsFrame");
  await ws.locator('[contenteditable="true"]').first().waitFor({ timeout: 90000 });
  await sleep(2500);
  await cap("第一次进来会有一条测试提示，点掉就好");
  await dismissModals(ws);
  await sleep(600);
  await cap("工作台里可以新开一个对话，只说你想要什么");
  await sleep(1500);
  await click(ws.locator('button:has-text("New Session")').first());
  await sleep(2200);
  await click(ws.locator('button:has-text("学习中心")').first());
  await sleep(3200);
  await cap("你的作品、复盘、用掉的算力，AI 都替你记着");
  await sleep(2600);
  await shot("panel");
  await click(ws.locator("#pui-close"));
  await sleep(900);
  await cap("那就说一句人话试试");
  await sleep(1200);
  const composer = ws.locator('[contenteditable="true"]').first();
  await click(composer);
  await composer.pressSequentially(ASK, { delay: 52 });
  await sleep(900);
  await cap("只说了这一句，没有代码、没有格式要求");
  await sleep(1600);
  await shot("typed");
  log("发送，等 AI 写游戏");
  marks.aiStart = (Date.now() - T0) / 1000;
  await composer.press("Enter");
  await sleep(4000);
  const left = await composer.evaluate((el) => (el.textContent || "").trim().length).catch(() => 0);
  if (left > 0) {
    log("回车没发出去，改点发送按钮");
    const sb = ws.locator('button[aria-label*="send" i], button[title*="send" i], button:has-text("Send")').first();
    if (await sb.count()) await sb.click();
  }
  await sleep(1500);
  await cap("AI 开始写代码了 —— 这一段我们加速播放 ⏩");
  const ck = await cookieHeader();
  const beforeSnap = await api(ck, "/api/workspace/files");
  const before = ((beforeSnap && beforeSnap.files) || []).map((x) => x.name);
  const game = await waitGame(ck, before, 300000);
  marks.aiEnd = (Date.now() - T0) / 1000;
  marks.aiWaitReal = marks.aiEnd - marks.aiStart;
  log("AI 完成，产物: " + (game ? game.name : "(没检测到新文件)"));
  await cap(game ? ("写完了 —— 它自己在工作区里建了 " + game.name) : "写完了");
  await sleep(2500);
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, 600); await sleep(1800);
  await shot("done");
  await cap("回到主页，新做的东西已经躺在作品里");
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app:not(.hide)", { timeout: 30000 });
  await sleep(2000);
  const target = game ? game.name : "breakout.html";
  const item = page.locator("#fileList *", { hasText: target }).last();
  if (await item.count()) await click(item);
  else await page.goto(B + "/view.html?path=" + encodeURIComponent(target), { waitUntil: "domcontentloaded" });
  await sleep(3500);
  await cap("点开就能玩 —— 真跑在浏览器里");
  await sleep(1200);
  const g = page.frameLocator("iframe.doc");
  await g.locator("body").click({ position: { x: 300, y: 200 } }).catch(() => {});
  for (let i = 0; i < 26; i++) {
    const k = i % 4 === 0 || i % 4 === 1 ? "ArrowRight" : "ArrowLeft";
    await page.keyboard.down(k); await sleep(230); await page.keyboard.up(k);
    await sleep(160);
  }
  await shot("play");
  await sleep(800);
  log("复盘");
  await page.goto(B + "/workbench.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#list > *", { timeout: 30000 }).catch(() => {});
  await sleep(1800);
  await cap("每次做完，AI 会写一份复盘：这次你做成了什么、怎么配合的");
  const withDot = page.locator("#list > *:has(.dot)").first();
  if (await withDot.count()) await click(withDot);
  await sleep(3500);
  await page.mouse.wheel(0, 300); await sleep(2200);
  await shot("recap");
  log("收尾");
  await cap("");
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#app:not(.hide)", { timeout: 30000 });
  await sleep(2500);
  await cap("作品、复盘、能力画像，都留在平台里，下次接着做");
  await sleep(2600);
  await card("一句话 · 一个能玩的游戏", "零基础 AI 学习平台　·　github.com/again-q");
  await sleep(4200);
  await cardOff();
  await sleep(800);
  log("录制结束");
} catch (e) {
  log("出错: " + (e && e.message));
  marks.error = String((e && e.message) || e).slice(0, 300);
  await shot("error");
} finally {
  marks.elapsed = (Date.now() - T0) / 1000;
  await ctx.close();
  const vp = await video.path().catch(() => null);
  fs.writeFileSync(path.resolve(".runtime/video/marks.json"), JSON.stringify(marks, null, 1));
  if (vp && fs.existsSync(vp)) { fs.copyFileSync(vp, path.resolve(".runtime/video/demo.webm")); log("视频: " + vp); }
  else log("没有拿到视频文件");
  await browser.close();
  log("总耗时 " + marks.elapsed.toFixed(1) + "s, AI 等待 " + marks.aiWaitReal.toFixed(1) + "s");
}
