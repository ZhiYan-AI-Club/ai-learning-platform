/**
 * 录制配置示例：复制成 <项目>/demo.config.mjs 改一改就行。
 * 用法：node tools/video-pipeline/record.mjs --config demo.config.mjs
 */
export default {
  base: "http://43.128.43.12.sslip.io",     // 要录的应用地址
  name: "demo",                              // 产物 <outDir>/demo.webm
  outDir: ".runtime/video",                  // 录像 / marks / 静帧都落这儿（记得 gitignore）
  viewport: { width: 1600, height: 1000 },
  locale: "zh-CN",
  timeout: 45000,
  adapter: "./tools/video-pipeline/adapters/ai-platform.example.mjs",   // 具体点什么 → 适配器
  // 项目多套凭据时，显式指定演示环境；录真实客户数据是大忌
  // credentials: [],   // Playwright cookie 数组（可选，适配器里也可以自己登录）
};
