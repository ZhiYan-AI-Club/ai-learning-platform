// 抓"现在打开工作台长什么样"，跟演示视频对差。关键：工作台是跨域 iframe，必须进 frame 里操作。
// 用法：node e2e/record/snap-workbench.mjs <用户名> <密码> <输出png> [locale]
import { chromium } from "@playwright/test";

const BASE = process.env.BASE || "http://43.128.43.12.sslip.io";
const [user, pass, out, locale] = process.argv.slice(2);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: locale || "zh-CN" });
const page = await ctx.newPage();
await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
await page.fill("#u", user);
await page.fill("#p", pass);
await page.click("#loginBtn");
await sleep(2500);
log("登录后 URL " + page.url());

const startBtn = page.locator("text=打开工作台").first();
if (await startBtn.count()) { await startBtn.click().catch(() => {}); log("点了打开工作台"); }

let wf = null;
for (let i = 0; i < 70; i++) {
  await sleep(3000);
  const src = await page.locator("#wsFrame").getAttribute("src").catch(() => null);
  if (src && src !== "about:blank") log("iframe src: " + src.replace(/token=[^&]*/, "token=***"));
  wf = page.frames().find((f) => /:31\d\d\/|^http:\/\/[a-z0-9_]+\.43\.128\.43\.12\.sslip\.io/.test(f.url()));
  if (wf) { log("进到工作台 frame: " + wf.url().replace(/token=[^&]*/, "token=***")); break; }
}
if (!wf) { log("没等到工作台 iframe"); await page.screenshot({ path: out }); await browser.close(); process.exit(1); }

await sleep(4000);
for (const t of ["继续", "Continue", "知道了", "Got it", "开始"]) {
  const b = wf.locator("text=" + t).first();
  if (await b.count()) { await b.click({ timeout: 3000 }).catch(() => {}); log("关掉弹窗：" + t); await sleep(1500); break; }
}
await sleep(2500);
await page.screenshot({ path: out });
log("截图 " + out);

const txt = await wf.evaluate(() => (document.body.innerText || "").replace(/\n+/g, " | "));
log("界面语言：" + (/新会话|工作区|设置/.test(txt) ? "中文" : /New Session|Workspaces|Settings/.test(txt) ? "英文" : "没认出来"));
log("界面文字：" + txt.slice(0, 420));
const lc = await page.evaluate(() => (document.body.innerText || "").replace(/\n+/g, " | "));
log("外层平台文字片段：" + lc.slice(0, 160));
await browser.close();
