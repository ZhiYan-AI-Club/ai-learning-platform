// 打开工作台的公共逻辑 —— 之前这段在 6 个探测脚本里各抄了一遍，抄出来的坑也各踩一遍：
//   · 工作台是跨域 iframe，顶层 page 找不到里面的元素 → 必须 page.frames() 找 frame
//   · dsh 首次进来弹「内测声明」遮罩，不关掉点什么都被 mask 挡住
//   · 实例刚起时停在 Loading plugins…，没等就动手拿到的是空壳
//   · 实例没起来时 iframe 根本不存在 → 要重试点「打开工作台」，并兜住 wf === undefined
// 统一收在这里，谁要验工作台就 openWorkbench()。
import { chromium } from "@playwright/test";

export const BASE = process.env.BASE || "http://43.128.43.12.sslip.io";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);

/** 打开某个账号的工作台，返回 { browser, page, wf, close() } */
export async function openWorkbench(opts = {}) {
  const user = opts.user || "again";
  if (!opts.pass) throw new Error("需要密码：传 opts.pass 或设环境变量 RECORD_PASS");
  const pass = opts.pass || process.env.RECORD_PASS;
  const locale = opts.locale || "zh-CN";
  const log = opts.log || ((...a) => console.log(stamp(), ...a));
  const shot = opts.shot;                       // 可选：出错时截图路径

  const browser = await chromium.launch({ channel: opts.channel || "chrome" });
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 1600, height: 1000 },
    locale,
    colorScheme: opts.colorScheme,      // 不传 = 浏览器默认；dsh 的 system 偏好就是按这个解析的
  });
  const page = await ctx.newPage();
  const done = () => browser.close();

  try {
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 40000 });
    await page.fill("#u", user);
    await page.fill("#p", pass);
    await page.click("#loginBtn");
    await sleep(2500);
    log("已登录 " + user);

    const openBtn = () => page.locator("text=打开工作台").first();
    /** 直接问 iframe 元素要它的 frame —— 比"扫 page.frames() 的 URL"可靠得多：
        跨域 iframe 在提交导航前 URL 还是 about:blank，扫 URL 会一直扫不到。 */
    const grabFrame = async () => {
      const el = await page.locator("#wsFrame").elementHandle().catch(() => null);
      if (!el) return null;
      const f = await el.contentFrame();
      if (!f) return null;
      const u = f.url();
      return u && u !== "about:blank" ? f : null;
    };

    let wf = null;
    for (let round = 0; round < 3 && !wf; round++) {          // 实例冷启可能要一两分钟，允许重试点击
      if (await openBtn().count()) await openBtn().click().catch(() => {});
      for (let i = 0; i < (opts.rounds || 40); i++) {
        await sleep(3000);
        wf = await grabFrame();
        if (wf) break;
      }
      if (!wf) {
        const seen = page.frames().map((f) => f.url().replace(/token=[^&]*/, "token=***"));
        // 失败时把平台页面自己的状态也打出来，不然只知道"没 frame"，不知道是没点开还是没加载
        const st = await page.evaluate(() => {
          const f = document.querySelector("#wsFrame");
          const hint = document.querySelector("#wsHint");
          return {
            src: f ? (f.getAttribute("src") || "(空)").replace(/token=[^&]*/, "token=***") : "(没有 #wsFrame)",
            hint: hint ? (hint.innerText || "").slice(0, 60) : "",
            help: (document.querySelector("#wsHelp") || {}).className || "",
          };
        }).catch(() => ({}));
        log("第 " + (round + 1) + " 轮没拿到工作台 frame；frames=" + JSON.stringify(seen) + " 平台状态=" + JSON.stringify(st));
      }
    }
    if (!wf) throw new Error("拿不到工作台 iframe（实例没起来？）");
    log("frame " + wf.url().replace(/token=[^&]*/, "token=***"));

    // 等 dsh 把插件加载完（先显示 Loading plugins…）
    for (let i = 0; i < (opts.readyRounds || 30); i++) {
      await sleep(3000);
      const ready = (await wf.locator("text=新会话").count()) || (await wf.locator("text=New Session").count());
      const loading = await wf.locator("text=Loading plugins").count();
      if (ready && !loading) { log("界面就绪（" + ((i + 1) * 3) + "s）"); break; }
    }
    await sleep(2500);

    // 关掉「内测声明」遮罩：轮询到没有 mask 为止
    for (let i = 0; i < 12; i++) {
      let clicked = false;
      for (const t of ["继续", "Continue", "知道了", "Got it"]) {
        const b = wf.locator("button", { hasText: new RegExp("^" + t + "$") }).first();
        if (await b.count()) { await b.click({ timeout: 3000 }).catch(() => {}); clicked = true; break; }
      }
      const mask = await wf.locator("[class*=mask]").count();
      if (!clicked && !mask) break;
      await sleep(1500);
    }
    await sleep(1000);

    return { browser, page, wf, log, close: done };
  } catch (e) {
    if (shot) await page.screenshot({ path: shot }).catch(() => {});
    await done();
    throw e;
  }
}

/** 轮询式断言：等条件成立，返回是否成立（比等固定秒数可靠） */
export async function until(fn, { tries = 20, gap = 500, label = "条件" } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return true;
    await sleep(gap);
  }
  console.log(stamp(), "超时未满足：" + label);
  return false;
}
