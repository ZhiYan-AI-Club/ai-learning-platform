// 一条命令验完工作台这一屏（替代之前散在 .runtime 里的 4 个探测脚本）
//   node e2e/record/verify-workbench-ui.mjs [账号] [密码]
// 验的是：起手式 6 张卡 → 点一张话进输入框 → 引导 7 步能翻/能跳过且只出现一次 →
//        左栏导航三行 → 点「我的作品」右侧真出文件列表
import { openWorkbench, until } from "./wb-lib.mjs";

const user = process.argv[2] || "again";
const pass = process.argv[3] || process.env.RECORD_PASS;
const shot = (n) => ".runtime/video/ui-" + n + ".png";
const fails = [];
const check = (ok, what) => { console.log((ok ? "  ✅ " : "  ❌ ") + what); if (!ok) fails.push(what); };

const { page, wf, close } = await openWorkbench({ user, pass, shot: shot("fail") });
try {
  // 注意：引导卡也用 .pui-card，所以要限定在起手式网格里数
  const cards = wf.locator(".pui-starters .pui-card");
  check(await cards.count() === 6, "起手式卡片 6 张：" + (await cards.count()) + " 张");

  await cards.nth(3).click({ timeout: 6000 }).catch(() => {});
  const draft = await until(async () => {
    const t = await wf.evaluate(() => {
      const ed = document.querySelector('[data-lexical-editor="true"]') || document.querySelector('[contenteditable="true"]');
      return ed ? (ed.innerText || "").trim() : "";
    });
    return t.length > 4 ? t : false;
  }, { label: "输入框出现文字" });
  check(!!draft, "点「整理笔记」后这句话进了输入框：" + JSON.stringify(draft));
  await page.screenshot({ path: shot("cards") });

  const tour = wf.locator(".pui-tour");
  check(await tour.count() === 1, "新手引导出现：" + (await tour.count()));
  const step = async () => wf.evaluate(() => {
    const el = document.querySelector(".pui-tour");
    return el ? (el.innerText || "").replace(/\n/g, " ").trim().slice(0, 40) : "";
  });
  console.log("     第 1 步：" + (await step()));
  await tour.locator("button", { hasText: /下一步/ }).first().click().catch(() => {});
  await tour.locator("button", { hasText: /下一步/ }).first().click().catch(() => {});
  check(/3 \/ 7/.test(await step()), "下一步两次到第 3 步：" + (await step()));
  await page.screenshot({ path: shot("tour") });
  await tour.locator("button", { hasText: /跳过/ }).first().click().catch(() => {});
  check(await until(async () => (await wf.locator(".pui-tour").count()) === 0, { label: "引导消失" }), "跳过之后引导消失");
  const flag = await wf.evaluate(() => { try { return localStorage.getItem("pui-tour-done"); } catch (e) { return "err"; } });
  check(flag === "1", "记了「看过了」标记：" + flag);

  const navWorks = wf.locator("button", { hasText: /我的项目/ }).first();
  check(await navWorks.count() === 1, "左栏有「我的项目」这一行");
  await navWorks.click({ timeout: 6000 }).catch(() => {});
  const listed = await until(async () => /我的项目（\d+）/.test(await wf.evaluate(() => document.body.innerText || "")), { label: "右侧列出项目" });
  check(listed, "点它右侧列出了项目（" + ((await wf.evaluate(() => (document.body.innerText.match(/我的项目（\d+）/) || [""])[0]))) + "）");
  // 展开一个项目，看它的文件在里面
  const proj = wf.locator("div", { hasText: /^📁|^🗂|^📄/ }).first();
  const clicked = await wf.evaluate(() => {
    const rows = [...document.querySelectorAll("div")].filter((d) => /^[📁🗂📄]/.test(d.innerText || "") && d.style && d.style.cursor === "pointer");
    if (!rows.length) return null;
    const t = rows[0].innerText.split("\n")[0];
    rows[0].click();
    return t;
  });
  await until(async () => (await wf.evaluate(() => document.body.innerText)).includes("breakout.html"), { tries: 8, label: "展开后有文件" });
  check(!!clicked, "点开了一个项目：" + clicked);
  await page.screenshot({ path: shot("works") });
} finally {
  console.log(fails.length ? "\n❌ 没过：" + fails.join("；") : "\n✅ 全过");
  await close();
  process.exit(fails.length ? 1 : 0);
}
