// 离线验证插件：mock 一个 cordis ctx，不需要真装进 dsh 就能验证注册与执行。
import { apply, name } from "./plugins/recap-tool.mjs";
let captured = null;
const ctx = {
  logger: { info: () => {} },
  effect: (fn) => fn(),
  tools: { register: (t) => { captured = t; return () => {}; } },
};
apply(ctx, {});
console.log("插件名:", name);
console.log("注册的工具:", captured?.name);
console.log("参数 schema:", JSON.stringify(captured?.parameters?.properties ?? {}).slice(0, 120));
const out = await captured.execute({ session: "ai学习平台开发" });
console.log("--- 返回长度:", out.length, "字符 ---");
console.log(out.split("\n").slice(0, 14).join("\n"));
console.log("...");
console.log(out.slice(-400));