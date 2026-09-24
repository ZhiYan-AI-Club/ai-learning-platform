// 抓"现在打开工作台长什么样"，用来跟设计稿/视频对差。公共逻辑在 wb-lib.mjs 里。
// 用法：node e2e/record/snap-workbench.mjs [账号] [密码] [输出png] [locale]
import { openWorkbench } from "./wb-lib.mjs";

const [user, pass, out, locale] = process.argv.slice(2);
const { page, wf, close } = await openWorkbench({ user, pass, locale, shot: ".runtime/video/snap-fail.png" });
try {
  await page.screenshot({ path: out || ".runtime/video/wb-now.png" });
  const info = await wf.evaluate(() => {
    const t = (document.body.innerText || "").replace(/\n+/g, " | ");
    const pick = (re) => (t.match(re) || [null])[0];
    const cards = document.querySelectorAll(".pui-card").length;
    const tour = document.querySelector(".pui-tour");
    return {
      界面语言: /新会话|工作区/.test(t) ? "中文" : /New Session|Workspaces/.test(t) ? "英文" : "?",
      起手式卡片: cards,
      新手引导: tour ? (tour.innerText || "").split("\n")[0] : "（已看过/不显示）",
      作品数: pick(/我的作品\s*\d+\s*个/),
      收获数: pick(/我的收获\s*\d+\s*次/),
      用量: pick(/用量\s*[\d.]+k?/),
      左栏导航: /★ 学习中心/.test(t),
    };
  });
  console.log(JSON.stringify(info, null, 1));
} finally {
  await close();
}
