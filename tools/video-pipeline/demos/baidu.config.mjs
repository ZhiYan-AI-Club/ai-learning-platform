// 「任意网页」演示：录百度搜索（证明换个完全不相干的网站，也只要改这一个地址）
export default {
  base: "https://www.baidu.com",
  name: "baidu",
  outDir: ".runtime/vp-baidu",
  viewport: { width: 1280, height: 800 },
  locale: "zh-CN",
  adapter: "./tools/video-pipeline/adapters/any-website.example.mjs",
};
