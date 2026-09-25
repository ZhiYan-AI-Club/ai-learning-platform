/**
 * 参考适配器 ③「任意网页」：百度搜索
 *
 * 这个文件存在的意义：证明**换一个跟你项目毫不相干的网站，也只要写这么点东西**。
 * 它没有用到任何项目专有的东西 —— 打开网址、找到输入框、打字、点按钮、等结果。
 * 任何网页（公司站、后台、教程页、你自己做的页面）都是这五步。
 *
 * 写这类适配器的正确顺序：**先探测，再写**
 *   node tools/video-pipeline/probe.mjs https://www.baidu.com
 * 2026-09 实测：百度首页已经改成 AI 对话式了，老的 #kw / #su 早没了（现在是
 * #chat-textarea / #chat-submit-button）。所以下面写的是"一串候选，取第一个能用的" ——
 * 第三方站点会改版，写死一个选择器迟早卡在 "element is not visible" 上。
 *
 * 跑法：
 *   node tools/video-pipeline/record.mjs --config tools/video-pipeline/demos/baidu.config.mjs
 */
export const name = "baidu";

/** 一串候选选择器，返回第一个"看得见"的 */
async function pick(page, selectors) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if (await loc.count().catch(() => 0)) {
      const box = await loc.boundingBox().catch(() => null);
      if (box && box.width > 4 && box.height > 4) return loc;
    }
  }
  throw new Error("这些选择器都没找到可见元素：" + selectors.join(" / "));
}

export async function run(wf) {
  const { page } = wf;
  const WORD = process.env.DEMO_WORD || "AI 学习平台";

  await page.goto(wf.base, { waitUntil: "domcontentloaded" });
  await wf.hold(1200);
  await wf.card("任何一个网页", "百度 · 只用 20 行适配器");
  await wf.hold(2600);
  await wf.cardOff();

  // ① 找到输入框（先探测再写；这里留了候选链）
  await wf.cap("第一步：找到那个输入框");
  const input = await pick(page, ["#chat-textarea", "#kw", "textarea", "input[type=text]"]);
  await wf.hold(900);

  // ② 打字 —— 假光标先缓动过去，观众才知道"手在哪"
  await wf.click(input);
  await input.pressSequentially(WORD, { delay: 90 });
  await wf.hold(800);
  await wf.shot("typed");
  await wf.cap("第二步：打字 —— 一个字一个字出现，像真人在敲");
  await wf.hold(1400);

  // ③ 点按钮、等结果（这段等待用标记包起来，转码时压成快放）
  const btn = await pick(page, ["#chat-submit-button", "#su", "button[type=submit]", "button:has-text('百度一下')"]);
  await wf.cap("第三步：点一下，等出结果（这段等待会被剪成快放）");
  wf.mark("aiStart");
  await wf.click(btn);
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await wf.hold(4000);
  wf.mark("aiEnd");

  // ④ 收尾
  await wf.cap("结果出来了 —— 整个过程没有一行代码是为「百度」专门写的");
  await page.mouse.wheel(0, 200).catch(() => {});
  await wf.hold(2200);
  await wf.shot("result");
  await wf.cap("");
  await wf.card("换个网站，就改一个地址", "适配器只负责：找到元素 → 打字 → 点击 → 等结果");
  await wf.hold(2600);
  await wf.cardOff();
}
