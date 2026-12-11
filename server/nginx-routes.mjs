// 生成 nginx 的「子域名 → 某个实例端口」路由表，并让 nginx 重载。
//
// 为什么需要它（这是"手机打开工作台白屏"的正解）：
//   dsh 实例的端口是动态的（3100-3199），nginx 静态配置跟不上；
//   而暴露一整段非标端口又要求「云安全组 + 服务器 DNAT」两处都配对，
//   且**有些手机网络会拦非 80/443 端口** —— 于是部分手机必然白屏。
//
// 做法：平台起/停实例后，把当前「账号子域 → 端口」写成一个 map + 一个 server 块，
//       用 80 端口按子域名转发到 127.0.0.1:<port>。这样对外只开一个标准端口。
//
// 环境变量：
//   PLATFORM_SUBDOMAIN_SUFFIX   子域后缀（如 43.128.43.12.sslip.io）；不设 = 不启用，退回旧的 IP:端口
//   NGINX_ROUTES_FILE           生成的路由表文件路径（被 nginx include）
//   NGINX_RELOAD_CMD            重载命令（如 "sudo /usr/sbin/nginx -s reload"）
//   NGINX_INSTANCE_LISTEN       路由 server 块监听的端口（生产 80，本地开发 8080）
//
// ⚠️ 本文件只生成工作台子域那张表（/opt/ai-platform/nginx/instances.d/instances.conf）。
//    主站 80 口那份（/etc/nginx/conf.d/ai-platform.conf）是**手改**的 —— /p/、/w/、/g/ 这些 location
//    都不在这里。产物在 /opt/ai-platform/nginx/ 下，谁也不许整目录覆盖它（一覆盖，子域路由全断）。
import fs from "node:fs";
import path from "node:path";
import { exec } from "node:child_process";
import http from "node:http";

const SUFFIX = (process.env.PLATFORM_SUBDOMAIN_SUFFIX ?? "").trim().replace(/^\.+/, "");
const ROUTES_FILE = process.env.NGINX_ROUTES_FILE ?? "";
const RELOAD_CMD = process.env.NGINX_RELOAD_CMD ?? "";
const LISTEN_PORT = process.env.NGINX_INSTANCE_LISTEN ?? "80";
// 未登录时把人送回哪儿：平台主页（本机开发在 :8080，生产在 80）
const MAIN_URL = "http://" + SUFFIX + (LISTEN_PORT && LISTEN_PORT !== "80" ? ":" + LISTEN_PORT : "") + "/";

/** 是否启用了"子域名 + 单端口"模式 */
export const subdomainEnabled = Boolean(SUFFIX);

// ── 工作台实时通道的压缩中转（灰度）──
// 为什么：dsh 的 /api/remote.mux 不压缩，打开一次工作台要原样搬 1.6-2.3MB 会话历史过跨境线路。
// 名单里的账号把这条通道指向本机的压缩中转（server/ws-compress.mjs + PLATFORM_WS_COMPRESS=1）。
// 名单为空 = 一个字都不变（所有人走原路）。
const WS_COMPRESS_PORT = process.env.PLATFORM_WS_COMPRESS_PORT ?? "9003";
const WS_COMPRESS_USERS = String(process.env.PLATFORM_WS_COMPRESS_USERS ?? "")
  .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

/**
 * 某账号的工作台子域名（统一小写 —— nginx 的 $host 是小写的）。
 *
 * 为什么前面要固定加一个 "u"：sslip.io 是"从域名里挑出第一段点分四数字当 IP"。
 * 若账号本身是纯数字（有人就叫 "26"），拼出来的 26.43.128.43.12.sslip.io
 * 会被解析成 26.43.128.43 —— 一台不相干的机器，工作台永远打不开（2026-09-25 实锤）。
 * 加一个字母前缀，"第一段点分数字"就必定落在真 IP 上：u26.43.128.43.12.sslip.io → 43.128.43.12。
 */
export function subdomainOf(username) {
  return "u" + String(username).toLowerCase() + "." + SUFFIX;
}

/** 不带前缀的老地址：只为了已经开着页面的同学不中断，纯数字账号用它仍然是坏的 */
export function legacySubdomainOf(username) {
  return String(username).toLowerCase() + "." + SUFFIX;
}

/** 把域名里的点转义，供 nginx 的正则 server_name 使用 */
function escDots(s) { return s.replace(/\./g, "\\."); }

/** 渲染路由表文件内容（纯函数，方便单测）*/
export function renderRoutes(entries) {
  const lines = [
    "# 由平台自动生成（server/nginx-routes.mjs）—— 手改会被下一次起实例覆盖",
    "map $http_upgrade $connection_upgrade { default upgrade; '' close; }",
    "map $host $instance_port {",
    "    default 0;",
  ];
  for (const [username, port] of entries) {
    lines.push('    "' + subdomainOf(username) + '" ' + port + ";");
    const legacy = legacySubdomainOf(username);
    if (legacy !== subdomainOf(username)) lines.push('    "' + legacy + '" ' + port + ";   # 老地址兼容");
  }
  lines.push("}", "");
  // 压缩中转：哪些子域名的实时通道要拐到本机中转（不在名单里的 host 命中 default ""，走原路）
  // 名单里写 "*" = 所有人都走（2026-09-26 夜：他确认后全量开）
  if (WS_COMPRESS_USERS.includes("*")) {
    lines.push("map $host $mux_compress_target {");
    lines.push('    default "127.0.0.1:' + WS_COMPRESS_PORT + '";');
    lines.push("}", "");
  } else if (WS_COMPRESS_USERS.length) {
    lines.push("map $host $mux_compress_target {");
    lines.push('    default "";');
    for (const username of WS_COMPRESS_USERS) {
      lines.push('    "' + subdomainOf(username) + '" "127.0.0.1:' + WS_COMPRESS_PORT + '";');
      const legacy = legacySubdomainOf(username);
      if (legacy !== subdomainOf(username)) lines.push('    "' + legacy + '" "127.0.0.1:' + WS_COMPRESS_PORT + '";   # 老地址兼容');
    }
    lines.push("}", "");
  }
  lines.push("server {");
  lines.push("    listen " + LISTEN_PORT + ";");
  lines.push("    listen [::]:" + LISTEN_PORT + ";");
  lines.push("    server_name ~^(?<iuser>[a-z0-9_]+)\\." + escDots(SUFFIX) + "$;");
  lines.push("    if ($instance_port = 0) { return 404; }");   // 该账号没在跑 → 明确 404
  // 请求体上限：nginx 默认只有 **1m**，工作台里"把文件丢给 AI"超过 1MB 就 413
  //（2026-09-26 实锤：学生传 5.1MB 的 exe，连点三次全 413，而平台主页那边 30m 是好的 —— 
  //  这个 server 块是独立的一份配置，主页设了不等于这里也设了）。
  // 值和平台主页的 client_max_body_size 保持一致；再大也没意义：实例内存上限 768M。
  lines.push("    client_max_body_size 30m;");
  // 鉴权门：没登录平台的人，访问任何工作台子域都先去登录页（不能直接打开）
  lines.push("    location = /__platform_auth {");
  lines.push("        internal;");
  lines.push("        proxy_pass http://127.0.0.1:9000/api/auth;");
  lines.push("        proxy_pass_request_body off;");
  lines.push('        proxy_set_header Content-Length "";');
  lines.push("        proxy_set_header Cookie  $http_cookie;");
  lines.push("        proxy_set_header Host    $http_host;");
  lines.push("    }");
  lines.push("    error_page 401 = @platform_login;");
  lines.push("    location @platform_login { return 302 " + MAIN_URL + "; }");
  // ── 平台文档的兜底跳转（2026-10-05）──────────────────────────────
  // 为什么：助教要读的平台文档在**平台站点**上（/docs.html），而工作台跑在 u<账号>.<suffix>；
  //   这个 server 块里没有平台 web 根（只有 `location /` → dsh），于是 `/docs.html` 落到 dsh 上变 404。
  //   用户实报：「平台文档 /docs.html 现在 404 了」。说明书（platform-agents v18）已改成写完整地址，
  //   这一条兜住"助教/学生照旧只写相对路径"的情况。用 `=` 精确匹配，免得误伤 dsh 自己的路由。
  //   （不带 fragment：浏览器跳转时会自己把原锚点 #chat/#tools 带过去。）
  lines.push("    location = /docs.html { return 302 " + MAIN_URL + "docs.html; }");
  // 工作台实时通道：名单里的账号拐到本机压缩中转（浏览器那段开 permessage-deflate，实测省 3-4 倍）
  if (WS_COMPRESS_USERS.length) {
    lines.push("    # 工作台实时通道：名单里的账号走本机压缩中转（dsh 自己没开 ws 压缩，跨境搬 1.6-2.3MB 太久）");
    lines.push("    location = /api/remote.mux {");
    lines.push("        auth_request /__platform_auth;");
    lines.push('        set $mux_target "127.0.0.1:$instance_port";');
    lines.push('        if ($mux_compress_target != "") { set $mux_target $mux_compress_target; }');
    lines.push("        proxy_pass http://$mux_target;");
    lines.push("        proxy_http_version 1.1;");
    lines.push("        proxy_set_header Host              $http_host;");
    lines.push("        proxy_set_header X-Real-IP         $remote_addr;");
    lines.push("        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;");
    lines.push("        proxy_set_header X-Forwarded-Proto $scheme;");
    lines.push("        proxy_set_header Upgrade           $http_upgrade;");
    lines.push("        proxy_set_header Connection        $connection_upgrade;");
    lines.push("        proxy_set_header X-Instance-Port   $instance_port;");   // 中转靠它找上游工作台
    lines.push("        proxy_read_timeout 3600s;");
    lines.push("        proxy_buffering off;");
    lines.push("    }");
  }
  lines.push("    location / {");
  lines.push("        auth_request /__platform_auth;");
  lines.push("        proxy_pass http://127.0.0.1:$instance_port;");
  lines.push("        proxy_http_version 1.1;");
  // 关键：Host 保持访问者用的真实子域名。dsh 的登录 cookie 按 authority 签名，
  // 且 /api 有 Host/Origin 栅栏 —— 原样透传才能让 cookie 与 Origin 校验同时成立。
  // （实例启动时用 --trusted-host 把这个子域名加进信任列表。）
  lines.push("        proxy_set_header Host              $http_host;");
  lines.push("        proxy_set_header X-Real-IP         $remote_addr;");
  lines.push("        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;");
  lines.push("        proxy_set_header X-Forwarded-Proto $scheme;");
  lines.push("        proxy_set_header Upgrade           $http_upgrade;");
  lines.push("        proxy_set_header Connection        $connection_upgrade;");
  lines.push("        proxy_read_timeout 3600s;");   // 长任务 / WebSocket 别被掐
  lines.push("        proxy_buffering off;");        // 流式输出不攒批
  lines.push("    }");
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

/** 重载 nginx（失败只记日志，不影响平台本身）*/
function reloadNginx() {
  if (!RELOAD_CMD) return;
  exec(RELOAD_CMD, (err, _stdout, stderr) => {
    if (err) console.error("[routes] nginx 重载失败:", (stderr || err.message).trim());
    else console.log("[routes] nginx 已重载");
  });
}

/**
 * 把当前在跑的实例同步进路由表。
 * @param {Map<string,{port:number}>|Array<[string,number]>} running
 * @returns {{ok:boolean, changed?:boolean, error?:string, reason?:string}}
 */
/**
 * 等这台实例的子域路由**真的能服务**了再返回（最多等 timeoutMs）。
 *
 * 为什么必须等：`syncRoutes()` 里的 nginx 重载是**异步**的（exec 不 await），
 * 而平台在重载落地之前就把工作台地址交给了浏览器 —— 学生点开的那一瞬间命中的是旧配置
 * （map 里没这台 → `return 404`），表现就是"打不开，刷新一下又好了"（2026-09-26 现场排障复现）。
 * 所以：**把地址交出去之前，先自己确认这条路由通了**。
 *
 * 注意用 node:http 而不是 fetch：undici 会忽略我们设的 Host 头，
 * 那样测的就是平台首页而不是子域（这个坑当天的排障脚本刚踩过）。
 */
export async function waitRouteReady(username, { timeoutMs = 4000, intervalMs = 150 } = {}) {
  if (!subdomainEnabled) return { ok: true, reason: "非子域模式" };
  const host = subdomainOf(username);
  const port = LISTEN_PORT === "80" ? 80 : Number(LISTEN_PORT);
  const t0 = Date.now();
  let last = "";
  const probe = () => new Promise((res) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/", method: "GET", headers: { Host: host } }, (r) => {
      r.resume();
      res(r.statusCode ?? 0);
    });
    req.on("error", (e) => res(-1));
    req.setTimeout(2000, () => { try { req.destroy(); } catch {} res(-2); });
    req.end();
  });
  while (Date.now() - t0 < timeoutMs) {
    const code = await probe();
    last = code > 0 ? String(code) : "连不上(" + code + ")";
    if (code > 0 && code !== 404) return { ok: true, status: code, ms: Date.now() - t0 };
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  // 等不到也不能把学生永远卡住：日志留痕，照旧把地址给他（他刷新一下就好）
  console.warn("[routes] " + timeoutMs + "ms 内这条子域路由还没生效：" + host + "（最后 " + last + "）");
  return { ok: false, status: last, ms: Date.now() - t0 };
}

export function syncRoutes(running) {
  if (!subdomainEnabled || !ROUTES_FILE) return { ok: false, reason: "未启用子域名路由" };
  const entries = running instanceof Map ? [...running].map(([u, i]) => [u, i.port]) : running;
  try {
    const next = renderRoutes(entries);
    let cur = "";
    try { cur = fs.readFileSync(ROUTES_FILE, "utf8"); } catch {}
    if (cur === next) return { ok: true, changed: false };   // 没变就别重载
    fs.mkdirSync(path.dirname(ROUTES_FILE), { recursive: true });
    // 先写临时文件再改名：避免 nginx 在重载瞬间读到写了一半的文件
    const tmp = ROUTES_FILE + ".tmp";
    fs.writeFileSync(tmp, next);
    fs.renameSync(tmp, ROUTES_FILE);
    reloadNginx();
    return { ok: true, changed: true };
  } catch (e) {
    console.error("[routes] 生成路由表失败:", e.message);
    return { ok: false, error: e.message };
  }
}
