// 自检：子域路由生成是否把「纯数字账号」也放到能解析的域名上
// 跑法：cd 项目根 && node .runtime/test-subdomain.mjs
process.env.PLATFORM_SUBDOMAIN_SUFFIX = "43.128.43.12.sslip.io";
const { renderRoutes, subdomainOf, legacySubdomainOf } = await import("../server/nginx-routes.mjs");

const out = renderRoutes([["again", 3100], ["26", 3101], ["whh", 3102]]);
const mapLines = out.split("\n").filter((l) => /^\s+"|default 0/.test(l));
console.log("=== map $host $instance_port ===");
console.log(mapLines.join("\n"));

let bad = 0;
const check = (u) => {
  const h = subdomainOf(u);
  const first = h.split(".")[0];
  const ok = !/^\d+$/.test(first);
  if (!ok) bad++;
  console.log(`${ok ? "✅" : "❌"} 账号 ${JSON.stringify(u)} → ${h}（首段 "${first}" 不是纯数字 → sslip.io 会取到真 IP）`);
};
console.log("\n=== 逐账号检查 ===");
for (const u of ["again", "26", "whh", "123", "007", "a", "43"]) check(u);
console.log("\n老地址（兼容用）:", legacySubdomainOf("26"));
console.log(bad ? `\n❌ 有 ${bad} 个账号仍会解析错` : "\n✅ 全部账号的子域首段都不是纯数字");
process.exit(bad ? 1 : 0);
