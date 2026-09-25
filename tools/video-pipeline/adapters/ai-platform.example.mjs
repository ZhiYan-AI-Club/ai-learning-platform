/**
 * 参考适配器 ①「脚本式」：AI 学习平台
 * 对应本仓 e2e/record/record.mjs 的通用化版本 —— 同样的流程，换成 wf 工具箱。
 *
 * 适合：一次性、步骤之间耦合紧（要等界面状态、要轮询自己的接口）。
 * 另一条路（步骤写进 JSON）见 adapters/steps.example.mjs。
 */
export const name = "ai-platform";

const ASK = "帮我写一个打砖块小游戏：一个单独的 HTML 文件 breakout.html，放在工作区根目录。双击就能玩，手机上也能玩。";

export async function run(wf) {
  const { page } = wf;
  const B = wf.base;

  // ① 标题卡 + 登录
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await wf.hold(1200);
  await wf.card("零基础 AI 学习平台", "校内服务器 · 一句话做出一个能玩的东西");
  await wf.hold(3200);
  await wf.cardOff();
  await wf.cap("同学的入口：登录后就是自己的空间");
  await page.fill("#u", process.env.DEMO_USER || "again");
  await page.fill("#p", process.env.DEMO_PASS || "");
  await wf.click(page.locator("#loginBtn"));
  await page.waitForSelector("#app:not(.hide)", { timeout: 40000 });
  await wf.hold(2200);

  // ② 首页晃一圈
  await wf.cap("主页：做出来的东西、复盘报告、用掉的算力，全在明面上");
  await wf.hold(2600);
  await wf.shot("home");

  // ③ 打开工作台（跨域 iframe → 必须 frameLocator）
  await wf.cap("打开工作台：服务器给这位同学单独开一台，浏览器里直接用");
  await wf.click(page.locator("#openWs"));
  const ws = page.frameLocator("#wsFrame");
  await ws.locator('[contenteditable="true"]').first().waitFor({ timeout: 90000 });
  await wf.hold(2000);

  // ④ 关掉首进弹窗（dsh 的「内测声明」这类遮罩会挡住后面所有点击）
  for (let i = 0; i < 3; i++) {
    const btn = ws.locator('div[role="presentation"] button').first();
    if (!(await btn.count().catch(() => 0))) break;
    wf.log("关掉首进遮罩");
    await wf.click(btn);
    await wf.hold(1200);
  }

  // ⑤ 说一句人话，让 AI 干活
  await wf.cap("只说一句人话，没有代码、没有格式要求");
  const composer = ws.locator('[contenteditable="true"]').first();
  await wf.click(composer);
  await composer.pressSequentially(ASK, { delay: 52 });
  await wf.hold(1400);
  await wf.shot("typed");

  wf.mark("aiStart");                       // ← to-mp4.sh 从这里开始提速
  await composer.press("Enter");
  await wf.hold(3000);
  if ((await composer.evaluate((el) => (el.textContent || "").trim().length).catch(() => 0)) > 0) {
    wf.log("回车没发出去 → 改点发送按钮");
    await ws.locator('button[aria-label*="send" i], button[title*="send" i]').first().click().catch(() => {});
  }

  // ⑥ 等产物：轮询自己项目的接口（cookie 从 wf.cookies() 拿）
  await wf.cap("AI 在自己写、自己试、自己改 —— 这段等待会被剪成快放");
  const cookie = await wf.cookies();
  const before = await files(wf, cookie);
  const t = Date.now();
  let made = null;
  while (Date.now() - t < 6 * 60 * 1000) {
    const now = await files(wf, cookie);
    made = now.find((f) => !before.includes(f) && /\.html?$/i.test(f));
    if (made && Date.now() - t > 20000) break;
    await wf.hold(4000);
  }
  wf.mark("aiEnd");
  wf.log("产物: " + (made || "(没检测到)"));
  await wf.cap(made ? "做出来了：" + made : "还没等到产物（看日志）");
  await wf.hold(2600);
  await wf.shot("done");
}

async function files(wf, cookie) {
  try {
    const r = await fetch(wf.base + "/api/workspace/files", { headers: { cookie } });
    const j = await r.json();
    return (j.files || []).filter((f) => !f.dir).map((f) => f.name);
  } catch { return []; }
}
