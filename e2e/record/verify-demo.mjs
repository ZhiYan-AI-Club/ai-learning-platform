// 线上验一遍演示页：页面能开、视频元数据能读到、能播、能拖动、截图留证
// 注意：Playwright 自带的 chromium 是开源构建，对 h264/aac 支持有限，
//       所以"能播"只作为参考；硬指标是 ffmpeg 读流 + HTTP 200/206。
import { chromium } from "@playwright/test";
import fs from "node:fs";

const BASE = process.argv[2] || "http://43.128.43.12.sslip.io";
const EXEC = process.env.CHROME_BIN || (process.env.HOME + "/Library/Caches/ms-playwright/chromium_headless_shell-1161/chrome-mac/headless_shell");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const withTimeout = (p, ms, tag) => Promise.race([p, new Promise((r) => setTimeout(() => r({ timeout: tag }), ms))]);

// 默认用本机 Google Chrome（带 h264/aac）；PW_CHANNEL=bundled 才用 Playwright 自带 chromium
const CHANNEL = process.env.PW_CHANNEL === "bundled" ? null : (process.env.PW_CHANNEL || "chrome");
log("启动浏览器", CHANNEL ? "channel=" + CHANNEL : EXEC);
const launchOpts = CHANNEL
  ? { channel: CHANNEL, args: ["--autoplay-policy=no-user-gesture-required"] }
  : { executablePath: fs.existsSync(EXEC) ? EXEC : undefined, args: ["--autoplay-policy=no-user-gesture-required"] };
const browser = await chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on("pageerror", (e) => errs.push(String(e.message)));
page.on("requestfailed", (r) => errs.push("requestfailed " + r.url() + " " + (r.failure() || {}).errorText));

log("打开 /demo.html");
await page.goto(BASE + "/demo.html", { waitUntil: "domcontentloaded", timeout: 30000 });

log("等元数据");
const meta = await withTimeout(page.evaluate(async () => {
  const v = document.querySelector("video");
  if (!v) return { ok: false, why: "页面里没有 video 元素" };
  if (v.readyState < 1) await new Promise((r) => { v.addEventListener("loadedmetadata", r, { once: true }); setTimeout(r, 12000); });
  return { ok: true, src: v.currentSrc || (v.querySelector("source") || {}).src, duration: v.duration, w: v.videoWidth, h: v.videoHeight, readyState: v.readyState };
}), 25000, "metadata");
log("元数据", JSON.stringify(meta));

log("试播 2.5s（从 30s 开始，跨度大也说明能 seek）");
const played = await withTimeout(page.evaluate(async () => {
  const v = document.querySelector("video");
  v.currentTime = 30;
  try { await v.play(); } catch (e) { return { error: String(e.message) }; }
  await new Promise((r) => setTimeout(r, 2500));
  v.pause();
  // 浏览器实际解码出来的音视频字节数：音频 > 0 说明 aac 音轨真的被解开了（不是静音文件）
  return { t: Number(v.currentTime.toFixed(2)), paused: v.paused,
    audioDecoded: v.webkitAudioDecodedByteCount, videoDecoded: v.webkitVideoDecodedByteCount };
}), 20000, "play");
log("播放", JSON.stringify(played));

await page.screenshot({ path: ".runtime/video/demo-page.png" });
log("结果", JSON.stringify({ meta, played, errs: errs.slice(0, 3) }));
await browser.close();
