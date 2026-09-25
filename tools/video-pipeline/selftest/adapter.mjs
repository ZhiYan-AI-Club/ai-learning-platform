// 流水线自检用的适配器：走一遍 wf 的全部能力（标题卡/字幕/假光标/点击/标记/静帧）
export async function run(wf) {
  await wf.page.goto(wf.base + "/page.html", { waitUntil: "domcontentloaded" });
  await wf.hold(800);
  await wf.card("流水线自检", "录 → 转 → 剪 → 验");
  await wf.hold(1600);
  await wf.cardOff();
  await wf.cap("第一步：标题卡和字幕条都在");
  await wf.hold(1400);
  await wf.cap("第二步：点一下按钮（看假光标有没有落过去）");
  await wf.click(wf.page.locator("#go"));
  await wf.hold(1600);
  wf.mark("aiStart");
  await wf.hold(2600);           // 假装在等 AI —— 后面 to-mp4.sh 会把这段提速
  wf.mark("aiEnd");
  await wf.cap("第三步：这段等待会被剪成快放");
  await wf.hold(1400);
  await wf.shot("final");
}
