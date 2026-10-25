// 把路由表渲染到 stdout（给"上线前先让真 nginx 验一遍语法"用）
// 跑法：node .runtime/render-routes-once.mjs > /tmp/routes.conf
process.env.PLATFORM_SUBDOMAIN_SUFFIX = process.env.PLATFORM_SUBDOMAIN_SUFFIX || "43.128.43.12.sslip.io";
process.env.NGINX_INSTANCE_LISTEN = process.env.NGINX_INSTANCE_LISTEN || "80";
const { renderRoutes } = await import("../server/nginx-routes.mjs");
process.stdout.write(renderRoutes([["again", 3100], ["26", 3101], ["chanmian", 3102]]));
