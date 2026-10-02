// 平台后端（第一版）：会话列表 + 触发 AI 分析 + 返回复盘报告。
// 零依赖：只用 node 原生 http + fetch。
//
// 链路：前端点击 -> POST /api/analyze -> 后台解压+压缩+调模型 -> 写 data/derived/*.recap.md
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeFrames, parseEvents } from "../tools/dsh-session-export.mjs";
import { ensureSecret, loadUsers, saveUsers, findUser, nameTaken, verifyPassword, signSession, verifySession, publicUser, hashPassword } from "./auth.mjs";
import { consumeInvite, loadInvites, saveInvites, newCode, findInvite } from "./invites.mjs";
import { applyUserModel, clearUserModel, readUserModel, publicProviders, applyPoolModel, readPoolModel, ensureReasoningEffort } from "./mymodel.mjs";
import { startLlmGateway, quotaView, loadPool } from "./llm-gateway.mjs";
// 管理员的「额度管理」（按账号临时加量 + 全平台额度总表）—— 见 server/quota-admin.mjs 顶部说明
import { quotaBoard, addBonus, clearQuota, setUnlimited } from "./quota-admin.mjs";
import { poolView } from "./pool-view.mjs";
// 「测试线路」：管理员在模型池页面点一下，拿真钥匙发一个极小真请求 —— 见 server/pool-test.mjs
import { probeChannel, writeTestResult, readTestResults } from "./pool-test.mjs";
import { summarize as usSummarize, readUserLedger as usRead, allUsersWithUsage as usAllUsers } from "./usage-stats.mjs";
import { groupProjects } from "./projects.mjs";
import { collectEntries, buildZip, contentDisposition, zipName, safeZipBase, MAX_TOTAL } from "./workspace-download.mjs";
import { start as startInstance, stop as stopInstance, isAlive, adoptOrReap, reapOrphans, forgetInstance, refreshDockerAlive, containerAlive, runnerInfo, runnerFor, ensureBridges, INSTANCES_ROOT, paths as instancePaths } from "./instances.mjs";
import { syncRoutes, waitRouteReady, subdomainEnabled, subdomainOf, legacySubdomainOf } from "./nginx-routes.mjs";
import { createCommunity } from "./community.mjs";
// 平台内 Git（社团协作）：裸仓 + 智能 HTTP + 只读 REST —— 见 server/git-host.mjs / doc/多人协作-Git-方案.md
import { serveGitHttp, handleGitApi } from "./git-host.mjs";
// 每人一份的消息通知（项目邀请等）—— 见 server/notify.mjs
import { handleNotifyApi } from "./notify.mjs";
import { issueToken, revokeToken, userFromToken } from "./platform-token.mjs";
// 工作台 AI 的钥匙永远是"学生本人"，不是管理员 —— 见模块开头
import { scopeToStudent } from "./token-scope.mjs";
import { startWsCompress } from "./ws-compress.mjs";

// 正在运行的实例（内存表：账号 → {pid, port, token, url}）
const running = new Map();

// 平台启动时：**先认领还在跑的工作台，认不了才回收** —— 这样发版重启不会把正在用的同学踢下线。
// 认领回来的实例也要立刻写回 nginx 路由表，同学的页面才能马上接上。
{
  const { adopted, killed } = await adoptOrReap();
  for (const rec of adopted) {
    running.set(rec.username, { username: rec.username, pid: rec.pid, port: rec.port, token: rec.token,
      startedAt: rec.startedAt, runner: rec.runner, container: rec.container });
  }
  if (adopted.length) console.log("[instances] 认领了还在跑的工作台:", adopted.map((r) => r.username).join(", "));
  // 认领回来的容器**不会走 startDocker**，所以要在这里把网桥补上：
  // 否则容器里的 AI 连不到平台接口（工具全废）和模型网关（池子全废）。
  for (const r of adopted) {
    if (r.runner === "docker" && r.container) ensureBridges(r.username).catch(() => {});
  }
  if (killed.length) console.log("[instances] 已回收上次遗留的实例:", killed.join(", "));
}
syncRoutes(running);   // 启动即生成一份 nginx 路由表（非子域模式是 no-op）
import { groupTurns, render, buildPrompt } from "../tools/dsh-session-recap.mjs";
import { buildProfilePrompt } from "../tools/dsh-profile.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SESSIONS_ROOT = path.join(os.homedir(), ".dsh", "sessions");   // 仅兜底/兼容
/**
 * 某账号的会话目录 = 它自己那台实例的 dsh-home 里。
 * 不能用平台自己家的 ~/.dsh/sessions —— 多账号下那会串号，而且服务器上它是 root 权限读不到。
 */
function sessionsRootOf(user) {
  const name = typeof user === "string" ? user : user?.username;
  return name ? path.join(INSTANCES_ROOT, name, "dsh-home", "sessions") : SESSIONS_ROOT;
}
const RECAP_DIR = path.join(ROOT, "data", "derived");
const FEEDBACK_FILE = path.join(ROOT, "data", "platform", "feedback.json");
function readFeedback() { try { return JSON.parse(fs.readFileSync(FEEDBACK_FILE, "utf8")); } catch { return []; } }
function writeFeedback(list) {
  fs.mkdirSync(path.dirname(FEEDBACK_FILE), { recursive: true });
  fs.writeFileSync(FEEDBACK_FILE, JSON.stringify(list.slice(0, 500), null, 2));
}
/**
 * 新反馈"直接发给管理员"：配了 webhook 就立刻 POST 过去（企业微信机器人 / 飞书 / Server酱 …都吃 JSON）。
 * 地址放 `data/platform/feedback-hook.json`（{"url": "...", "headers": {...}}）或环境变量 FEEDBACK_WEBHOOK。
 * 三条规矩：① 没配就什么都不做；② 推送失败只记一行日志，**绝不能**影响学生提交反馈本身；
 * ③ 给 webhook 的 body 同时带 `text`（现成一句话，直接能发群）和原始字段（想接自己的服务也够用）。
 */
function feedbackHook() {
  if (process.env.FEEDBACK_WEBHOOK) return { url: process.env.FEEDBACK_WEBHOOK };
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "platform", "feedback-hook.json"), "utf8")); }
  catch { return null; }
}
function pushFeedbackHook(item) {
  const hook = feedbackHook();
  if (!hook?.url) return;
  let u; try { u = new URL(hook.url); } catch { console.log("[feedback] webhook 地址不是合法 URL，跳过"); return; }
  const body = JSON.stringify({
    text: "【平台反馈】" + (item.name ?? item.user) + (item.page ? " @" + item.page : "") + "\n" + item.text +
      "\n\nid: " + item.id,
    ...item,
  });
  const mod = u.protocol === "https:" ? https : http;
  try {
    const req = mod.request({
      method: "POST", hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80),
      path: u.pathname + u.search,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...(hook.headers ?? {}) },
    }, (r) => { r.resume(); });
    req.on("error", (e) => console.log("[feedback] webhook 推失败（收件不受影响）:", String(e.message ?? e).slice(0, 120)));
    req.setTimeout(5000, () => req.destroy());
    req.end(body);
  } catch (e) { console.log("[feedback] webhook 异常（收件不受影响）:", String(e.message ?? e).slice(0, 120)); }
}
const HTML_SHIM = "<scr" + "ipt>(function(){var ok=true;try{window.localStorage.getItem('__t')}catch(e){ok=false}" +
  "if(ok)return;var mk=function(){var s={};return{getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null}," +
  "setItem:function(k,v){s[String(k)]=String(v)},removeItem:function(k){delete s[String(k)]},clear:function(){s={}}," +
  "key:function(i){var ks=Object.keys(s);return i<ks.length?ks[i]:null},get length(){return Object.keys(s).length}}};" +
  "try{Object.defineProperty(window,'localStorage',{value:mk(),configurable:true})}catch(e2){}" +
  "try{Object.defineProperty(window,'sessionStorage',{value:mk(),configurable:true})}catch(e3){}})();</scr" + "ipt>";

// 预览的 iframe 是沙箱（不给 allow-same-origin），学生作品里一句 localStorage 就会抛未捕获异常、
// 后面的脚本全不执行（按钮点了没反应）。这里注入一个内存版垫片，安全模型不变。
function injectStorageShim(html) {
  const m = html.match(/<head[^>]*>/i);
  if (m) return html.slice(0, m.index + m[0].length) + HTML_SHIM + html.slice(m.index + m[0].length);
  const d = html.match(/<!doctype[^>]*>/i);
  if (d) return html.slice(0, d.index + d[0].length) + HTML_SHIM + html.slice(d.index + d[0].length);
  return HTML_SHIM + html;
}
const PORT = Number(process.env.PORT ?? 9000);
const USERS_FILE = path.join(ROOT, "data", "platform", "users.json");
const INVITES_FILE = path.join(ROOT, "data", "platform", "invites.json");
const SECRET = ensureSecret(path.join(ROOT, "data", "platform", "secret.key"));
const SESSION_COOKIE = "platform_session";
const SESSION_MS = 7 * 24 * 3600 * 1000;

// ── 配额与对外地址（2026-09-19 新增）──────────────────────────────
// 内存是唯一的硬约束：4GB ≈ 4 个实例。满了就明确拒绝，绝不让机器 OOM 把所有人拖挂。
const MAX_INSTANCES = Number(process.env.MAX_INSTANCES ?? 4);
// 闲置多久回收实例（分钟）。按"文件最后被改动的时间"判定 —— 实例流量走 nginx
// 子域名直连，不经过平台，所以不能用平台 API 心跳来判活跃。
const IDLE_MINUTES = Number(process.env.IDLE_MINUTES ?? 20);
/** 少数账号延长保活："again:120,foo:60"（分钟）。为什么要这个开关（2026-09-26）：
 *  工作台闲置会被回收，下次打开要**重新启动**（实测约 10 秒）—— 频繁打开的人会觉得"每次都好慢"。
 *  但也不能把所有账号都留着：一个实例常驻约 200-500MB 内存，机器只有 3.7GB。 */
const KEEP_WARM = (() => {
  const m = new Map();
  for (const part of String(process.env.PLATFORM_KEEP_WARM ?? "").split(",")) {
    const [u, n] = part.split(":").map((x) => String(x ?? "").trim());
    if (u && Number(n) > 0) m.set(u, Number(n));
  }
  return m;
})();
const idleMinutesFor = (username) => KEEP_WARM.get(username) ?? IDLE_MINUTES;

// ── 模型池（所有学生都走它）：见 doc/模型通道与额度.md §19 ──
//
// ⚠️ 口径在 2026-10-02 翻了个面（他定的）：
//   「现在模型池的对象就是所有学生，API 接口也是所有学生。所有用这个平台的，
//     **除了我限定的人之外，所有模型使用全部走平台自带的模型池**。」
//
// 所以现在是**默认全员接管，名单只用来"豁免"** —— 和原来的"名单内才接管"正好相反。
// 为什么要翻：平台只给名单内的人写池子配置时，名单外的人工作台里还是 **dsh 自带的直连
// DeepSeek 路线**，走的是**同一把钥匙**却**不过网关** —— 于是不记账、没额度，花出去的钱平台看不见。
// 原话那句"除了我限定的人之外"正好就是现在要的语义：**例外由名单里的人承担**。
const LLM_PORT = Number(process.env.PLATFORM_LLM_PORT ?? 9002);
/** 豁免名单：这些人**不**被平台接管（默认空 = 全员接管）。写成 again 就是"只有他自己例外"。 */
const POOL_EXEMPT_USERS = String(process.env.PLATFORM_LLM_POOL_EXEMPT ?? "").split(",").map((x) => x.trim()).filter(Boolean);
/** 反选名单（应急用）：**只**让名单里的人走池子 —— 发版出问题时按名单灰度，不用改代码。
 *  平时留空。两个名单同时存在时，反选名单优先（"只让谁用"比"不让谁用"更强）。 */
const POOL_ONLY_USERS = String(process.env.PLATFORM_LLM_POOL_USERS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
/** 这个人要不要被平台接管模型（默认：所有人都要，除了豁免名单里的人）。 */
const poolManagedFor = (username) =>
  POOL_ONLY_USERS.length ? POOL_ONLY_USERS.includes(username) : !POOL_EXEMPT_USERS.includes(username);
/** 容器里连宿主要走网桥网关（见 instances.mjs 的 ensureApiBridge）；native 直接连本机 */
function poolBaseURL(username) {
  const host = runnerFor(username) === "docker" ? "host.docker.internal" : "127.0.0.1";
  return "http://" + host + ":" + LLM_PORT + "/v1";
}
/** 这台实例的平台钥匙（网关用它认人，和 /api 是同一把）*/
function platformKeyOf(username) {
  try { return fs.readFileSync(path.join(instancePaths(username).dshHome, "platform.token"), "utf8").trim(); } catch { return ""; }
}
// 公网 IP：dsh 的 /api 信任栅栏需要（旧模式 IP:端口 仍要能访问）
const PUBLIC_IP = process.env.PLATFORM_PUBLIC_IP ?? "";
const SUBDOMAIN_SUFFIX = process.env.PLATFORM_SUBDOMAIN_SUFFIX ?? "";
// 登录态 cookie 要覆盖「平台主页 + 所有工作台子域」，否则子域收不到 cookie，
// 就没办法在子域上判断"这个人登录了没有"（每个工作台是一台独立实例，它不认识平台账号）。
// 只放到自己这一段域（如 .43.128.43.12.sslip.io），不碰公共的 sslip.io。
const COOKIE_DOMAIN = SUBDOMAIN_SUFFIX ? "; Domain=." + SUBDOMAIN_SUFFIX : "";

/** 清掉内存表里已经死掉的实例，返回活着的表 */
function aliveRunning() {
  for (const [u, inst] of [...running]) {
    if (!isAlive(inst)) { running.delete(u); forgetInstance(u); }
  }
  return running;
}

/** 从请求 Host 拆出 host / port */
function hostPort(req) {
  const raw = String(req.headers.host ?? "127.0.0.1");
  const i = raw.lastIndexOf(":");
  if (i > 0 && /^\d+$/.test(raw.slice(i + 1))) return { host: raw.slice(0, i), port: raw.slice(i + 1) };
  return { host: raw, port: "" };
}

/**
 * 实例对外的基址（不含路径）。
 * 子域模式：访问者用的是 <suffix>（如 43.128.43.12.sslip.io）→ 返回 <账号>.<suffix>
 * 旧模式：访问者用的是裸 IP → 返回 <该IP>:<实例端口>（保持原行为，作兜底）
 */
function instanceOrigin(req, username, port) {
  const { host, port: reqPort } = hostPort(req);
  if (SUBDOMAIN_SUFFIX && (host === SUBDOMAIN_SUFFIX || host.endsWith("." + SUBDOMAIN_SUFFIX))) {
    const p = reqPort && reqPort !== "80" ? ":" + reqPort : "";
    return "http://" + subdomainOf(username) + p;
  }
  return "http://" + host + ":" + port;
}

/** 启动实例时要交给 dsh 的信任主机（Host/Origin 栅栏）*/
function trustedHostsFor(req, username) {
  const out = [];
  if (SUBDOMAIN_SUFFIX) {
    out.push(subdomainOf(username));        // 带 u 前缀（现在对外发的地址）
    out.push(legacySubdomainOf(username));  // 老地址：老页面/老书签还能接着用
  }
  if (PUBLIC_IP) out.push(PUBLIC_IP);
  const { host } = hostPort(req);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) out.push(host);
  return [...new Set(out)];
}

/** 某账号工作区/会话里最后一次文件改动时间（判闲置）*/
function lastActivityAt(username) {
  const { dshHome, workspace } = instancePaths(username);
  let newest = 0;
  const visit = (dir, depth) => {
    if (depth < 0) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      if (e.isDirectory()) visit(full, depth - 1);
    }
  };
  visit(path.join(dshHome, "sessions"), 3);
  visit(workspace, 2);
  return newest;
}

/** 每分钟扫一遍：闲置太久就回收（工作区文件保留，下次点开约 5 秒回来）*/
async function sweepIdle() {
  const now = Date.now();
  let changed = false;
  // ⚠️ 判生死前必须**等**这次存活刷新落地（原来是 `refreshDockerAlive().catch()` 不等）：
  // 2026-09-26 夜我删旧镜像时 `docker ps` 瞬时变慢，存活表刷了个空 →
  // 下一轮巡检拿旧数据判死 → 把两台**正在用**的工作台 `docker rm -f` 了（学生当场断线）。
  // 判死不可逆，所以：① 等刷新；② 二审再刷一次，两次都说死才动手。
  await refreshDockerAlive().catch(() => {});
  for (const [u, inst] of [...running]) {
    if (!isAlive(inst)) {
      await refreshDockerAlive().catch(() => {});
      if (isAlive(inst)) { console.log("[instances] 巡检：一审说不活、二审还活着，放过:", u); continue; }
      // 判死也要**先收尸**：容器模式下如果只删记录不删容器，那个容器会一直占着内存和
      // 实例名额，直到下次平台重启才被清掉（2026-09-26 灰度实测：回收日志打了、容器还在）。
      // stop() 对不存在的容器是幂等的（docker rm -f 失败也不报错），所以这里无条件调一次。
      stopInstance(inst);
      running.delete(u); forgetInstance(u); changed = true; continue;
    }
    const last = Math.max(inst.startedAt ?? 0, lastActivityAt(u));
    if (now - last > idleMinutesFor(u) * 60000) {
      stopInstance(inst); running.delete(u); forgetInstance(u); changed = true;
      clearUserModel(instancePaths(u).dshHome);   // 闲置回收同样清掉自带模型的钥匙
      revokeToken(ROOT, u, instancePaths(u).dshHome);
      console.log("[instances] 闲置回收:", u, "(空闲约 " + Math.round((now - last) / 60000) + " 分钟)");
      continue;
    }
    // ── 「不开思考」自愈（2026-09-27 晚他报的：切模式后思考被悄悄打开）──
    // 平台只在开工作台那一刻写 `reasoningEffort: off`；学生在界面里切模式/点模型时，
    // dsh 会重写 agent-default-model 而**把这一行丢掉**（dsh-agent-default-model 的 saveSelection
    // 只在字段有值时才写）→ 思考全开，而界面上看不出来。所以每次巡检补一次，最多 60 秒自愈。
    // 只补"正在用池子"的工作台：学生自带模型的档位是他自己选的，不该被我们覆盖。
    try {
      const r = ensureReasoningEffort(instancePaths(u).dshHome);
      if (r.changed) console.log("[pool] " + u + " 的默认模型被界面改过（思考档位 " +
        (r.from ?? "缺") + "）→ 已补回 off" + (r.model ? "（model=" + r.model + "）" : ""));
    } catch (e) { console.error("[pool] 补思考档位失败（不影响用它）:", u, String(e?.message ?? e)); }
  }
  if (changed) syncRoutes(running);
}
setInterval(() => { sweepIdle().catch((e) => console.error("[instances] 巡检出错:", e?.message ?? e)); }, 60000).unref();
console.log("[instances] 闲置回收：" + IDLE_MINUTES + " 分钟" +
  (KEEP_WARM.size ? "；保活名单：" + [...KEEP_WARM].map(([u, n]) => u + "=" + n + " 分钟").join("、") : "（没有保活账号）"));

/** 会话文件里累计的 token 用量（按 mtime 缓存，只重解析变过的文件）*/
const usageCache = new Map();
function sessionUsage(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const hit = usageCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit;
  // 口径（2026-09-26 实测修正）：一条 usage 里有五个字段
  //   inputTokens / outputTokens / cacheReadTokens（缓存读取，通常是大头）/ totalTokens / reasoningTokens
  //   totalTokens 正好 = input + output + cacheRead
  // 工作台界面上显示的是 totalTokens；平台原来只加 input+output → 比界面小几十倍（学生报"更新不对"的真因）
  let inTok = 0, outTok = 0, totTok = 0, cacheTok = 0;
  try {
    const { events } = parseEvents(decodeFrames(fs.readFileSync(file)));
    for (const e of events) {
      if (e.type !== "assistant/message") continue;
      const u = e.data?.usage;
      if (!u) continue;
      const i = u.inputTokens ?? 0, o = u.outputTokens ?? 0, c = u.cacheReadTokens ?? 0;
      inTok += i; outTok += o; cacheTok += c;
      totTok += u.totalTokens ?? (i + o + c);
    }
  } catch { return null; }
  // 四个数都要放进缓存记录里 —— 少放一个，usageOf 那边 u.total/u.cached 就永远是 undefined，
  // 于是又退回 in+out（这正是"改了却没生效"的原因：算了不返回 = 没算）
  const rec = { mtimeMs: st.mtimeMs, in: inTok, out: outTok, total: totTok, cached: cacheTok };
  usageCache.set(file, rec);
  return rec;
}

/** 某账号一共用了多少 token（给本人看，不打分不排名）*/
function usageOf(username) {
  const { dshHome } = instancePaths(username);
  let inTok = 0, outTok = 0, totTok = 0, cacheTok = 0, sessions = 0, asOf = 0;
  const walk = (dir, depth) => {
    if (depth < 0) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth - 1); continue; }
      if (!e.name.endsWith(".jsonl.zstd")) continue;
      const u = sessionUsage(full);
      if (u) {
        inTok += u.in; outTok += u.out;
        totTok += u.total ?? (u.in + u.out); cacheTok += u.cached ?? 0;
        // 0 消耗的空会话不算"聊过几次"（开一次工作台就会建一个 300B 的空会话）
        if (u.in + u.out > 0) sessions++;
        try { const m = fs.statSync(full).mtimeMs; if (m > asOf) asOf = m; } catch {}
      }
    }
  };
  walk(path.join(dshHome, "sessions"), 4);
  // asOf：这些数字是**快照** —— dsh 不是每条消息都立刻落盘，所以要说清"统计到什么时候"
  // 两个数都给，别让人再猜：
  //   total    —— 和工作台界面一致（含缓存读取，dsh 显示的就是它）
  //   billed   —— 真正"新算"的输入+输出（缓存读取通常便宜得多，所以区分开）
  return { total: totTok, billed: inTok + outTok, cached: cacheTok, in: inTok, out: outTok, sessions, asOf };
}


/** 从 cookie 解析当前登录用户（返回内部对象，含 passwordHash，别直接发出去）*/
function currentUser(req) {
  const raw = req.headers.cookie ?? "";
  const m = raw.match(new RegExp("(?:^|;\\s*)" + SESSION_COOKIE + "=([^;]+)"));
  if (!m) return null;
  const s = verifySession(decodeURIComponent(m[1]), SECRET);
  if (!s) return null;
  return findUser(loadUsers(USERS_FILE), s.u) ?? null;
}

/** 某账号的工作区目录（优先用账号里指定的，否则默认位置）*/
function workspaceDirOf(user) {
  const custom = user?.instance?.workspaceDir;
  return custom ? path.resolve(custom) : path.join(INSTANCES_ROOT, user.username, "workspace");
}

/** 列一层文件（不做深递归，够用且快）*/
function listFiles(dir, depth = 2, prefix = "") {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      out.push({ name: prefix + name + "/", dir: true, size: 0, mtime: st.mtimeMs });
      if (depth > 0) out.push(...listFiles(full, depth - 1, prefix + name + "/"));
    } else {
      out.push({ name: prefix + name, dir: false, size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => (a.dir === b.dir ? b.mtime - a.mtime : a.dir ? -1 : 1));
}

function readBody(req) {
  return new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
}
const LLM_URL = "https://api.deepseek.com/chat/completions";
const LLM_MODEL = process.env.LLM_MODEL ?? "deepseek-chat";

/** 从 dsh 凭据文件里取 key（只在内存里用，不落盘、不打日志）*/
function apiKey() {
  // 优先环境变量（systemd 的 /etc/ai-platform.env 里就有）；读不到再退回凭据文件
  if (process.env.DEEPSEEK_API_KEY) return String(process.env.DEEPSEEK_API_KEY).trim();
  const f = path.join(os.homedir(), ".dsh", ".credentials.yaml");
  const m = fs.readFileSync(f, "utf8").match(/DEEPSEEK_API_KEY:\s*(\S+)/);
  if (!m) throw new Error("找不到 DEEPSEEK_API_KEY");
  return m[1];
}

/** 只读文件开头几 KB，解出第一条事件（session 头），拿到真实 cwd 与创建时间 */
function readHead(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const first = decodeFrames(buf.subarray(0, n)).split("\n")[0];
    return JSON.parse(first);
  } catch { return null; }
}

/** 列出某个会话目录下的所有会话（目录读不了 = 当作没有，不要 500）*/
function listSessions(root) {
  const out = [];
  let projects = [];
  try { projects = fs.readdirSync(root); } catch { return out; }
  for (const proj of projects) {
    const projDir = path.join(root, proj);
    let isDir = false; try { isDir = fs.statSync(projDir).isDirectory(); } catch {}
    if (!isDir) continue;
    let sessions = [];
    try { sessions = fs.readdirSync(projDir); } catch { continue; }
    for (const sess of sessions) {
      const sessDir = path.join(projDir, sess);
      let sIsDir = false; try { sIsDir = fs.statSync(sessDir).isDirectory(); } catch {}
      if (!sIsDir) continue;
      let file = null;
      try { file = fs.readdirSync(sessDir).find((f) => f.endsWith(".jsonl.zstd")); } catch { continue; }
      if (!file) continue;
      const full = path.join(sessDir, file);
      const st = fs.statSync(full);
      const head = readHead(full);
      const cwd = head?.cwd ?? proj;
      out.push({
        id: proj + "/" + sess,
        project: path.basename(cwd) || cwd,
        cwd,
        session: sess,
        bytes: st.size,
        mtime: st.mtimeMs,
        report: fs.existsSync(path.join(RECAP_DIR, sess + ".recap.md")),
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function resolveSession(key, root) {
  // 防路径穿越：只允许出现在 listSessions 结果里的 key
  const hit = listSessions(root).find((s) => s.id === key);
  if (!hit) throw new Error("未知会话: " + key);
  const dir = path.join(root, key);
  const file = fs.readdirSync(dir).find((f) => f.endsWith(".jsonl.zstd"));
  return { file: path.join(dir, file), meta: hit };
}

async function callLLM(prompt, system) {
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + apiKey() },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: "system", content: system ?? "你是一个严谨的协作过程复盘助手。只依据给定骨架，不编造。" },
        { role: "user", content: prompt },
      ],
      temperature: 0.3,
      max_tokens: 7000,   // 报告要覆盖整条时间线；4000 时模型会只讲开头、丢掉最近的（实测）
    }),
  });
  if (!res.ok) throw new Error("模型返回 " + res.status + ": " + (await res.text()).slice(0, 300));
  const j = await res.json();
  return j.choices?.[0]?.message?.content ?? "(模型没有返回内容)";
}

// 任务表：前端靠轮询拿进度
const jobs = new Map();
let jobSeq = 0;

async function runAnalyze(key, root) {
  const { file, meta } = resolveSession(key, root);
  const job = jobs.get(key);
  const raw = fs.readFileSync(file);
  job.progress = "解压会话（" + (raw.length / 1024 / 1024).toFixed(1) + "MB）";
  const { events } = parseEvents(decodeFrames(raw));
  job.progress = "压缩骨架（" + events.length + " 个事件）";
  const { turns, stats } = groupTurns(events);
  const ctx = render(turns, stats, 60000);
  job.progress = "AI 分析中（骨架 " + (ctx.chars / 1024).toFixed(0) + "KB）";
  const report = await callLLM(buildPrompt(ctx.text, stats),
    "你是一位带零基础学生入门 AI 的教练。整篇复盘的主语是「这位学生」，AI 的动作只作为「学生的指令产生了什么结果」的证据。只依据给定记录下结论，不编造、不打分。");
  fs.mkdirSync(RECAP_DIR, { recursive: true });
  fs.writeFileSync(path.join(RECAP_DIR, meta.session + ".recap.md"), report);
  job.status = "done";
  job.progress = "完成";
  job.report = report;
}


/** 跨多次协作，画一张 AI 协作能力画像（不打分不排名，只给特征 + 证据）*/
async function runProfile(username, workspaceDir) {
  const job = jobs.get("profile:" + username);
  const root = sessionsRootOf(username);
  let list = listSessions(root).filter((s) => s.bytes > 50 * 1024);   // 太小的空会话不进画像
  // 多账号时只看自己目录下的记录，避免串号；筛不出就退回全部（单机场景）
  const scoped = workspaceDir ? list.filter((s) => s.cwd && s.cwd.startsWith(workspaceDir)) : [];
  if (scoped.length) list = scoped;
  const picked = list.slice(0, 8).reverse();   // 最近 8 次，按时间从早到晚
  if (!picked.length) throw new Error("还没有可以分析的记录 —— 先去工作台做点东西");
  job.progress = "读取 " + picked.length + " 次记录";
  const items = [];
  for (let i = 0; i < picked.length; i++) {
    const s = picked[i];
    const { file, meta } = resolveSession(s.id, root);
    const raw = fs.readFileSync(file);
    const { events } = parseEvents(decodeFrames(raw));
    const { turns, stats } = groupTurns(events);
    const ctx = render(turns, stats, 8000);   // 8 次合计控制在 6 万字符内
    const d = new Date(s.mtime);
    const title = String(stats.title || meta.project || "一次协作").slice(0, 30);
    items.push({ label: (d.getMonth() + 1) + "月" + d.getDate() + "日 · " + title, context: ctx.text });
    job.progress = "整理第 " + (i + 1) + "/" + picked.length + " 次";
  }
  job.progress = "AI 正在画画像（共 " + items.length + " 次记录）";
  const md = await callLLM(buildProfilePrompt(items),
    "你是一位善于观察学生的老师。只依据给定记录下结论，每条结论都要有证据；不打分、不排名、不评等级。");
  fs.mkdirSync(RECAP_DIR, { recursive: true });
  fs.writeFileSync(path.join(RECAP_DIR, "profile-" + username + ".md"), md);
  job.status = "done"; job.progress = "完成"; job.report = md; job.at = Date.now();
}
function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(s);
}

/** 把 URL 里的相对路径钉回某账号的工作区内 —— 越界、隐藏文件一律拒绝（与 listFiles 的规矩一致）*/
function safeWorkspacePath(user, rel) {
  const base = workspaceDirOf(user);
  // 末尾斜杠要容忍：界面给"文件夹项目"的路径天生带 /（`项目名/`），
  // 以前 split 出末尾空段 → 被判成"路径不合法" → 文件夹永远发不出去（2026-09-26 修）
  const segs = String(rel ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (!segs.length || segs.some((s) => s.startsWith("."))) return null;
  const full = path.resolve(base, segs.join("/"));
  const back = path.relative(base, full);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) return null;
  // 软链接要再查一次：工作区里放个指向外部的链接，就能把别人的文件读出来
  let real, realBase;
  try { realBase = fs.realpathSync(base); } catch { return full; }
  try { real = fs.realpathSync(full); } catch { return full; }   // 不存在就原样返回，交给 stat 报 404
  const rback = path.relative(realBase, real);
  if (rback && (rback.startsWith("..") || path.isAbsolute(rback))) return null;
  return real;
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "avif", "svg"]);
const MAX_TEXT = 1024 * 1024;   // 超过 1MB 不往浏览器塞，只给下载

/** 按扩展名 + NUL 字节嗅探决定前端怎么渲染 */
function kindOfFile(full) {
  const ext = path.extname(full).slice(1).toLowerCase();
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (IMAGE_EXT.has(ext)) return "image";
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(full, "r");
    const buf = Buffer.alloc(8192);
    head = buf.subarray(0, fs.readSync(fd, buf, 0, 8192, 0));
    fs.closeSync(fd);
  } catch {}
  if (head.includes(0)) return "binary";
  return head.toString("utf8").includes("\uFFFD") ? "binary" : "text";
}

const MIME = { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", md: "text/markdown; charset=utf-8",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", ico: "image/x-icon", bmp: "image/bmp", avif: "image/avif",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
  mp4: "video/mp4", webm: "video/webm",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  wasm: "application/wasm", pdf: "application/pdf", zip: "application/zip" };

/** 工作台子域里的插件要跨源调平台接口：只回显「我们自己这段域」的 Origin */
function corsOriginFor(req) {
  const o = req.headers.origin;
  if (!o || !SUBDOMAIN_SUFFIX) return null;
  try {
    const h = new URL(o).hostname;
    if (h === SUBDOMAIN_SUFFIX || h.endsWith("." + SUBDOMAIN_SUFFIX)) return o;
  } catch {}
  return null;
}

// ── 社群（项目广场）：发布 / 版本 / 存档 / /p/<id> 都在这个模块里 ──
const community = createCommunity({
  root: ROOT,
  workspaceDirOf,
  injectStorageShim,
  safeWorkspacePath,
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  // 工作台 AI 手里的"平台钥匙"（Authorization: Bearer …）。惰性求值：静态文件那条路不必为它读盘。
  // 它**永远不代表管理员**（哪怕账号是管理员）——「平台的 AI 改不了平台本身」，见 server/token-scope.mjs。
  let _platformKey;
  const platformKey = () => (_platformKey === undefined ? (_platformKey = userFromToken(ROOT, req)) : _platformKey);
  try {
    // 跨源（工作台子域 → 平台主域）：同站不同源，必须显式允许，且要带 cookie
    const allowOrigin = corsOriginFor(req);
    if (allowOrigin) {
      res.setHeader("access-control-allow-origin", allowOrigin);
      res.setHeader("access-control-allow-credentials", "true");
      res.setHeader("vary", "Origin");
    }
    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      res.writeHead(204, {
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      });
      return res.end();
    }
    // ── 公开路由 ─────────────────────────────────────────────
    // 给 nginx 的 auth_request 用：登录了返回 200，没登录返回 401（nginx 据此跳登录页）
    if (url.pathname === "/api/auth") {
      const u = currentUser(req);
      return u ? json(res, 200, { ok: true, user: publicUser(u) }) : json(res, 401, { ok: false });
    }
    // 服务器现状（公开，登录页要显示；不暴露任何用户信息）
    if (url.pathname === "/api/status") {
      // runnerInfo 让"灰度/全量到底生效没有"一眼可查（也是验收脚本要读的）
      aliveRunning();
      return json(res, 200, {
        running: running.size,
        max: MAX_INSTANCES,
        idleMinutes: IDLE_MINUTES,
        full: running.size >= MAX_INSTANCES,
        ...runnerInfo(),          // runner / grayscale / 镜像与限额：灰度到底生效没有，一眼可查
      });
    }
    if (url.pathname === "/api/me") {
      // 两种登录态：浏览器 cookie，或工作台 AI 手里的"平台钥匙"（Bearer）
      let u = currentUser(req);
      if (u) {
        // 只有**浏览器登录**这条路才补 cookie：老用户手里只有单主机 cookie，
        // 不补的话他打开工作台子域会被要求重新登录一次。
        const t = signSession({ u: u.username, exp: Date.now() + SESSION_MS }, SECRET);
        res.setHeader("set-cookie", SESSION_COOKIE + "=" + encodeURIComponent(t) +
          "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_MS / 1000) + COOKIE_DOMAIN);
      } else if (platformKey()) {
        // 用平台钥匙调进来的（工作台里的 AI）：**绝不发会话 cookie**。
        // cookie 里只存账号名，而"这个账号是不是管理员"是每次查库决定的 ——
        // 给管理员账号发一张 cookie，就把下面"平台钥匙不是管理员"这条限制整个绕过去了。
        // AI 每次都带 Bearer，本来也不需要 cookie。详情见 server/token-scope.mjs
        u = scopeToStudent(findUser(loadUsers(USERS_FILE), platformKey()) ?? null);
      }
      return json(res, 200, { user: publicUser(u) });
    }
    if (url.pathname === "/api/login" && req.method === "POST") {
      const { username, password } = JSON.parse((await readBody(req)) || "{}");
      const data = loadUsers(USERS_FILE);
      const u = findUser(data, username);
      if (!u || !verifyPassword(String(password ?? ""), u.passwordHash)) {
        return json(res, 401, { error: "用户名或密码不对 —— 登录名和你填过的名字都可以填" });
      }
      // 满员就不再放人进来（内存/CPU 是硬约束）。
      // 两个例外：管理员（运维要用）、已经有登录态的人（别把老用户锁在外面）。
      aliveRunning();
      if (running.size >= MAX_INSTANCES && u.role !== "admin" && !currentUser(req)) {
        return json(res, 429, { error: "现在满员了（" + running.size + "/" + MAX_INSTANCES +
          " 个工作台在跑）。请等一会儿再登录，或让先开的同学点「关掉工作台」。" });
      }
      const token = signSession({ u: u.username, exp: Date.now() + SESSION_MS }, SECRET);
      res.setHeader("set-cookie", SESSION_COOKIE + "=" + encodeURIComponent(token) +
        "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_MS / 1000) + COOKIE_DOMAIN);
      return json(res, 200, { user: publicUser(u) });
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      res.setHeader("set-cookie", SESSION_COOKIE + "=; Path=/; HttpOnly; Max-Age=0" + COOKIE_DOMAIN);
      return json(res, 200, { ok: true });
    }

    // ── 注册（凭邀请码）：公开路由，注册成功直接发登录态 ──
    if (url.pathname === "/api/register" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const u = String(body.username ?? "").trim();
      const p = String(body.password ?? "");
      const code = String(body.code ?? "");
      // 昵称（可以写中文名）：账号名要继续当子域名和文件夹名，所以只能是字母数字；
      // 但"我叫什么"是另一回事 —— 界面/报告一律显示昵称。
      const dn = String(body.displayName ?? "").trim().replace(/[\r\n\t]/g, " ").slice(0, 20);
      if (!/^[a-zA-Z0-9_]{2,20}$/.test(u)) return json(res, 400, { error: "登录名请用 2~20 位字母或数字（可以带下划线），比如 xiaoming、linqi2026" });
      if (p.length < 6) return json(res, 400, { error: "密码至少 6 位" });
      const data = loadUsers(USERS_FILE);
      if (nameTaken(data, u)) return json(res, 409, { error: "这个登录名已经有人用了" });
      if (dn && nameTaken(data, dn) && dn.toLowerCase() !== u.toLowerCase()) {
        return json(res, 409, { error: "已经有同学用「" + dn + "」这个名字了 —— 后面加个字区分一下（比如加个班级或序号）" });
      }
      const inv = consumeInvite(INVITES_FILE, code, u);
      if (!inv.ok) return json(res, 403, { error: inv.reason });
      const user = {
        username: u, displayName: dn || u, role: "student",
        passwordHash: hashPassword(p),
        createdAt: new Date().toISOString(),
        instance: { kind: "managed", label: "未分配实例", status: "none" },
      };
      data.users.push(user);
      saveUsers(USERS_FILE, data);
      const token = signSession({ u: u, exp: Date.now() + SESSION_MS }, SECRET);
      res.setHeader("set-cookie", SESSION_COOKIE + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_MS / 1000) + COOKIE_DOMAIN);
      return json(res, 200, { user: publicUser(user) });
    }

    // ── 平台内 Git（/git/<id>.git/…）：git 客户端不会带 cookie/Bearer，用 HTTP Basic ──
    //    用户名=账号，密码=平台 token（工作台里 platform.token，关台即失效）。
    //    必须在下面的"以下都要登录"之前接住。
    if (url.pathname === "/git" || url.pathname.startsWith("/git/")) {
      // 这条路的凭据**只有**平台钥匙（Basic 里的密码就是它）→ 按钥匙的规矩：不给管理员。
      // 管理员的浏览器走下面的 /api/git/*（cookie 登录），那条路仍然是管理员。
      return serveGitHttp(ROOT, req, res, { isAdmin: () => false });
    }

    // ── 以下都要登录 ─────────────────────────────────────────
    // 登录态两种来源：浏览器 cookie，或工作台 AI 手里的"平台钥匙"（Bearer 令牌）
    // 「是不是管理员」统一由这里判：**平台钥匙永远不算管理员**（见 server/token-scope.mjs）
    const adminOf = (u) => !platformKey() && findUser(loadUsers(USERS_FILE), u)?.role === "admin";
    let me = currentUser(req);
    let viaPlatformKey = false;
    if (!me && platformKey()) {
      me = findUser(loadUsers(USERS_FILE), platformKey()) ?? null;
      viaPlatformKey = true;
    }
    if (!me) return json(res, 401, { error: "未登录" });
    if (viaPlatformKey) {
      // 钥匙 = "这个学生本人"，管理员账号也不例外。
      // 管理接口单独说清楚原因，别让 AI 以为是"接口坏了"或"我没登录"。
      me = scopeToStudent(me);
      if (url.pathname.startsWith("/api/admin/")) {
        return json(res, 403, { error: "平台钥匙只能代表学生本人，不能做平台管理操作 —— 管理操作请在浏览器里用管理员账号登录" });
      }
    }

    // ── 协作中心（Git 仓库）：列表 / 建仓 / 文件树 / 提交历史 / 文件内容 / 组员邀请 ──
    if (await handleGitApi(ROOT, req, res, url, me, {
      json, readBody,
      isAdmin: adminOf,
      userExists: (u) => Boolean(findUser(loadUsers(USERS_FILE), u)),
    })) return;

    // ── 消息通知（每人一份）：项目邀请、系统提醒 ──
    if (await handleNotifyApi(ROOT, req, res, url, me, { json, readBody })) return;

    // 社群（广场）：/p/<id> 壳页面、/p/<id>/<文件> 快照、/api/community/*
    if (await community.handle(req, res, url, me)) return;

    // ── 反馈通道：谁都能发，直接进管理员的收件箱 ──
    if (url.pathname === "/api/feedback" && req.method === "POST") {
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      const text = String(body.text ?? "").trim().slice(0, 2000);
      if (text.length < 4) return json(res, 400, { error: "多写两句吧（至少 4 个字）" });
      const item = {
        id: "f-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        user: me.username, name: me.displayName ?? me.username, text,
        page: String(body.page ?? "").slice(0, 300),
        ua: String(req.headers["user-agent"] ?? "").slice(0, 200),
        at: Date.now(), done: false,
      };
      const list = readFeedback(); list.unshift(item); writeFeedback(list);
      console.log("[feedback] " + me.username + " 提了一条：" + text.slice(0, 60));
      pushFeedbackHook(item);   // 配了 webhook 就顺手"直接发给管理员"，没配就什么都不做
      return json(res, 200, { ok: true, id: item.id });
    }
    if (url.pathname === "/api/admin/feedback") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看反馈" });
      if (req.method === "GET") return json(res, 200, { items: readFeedback() });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      let list = readFeedback();
      if (body.id && body.remove) list = list.filter((x) => x.id !== body.id);
      else if (body.id) list = list.map((x) => (x.id === body.id ? { ...x, done: body.done !== false } : x));
      writeFeedback(list);
      return json(res, 200, { ok: true, items: list });
    }

    if (url.pathname === "/api/users") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看用户列表" });
      return json(res, 200, loadUsers(USERS_FILE).users.map(publicUser));
    }

    // ── 模型池全平台视图（web/pool.html 用）──
    // 学生只看到自己的明细；按账号汇总与全平台明细只有管理员能看到（平台规矩：不打分不排名）
    if (url.pathname === "/api/pool") {
      return json(res, 200, poolView(me, { root: ROOT }));
    }

    // ── 「测试线路」：管理员点一下，服务端拿真钥匙发一个极小真请求（web/pool.html 的按钮）──
    //    为什么要有：`ready`（有钥匙+配置对）**不等于"上游真的通"** —— 2026-09-29 就撞上
    //    openrouter 那条配置正常、实际返回 404「不再免费」。只有真发一次才知道。
    //    只放管理员：会花一点点钱 / 免费额度。串行执行，别一次轰上游。
    if (url.pathname === "/api/pool/test" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能测试线路" });
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
      const pool = loadPool(ROOT);
      const targets = body.channel
        ? pool.channels.filter((c) => c.id === String(body.channel))
        : pool.channels.filter((c) => c.model);          // 「全部测一遍」：只测填了模型的
      if (!targets.length) return json(res, 404, { error: "没有这条线路" });
      const results = [];
      for (const ch of targets) {                        // 串行：一次一条
        const r = await probeChannel(ROOT, ch, { pool });
        writeTestResult(ROOT, r);
        results.push(r);
      }
      return json(res, 200, { results, tests: readTestResults(ROOT) });
    }

    // ── 用量（自己的，不打分不排名）──
    if (url.pathname === "/api/usage") {
      return json(res, 200, { ...usageOf(me.username), idleMinutes: IDLE_MINUTES, max: MAX_INSTANCES });
    }

    // ── 用量统计：**钱花在哪**（给 /usage.html 画图）──
    //   数据源是网关台账（网关每发一次请求写一行），比 usageOf 覆盖面全：
    //   usageOf 读 dsh 会话文件，只有真开过工作台的账号才有。
    //   隐私（他定的）：**学生只看到自己的** —— 全平台和按账号的视图只给管理员。
    //   这条必须在服务端强制：不能靠前端"不显示"，那等于没管。
    if (url.pathname === "/api/usage-stats") {
      const admin = me.role === "admin";
      const days = Number(url.searchParams.get("days") || 14);
      const rows = admin
        ? usAllUsers(ROOT).flatMap((u) => usRead(ROOT, u))
        : usRead(ROOT, me.username);
      const stat = usSummarize(rows, { topUsers: 50 });
      return json(res, 200, {
        me: me.username, admin, days,
        // 学生拿到的 byUser 只有他自己那一行 —— 结构不变，前端好画；但看不到别人。
        ...stat,
        byUser: admin ? stat.byUser : stat.byUser.filter((x) => x.user === me.username),
        users: admin ? usAllUsers(ROOT) : [me.username],
        hasUsage: admin ? usAllUsers(ROOT).length : stat.total.requests,
      });
    }

    // ── 强模型（付费通道）额度：给工作台顶上那条提示用 ──
    //    只回**自己的**数，不排名不比较。额度按 token 算，用完自动降级走免费通道（不报错）。
    //    为什么要有这个接口：降级是网关里悄悄发生的，学生只会觉得"怎么突然变笨变慢" ——
    //    这里把原因和预期告诉他，比让他自己猜好。
    if (url.pathname === "/api/quota") {
      return json(res, 200, quotaView(ROOT, me.username));
    }

    // ── 学生自带模型：钥匙长期只在**他自己的浏览器**里，平台只在"工作台开着的时候"搬运 ──
    //    写进去的是 **他自己那台工作台** 的目录；关工作台（手动关/闲置回收）立刻清掉。
    //    平台自己的数据里没有钥匙，管理页也看不到；这里只回"用了哪家、哪个模型"。
    if (url.pathname === "/api/model-catalog") {
      return json(res, 200, {
        providers: publicProviders(),
        mine: readUserModel(instancePaths(me.username).dshHome),   // 不含钥匙
      });
    }
    if (url.pathname === "/api/my-model" && req.method === "POST") {
      try {
        const b = JSON.parse((await readBody(req)) || "{}");
        applyUserModel(instancePaths(me.username).dshHome, {
          providerId: String(b.providerId ?? ""),
          apiKey: String(b.apiKey ?? ""),
          model: b.model ? String(b.model) : "",
          baseURL: b.baseURL ? String(b.baseURL) : "",
        });
        return json(res, 200, { ok: true, mine: readUserModel(instancePaths(me.username).dshHome) });
      } catch (e) {
        return json(res, 400, { error: String(e.message ?? e) });
      }
    }
    if (url.pathname === "/api/my-model" && req.method === "DELETE") {
      clearUserModel(instancePaths(me.username).dshHome);
      return json(res, 200, { ok: true, mine: null });
    }

    // ── 管理端：看谁在跑、停实例、建账号 ──
    if (url.pathname === "/api/admin/overview") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看" });
      aliveRunning();
      const users = loadUsers(USERS_FILE).users.map((u) => {
        const inst = running.get(u.username);
        const on = Boolean(inst && isAlive(inst));
        return {
          username: u.username, displayName: u.displayName, role: u.role,
          running: on, port: inst?.port ?? null, startedAt: inst?.startedAt ?? null,
          idleMinutes: on ? Math.round((Date.now() - Math.max(inst.startedAt ?? 0, lastActivityAt(u.username))) / 60000) : null,
          usage: usageOf(u.username),
        };
      });
      return json(res, 200, { max: MAX_INSTANCES, idleMinutes: IDLE_MINUTES,
        subdomain: SUBDOMAIN_SUFFIX || null, runningCount: running.size, users });
    }

    // ── 管理端：用户总览（统计用）──
    //   一次把每个账号的关键数字算齐：做了多少、聊了多少、花了多少、最近动没动、有没有用自己的钥匙。
    //   管理员拿去统计；带 .csv 就是给 Excel 的表（加 BOM，中文不乱码）。
    if (url.pathname === "/api/admin/users-stats" || url.pathname === "/api/admin/users-stats.csv") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看" });
      aliveRunning();
      const rows = loadUsers(USERS_FILE).users.map((u) => {
        const wsFiles = listFiles(workspaceDirOf(u), 3).filter((f) => !f.dir);
        const sessions = listSessions(sessionsRootOf(u));
        const usage = usageOf(u.username);
        const inst = running.get(u.username);
        const mine = readUserModel(instancePaths(u.username).dshHome);
        return {
          username: u.username,
          displayName: u.displayName || u.username,
          role: u.role,
          createdAt: u.createdAt || "",
          running: Boolean(inst && isAlive(inst)),
          port: inst?.port ?? null,
          files: wsFiles.length,
          bytes: wsFiles.reduce((s, f) => s + f.size, 0),
          sessions: sessions.length,
          reports: sessions.filter((s) => s.report).length,
          tokens: usage.total, tokensIn: usage.in, tokensOut: usage.out,
          lastActive: lastActivityAt(u.username),
          myModel: mine ? (mine.label || "自定义") : "",
        };
      }).sort((a, b) => b.tokens - a.tokens);

      if (url.pathname.endsWith(".csv")) {
        const day = new Date().toISOString().slice(0, 10);
        const head = ["账号", "名字", "角色", "建号时间", "工作台", "做出来的东西", "占用MB", "对话次数", "复盘报告",
          "用量(token)", "输入token", "输出token", "最后活跃", "自带模型"];
        const cell = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
        const csv = "\uFEFF" + head.map(cell).join(",") + "\n" + rows.map((r) => [
          r.username, r.displayName, r.role === "admin" ? "管理员" : "学生", r.createdAt,
          r.running ? "在跑" : "停着", r.files, (r.bytes / 1048576).toFixed(2), r.sessions, r.reports,
          r.tokens, r.tokensIn, r.tokensOut,
          r.lastActive ? new Date(r.lastActive).toLocaleString("zh-CN") : "", r.myModel,
        ].map(cell).join(",")).join("\n") + "\n";
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="users-stats-' + day + '.csv"',
        });
        return res.end(csv);
      }

      const dayAgo = Date.now() - 24 * 3600 * 1000;
      return json(res, 200, {
        max: MAX_INSTANCES, idleMinutes: IDLE_MINUTES, subdomain: SUBDOMAIN_SUFFIX || null,
        totals: {
          users: rows.length,
          running: rows.filter((r) => r.running).length,
          tokens: rows.reduce((s, r) => s + r.tokens, 0),
          files: rows.reduce((s, r) => s + r.files, 0),
          sessions: rows.reduce((s, r) => s + r.sessions, 0),
          reports: rows.reduce((s, r) => s + r.reports, 0),
          active24h: rows.filter((r) => r.lastActive > dayAgo).length,
          withOwnModel: rows.filter((r) => r.myModel).length,
        },
        users: rows,
      });
    }

    // ── 管理端：额度管理（2026-09-27 他要的「我可以调整别人的额度」）──
    //   GET  → 全平台额度总表：每个人今天**免费通道**用了多少、**付费通道**用了多少、
    //          当前生效额度是多少、还剩多少。**只有管理员**能拿（学生只看自己的 /api/quota）。
    //   POST → 给某个账号改额度（写 data/platform/quotas.json），**立刻生效、不用重启** ——
    //          这是"临时给他加点额度"的日常操作，不该每次都登服务器改环境变量。
    //   为什么这两个接口放在一起：它们是同一件事的两半（看见 → 调整），分开容易只做一半。
    if (url.pathname === "/api/admin/quota" && req.method !== "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看全平台额度" });
      const data = loadUsers(USERS_FILE);
      const board = quotaBoard(ROOT, data.users);
      return json(res, 200, {
        ...board,
        // 全平台默认值也摆出来，管理员才知道"没被我改过的人"是多少
        defaultCap: {
          tokens: Number(process.env.PLATFORM_STRONG_DAILY_TOKENS ?? 10000000),
          usd: Number(process.env.PLATFORM_STRONG_DAILY_USD ?? 0),
          noLimit: String(process.env.PLATFORM_STRONG_NO_LIMIT ?? ""),
        },
        resetAt: "第二天早上 8 点额度自动恢复（按 UTC 日期结账）",
      });
    }

    if (url.pathname === "/api/admin/quota" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能改额度" });
      const body = JSON.parse((await readBody(req)) || "{}");
      const target = String(body.username ?? "").trim();
      const u = findUser(loadUsers(USERS_FILE), target);
      if (!u) return json(res, 404, { error: "没有这个账号" });
      // 四个动作分开，别用"传什么就是什么"（页面上的按钮和这里一一对上，不会互相误解）。
      // ⚠️ 语义（2026-09-27 晚他改的）：**加额度，不是设额度**。
      //    基础额度永远是全平台默认、**不能被改低**；管理员只能往上加，或把加量清掉。
      const action = String(body.action ?? "addBonus");
      try {
        if (action === "clearBonus" || action === "reset") {
          // 清掉今天的临时额度（回到只有基础额度）—— 这是唯一"降额"的路，降的是**加量**
          clearQuota(ROOT, target);
        } else if (action === "unlimited") {
          setUnlimited(ROOT, { user: target, note: body.note, by: me.username });
        } else {
          // addBonus：**必须 ≥ 0**。负数是"想改低"，服务端直接拒（前端也会先弹一次，但规矩在这边）
          const n = Number(body.bonusTokens);
          if (!Number.isFinite(n)) return json(res, 400, { error: "请填一个数字（要加多少 token）" });
          if (n < 0) return json(res, 400, { error: "只能往上加，不能改低。要收回就点「清掉今天的临时额度」" });
          addBonus(ROOT, { user: target, bonusTokens: n, note: body.note, by: me.username });
        }
      } catch (e) {
        return json(res, 400, { error: String(e?.message ?? e) });
      }
      console.log("[quota] " + me.username + " 给 " + target + " " + action +
        (body.bonusTokens != null && body.bonusTokens !== "" ? " " + body.bonusTokens : ""));
      const data = loadUsers(USERS_FILE);
      return json(res, 200, { ok: true, ...quotaBoard(ROOT, data.users) });
    }

    if (url.pathname === "/api/admin/stop" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能操作" });
      const target = String(JSON.parse((await readBody(req)) || "{}").username ?? "");
      const inst = running.get(target);
      if (inst) {
        stopInstance(inst); running.delete(target); forgetInstance(target);
        revokeToken(ROOT, target, instancePaths(target).dshHome);   // 管理员停台同样收钥匙
        clearUserModel(instancePaths(target).dshHome);
        syncRoutes(running);
      }
      return json(res, 200, { ok: true });
    }

    if (url.pathname === "/api/admin/user" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能建账号" });
      const body = JSON.parse((await readBody(req)) || "{}");
      const nu = String(body.username ?? "").trim();
      const np = String(body.password ?? "");
      const role = body.role === "admin" ? "admin" : "student";
      if (!/^[a-zA-Z0-9_]{2,20}$/.test(nu)) return json(res, 400, { error: "用户名请用 2~20 位字母或数字（可以带下划线），比如 xiaoming、linqi2026" });
      if (np.length < 6) return json(res, 400, { error: "密码至少 6 位" });
      const data = loadUsers(USERS_FILE);
      if (nameTaken(data, nu)) return json(res, 409, { error: "这个登录名或名字已经有人用了" });
      data.users.push({
        username: nu, displayName: String(body.displayName ?? nu), role,
        passwordHash: hashPassword(np), createdAt: new Date().toISOString(),
        instance: { kind: "managed", label: "未分配实例", status: "none" },
      });
      saveUsers(USERS_FILE, data);
      return json(res, 200, { ok: true, user: { username: nu, role } });
    }

    // ── 管理端：邀请码（以前只能登服务器敲 new-invite.mjs，现在管理页里就能发）──
    if (url.pathname === "/api/admin/invites" && req.method !== "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能看邀请码" });
      const data = loadInvites(INVITES_FILE);
      const codes = data.codes.map((c) => ({
        code: c.code, createdAt: c.createdAt ?? null,
        usedBy: c.usedBy ?? null, usedAt: c.usedAt ?? null,
      })).reverse();   // 新的在前
      const used = codes.filter((c) => c.usedBy).length;
      return json(res, 200, { total: codes.length, used, free: codes.length - used, codes });
    }

    if (url.pathname === "/api/admin/invites" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能发邀请码" });
      const body = JSON.parse((await readBody(req)) || "{}");
      const n = Math.min(Math.max(Math.round(Number(body.count) || 5), 1), 50);
      const data = loadInvites(INVITES_FILE);
      const made = [];
      for (let i = 0; i < n; i++) {
        let code = "", guard = 0;
        do { code = newCode(); } while (findInvite(data, code) && ++guard < 50);
        data.codes.push({ code, createdAt: new Date().toISOString() });
        made.push(code);
      }
      saveInvites(INVITES_FILE, data);
      return json(res, 200, { ok: true, codes: made });
    }

    // ── 管理端：改密码（管理员给别人重置；任何人可以改自己的）──
    if (url.pathname === "/api/admin/password" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const target = String(body.username ?? "").trim() || me.username;
      const np = String(body.password ?? "");
      if (target !== me.username && me.role !== "admin") return json(res, 403, { error: "只能改自己的密码" });
      if (np.length < 6) return json(res, 400, { error: "密码至少 6 位" });
      const data = loadUsers(USERS_FILE);
      const u = findUser(data, target);
      if (!u) return json(res, 404, { error: "没有这个账号" });
      u.passwordHash = hashPassword(np);
      saveUsers(USERS_FILE, data);
      return json(res, 200, { ok: true, username: u.username });
    }

    // ── 管理端：改角色（留一个管理员兜底，别把最后一个降级）──
    if (url.pathname === "/api/admin/role" && req.method === "POST") {
      if (me.role !== "admin") return json(res, 403, { error: "只有管理员能改角色" });
      const body = JSON.parse((await readBody(req)) || "{}");
      const target = String(body.username ?? "").trim();
      const role = body.role === "admin" ? "admin" : "student";
      const data = loadUsers(USERS_FILE);
      const u = findUser(data, target);
      if (!u) return json(res, 404, { error: "没有这个账号" });
      const admins = data.users.filter((x) => x.role === "admin").length;
      if (u.role === "admin" && role !== "admin" && admins <= 1) return json(res, 400, { error: "至少得留一个管理员" });
      u.role = role;
      saveUsers(USERS_FILE, data);
      return json(res, 200, { ok: true, username: u.username, role });
    }

    // ── 工作台实例：由平台按账号现场启动，不依赖任何手动起的进程 ──
    if (url.pathname === "/api/instance") {
      const { host } = hostPort(req);
      aliveRunning();
      const cur = running.get(me.username);
      if (cur && isAlive(cur)) {
        return json(res, 200, {
          managed: true, status: "running", port: cur.port, startedAt: cur.startedAt ?? null,
          // 子域模式返回 <账号>.<suffix>；裸 IP 访问则退回旧的 IP:端口
          url: instanceOrigin(req, me.username, cur.port) + "/?token=" + cur.token,
          hasToken: true, max: MAX_INSTANCES, runningCount: running.size, idleMinutes: IDLE_MINUTES,
        });
      }
      const cfg = me.instance ?? {};
      if (cfg.kind === "external" && cfg.port) {
        return json(res, 200, { managed: false, status: "running", port: cfg.port,
          url: "http://" + host + ":" + cfg.port + "/", hasToken: false, label: cfg.label });
      }
      return json(res, 200, { managed: true, status: "stopped", url: null,
        max: MAX_INSTANCES, runningCount: running.size, idleMinutes: IDLE_MINUTES });
    }

    if (url.pathname === "/api/instance/start" && req.method === "POST") {
      let body = {};
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch { body = {}; }
      // 地址按「访问者用的 Host」拼：子域模式给 <账号>.<suffix>（同一个标准端口，
      // 手机不再依赖 3100-3199 是否放行）；裸 IP 访问则退回旧的 IP:端口。
      aliveRunning();
      let cur = running.get(me.username);
      // 容器模式必须**真查一次**：缓存 60 秒才刷一次，容器已经没了的时候它还会说"活着"，
      // 于是学生拿到一个打不开的旧地址、还白占一个"满员"名额（2026-09-26 实测踩到）。
      if (cur && cur.runner === "docker" && cur.container && !(await containerAlive(cur.container))) {
        console.log("[instances] 记录说还开着、容器其实没了，清掉记录重开：" + me.username);
        running.delete(me.username); forgetInstance(me.username); syncRoutes(running);
        cur = null;
      }
      const mine = cur && isAlive(cur);
      if (!mine && running.size >= MAX_INSTANCES) {
        return json(res, 429, { error: "现在满员了（最多 " + MAX_INSTANCES + " 个工作台同时在线）。请稍后再开，或让先开的同学点「关掉工作台」。" });
      }
      if (mine) {
        // 已经在跑：也要确认路由生效再给地址（平台刚重启时路由表可能还没重载）
        await waitRouteReady(me.username);
        return json(res, 200, { status: "running", port: cur.port,
          url: instanceOrigin(req, me.username, cur.port) + "/?token=" + cur.token, hasToken: true, managed: true, already: true });
      }
      try {
        // 起实例顺手给这台工作台里的 AI 发一把平台钥匙（AGENTS.md 里告诉它路径）
        try { issueToken(ROOT, me.username, instancePaths(me.username).dshHome); } catch {}
        const inst = await startInstance(me.username, {
          workspaceDir: me.instance?.workspaceDir,
          trustedHosts: trustedHostsFor(req, me.username),
        });
        running.set(me.username, { ...inst, username: me.username });
        syncRoutes(running);   // 刷新 nginx 路由表（非子域模式是 no-op）
        // 模型池：把模型请求指向平台网关 —— 免费优先、挂了自动兜底付费。
        // 只在**学生没自带钥匙**时写，免得白写一次又被下面覆盖。
        // 2026-10-02 起：**所有学生都接管**（含默认模型），豁免名单里的人除外 ——
        //   "默认模型不动"那条老规矩是为"加一个选项不该换掉人家的主模型"立的（2026-09-26 的教训）；
        //   现在他明确要求"所有模型使用全部走平台自带的模型池"，所以连默认模型一起换。
        //   自带钥匙的人仍然不受影响（那是他自己的 key，我们不碰）。
        const broughtKey = Boolean(body && body.model && body.model.apiKey);
        if (!broughtKey && poolManagedFor(me.username)) {
          try {
            const key = platformKeyOf(me.username);
            if (!key) throw new Error("还没有平台钥匙");
            const setDefault = true;   // 全员接管：默认模型也指向池子（见上面这段注释）
            applyPoolModel(instancePaths(me.username).dshHome, { baseURL: poolBaseURL(me.username), apiKey: key, model: "pool", setDefault });
            console.log("[pool] 已把 " + me.username + " 的模型指向网关：" + poolBaseURL(me.username) + (setDefault ? "（含默认模型）" : "（只摆选项，默认模型不动）"));
            // 开台这一刻也补一次「不开思考」：applyPoolModel 只在 setDefault 时写 reasoningEffort，
            // 而老实例的 agent-default-model 可能已经被界面改过（切模式会丢掉那一行）。
            // 巡检也能补（每分钟），但这里补更早 —— 学生一开台就是对的。
            try {
              const hr = ensureReasoningEffort(instancePaths(me.username).dshHome);
              if (hr.changed) console.log("[pool] " + me.username + " 起台时补回思考档位 off（原来 " + (hr.from ?? "缺") + "）");
            } catch {}
          } catch (e) { console.log("[pool] 没写进去（不影响起工作台）:", String(e.message ?? e)); }
        }
        // 学生自带模型：**必须在 startInstance 之后写**（startInstance 里的 seedConfig 会用平台那份
        // settings.yaml 覆盖掉实例的配置，先写就会被冲掉）。浏览器把配置带上来，平台只做搬运。
        if (body && body.model && body.model.apiKey) {
          try {
            applyUserModel(instancePaths(me.username).dshHome, {
              providerId: String(body.model.providerId ?? ""),
              apiKey: String(body.model.apiKey ?? ""),
              model: body.model.model ? String(body.model.model) : "",
              baseURL: body.model.baseURL ? String(body.model.baseURL) : "",
            });
            console.log("[mymodel] 已把学生自带的模型写进实例:", me.username);
          } catch (e) { console.log("[mymodel] 没写进去（不影响起工作台）:", String(e.message ?? e)); }
        }
        // 关键：nginx 重载是异步的，**确认这条子域真能服务**了再把地址交出去 ——
        // 否则学生点开就是 404（"打不开，刷新一下又好了"）
        await waitRouteReady(me.username);
        return json(res, 200, { status: "running", port: inst.port,
          url: instanceOrigin(req, me.username, inst.port) + "/?token=" + inst.token, hasToken: true, managed: true, fresh: inst.fresh });
      } catch (e) {
        return json(res, 500, { error: String(e.message ?? e) });
      }
    }

    if (url.pathname === "/api/instance/stop" && req.method === "POST") {
      const cur = running.get(me.username);
      if (cur) { stopInstance(cur); running.delete(me.username); }
      forgetInstance(me.username);
      clearUserModel(instancePaths(me.username).dshHome);
      revokeToken(ROOT, me.username, instancePaths(me.username).dshHome);   // 工作台关了 → 钥匙也从服务器上删掉
      syncRoutes(running);
      return json(res, 200, { status: "stopped" });
    }

    // ── 看工作区里某个文件的内容（只读）──
    if (url.pathname === "/api/workspace/file") {
      const full = safeWorkspacePath(me, url.searchParams.get("path"));
      if (!full) return json(res, 400, { error: "路径不合法" });
      let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
      if (st.isDirectory()) return json(res, 400, { error: "这是一个文件夹" });
      const kind = kindOfFile(full);
      const head = { name: path.basename(full), size: st.size, mtime: st.mtimeMs, kind };
      if (kind !== "markdown" && kind !== "html" && kind !== "text") return json(res, 200, { ...head, tooBig: false, text: null });
      if (st.size > MAX_TEXT) return json(res, 200, { ...head, tooBig: true, text: null });
      try { return json(res, 200, { ...head, tooBig: false, text: fs.readFileSync(full, "utf8") }); }
      catch (e) { return json(res, 500, { error: String(e.message ?? e) }); }
    }

    // ── 原始字节：给 HTML 的 iframe 和图片的 img 用 ──
    if (url.pathname === "/api/workspace/raw") {
      const full = safeWorkspacePath(me, url.searchParams.get("path"));
      if (!full) return json(res, 400, { error: "路径不合法" });
      let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
      if (st.isDirectory()) return json(res, 400, { error: "这是一个文件夹" });
      const ext = path.extname(full).slice(1).toLowerCase();
      let body = fs.readFileSync(full);
      if (ext === "html" || ext === "htm") body = Buffer.from(injectStorageShim(body.toString("utf8")), "utf8");
      res.writeHead(200, {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "content-length": body.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox allow-scripts",   // 双保险：HTML/SVG 即便被直接打开也进不了平台上下文
      });
      return res.end(body);
    }

    // ── 自己的工作区：按**目录结构**直接服务（网页预览必须走这条）──
    // 为什么不能只用 /api/workspace/raw?path=…：浏览器是按 URL 的**目录部分**解析相对引用的。
    // 预览地址写成 /api/workspace/raw?path=海龟汤/index.html 时，`<link href="style.css">` 会被解析成
    // /api/workspace/style.css → 404 → 页面只剩白底黑字（2026-09-26 学生「界面只有文字与白色」实锤：
    // access log 里就是 /api/workspace/style.css、script.js、stories.js 三条 404）。
    // 走 /w/海龟汤/index.html 就自然对上了：相对引用落到 /w/海龟汤/style.css，
    // CSS 里的 url(…) 同理 —— 多文件项目（html+css+js+图片）才可能正常显示。
    if (url.pathname === "/w" || url.pathname.startsWith("/w/")) {
      let rel = "";
      try { rel = decodeURIComponent(url.pathname.slice(3)); } catch { return json(res, 400, { error: "路径不合法" }); }
      let full = safeWorkspacePath(me, rel);
      if (!full) return json(res, 400, { error: "路径不合法" });
      let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
      if (st.isDirectory()) {                     // 点文件夹 → 直接给它的 index.html（能少点一次是一次）
        const idx = path.join(full, "index.html");
        try { st = fs.statSync(idx); full = idx; } catch { return json(res, 404, { error: "这个文件夹里没有 index.html" }); }
      }
      const ext = path.extname(full).slice(1).toLowerCase();
      // ── 缓存（2026-09-26 夜加）──
      // 原来这里是 no-store：每次点开预览都要重下一遍（实测学生的 300KB index.html 被连下两次）。
      // 改成"存下来 + 每次复验"：带 ETag（大小+修改时间），没变就 304，一个字节都不重发；
      // 变了（AI 刚改过）立刻拿到新的 —— 学生点开预览看到的一定是最新版。
      const etag = '"' + st.size.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"';
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { etag, "cache-control": "no-cache" });
        return res.end();
      }
      let body; try { body = fs.readFileSync(full); } catch (e) { return json(res, 500, { error: "读不了：" + String(e.message ?? e) }); }
      if (ext === "html" || ext === "htm") body = Buffer.from(injectStorageShim(body.toString("utf8")), "utf8");
      res.writeHead(200, {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "content-length": body.length,
        "cache-control": "no-cache",
        etag,
        "last-modified": new Date(st.mtimeMs).toUTCString(),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox allow-scripts",   // 和 raw 一样：即便被直接打开也进不了平台上下文
      });
      return res.end(body);
    }

    // ── 改工作区里的文本文件（"点开就能改"）──
    // 为什么单独开一个口：工作台里才是正经改代码的地方；这里只服务于"看笔记/小文件顺手改一句"。
    // 三道限制：路径必须钉在自己工作区内、只允许文本类型、单次 ≤256KB（二进制/图片一律拒绝）。
    if (url.pathname === "/api/workspace/save" && req.method === "POST") {
      let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch { return json(res, 400, { error: "格式不对" }); }
      const full = safeWorkspacePath(me, body.path);
      if (!full) return json(res, 400, { error: "路径不合法" });
      const text = String(body.text ?? "");
      if (Buffer.byteLength(text) > 256 * 1024) return json(res, 413, { error: "太大了（上限 256KB）——这种文件请在工作台里改" });
      const ext = path.extname(full).slice(1).toLowerCase();
      const TEXT_EXT = new Set(["md", "markdown", "txt", "html", "htm", "css", "js", "mjs", "json",
        "py", "csv", "yml", "yaml", "svg", "sh", "ts", "c", "cpp", "java"]);
      if (!TEXT_EXT.has(ext)) return json(res, 400, { error: "这个类型不让在线改（怕写坏文件）" });
      let st; try { st = fs.statSync(full); } catch { return json(res, 404, { error: "文件不存在" }); }
      if (st.isDirectory()) return json(res, 400, { error: "这是文件夹" });
      try { fs.writeFileSync(full, text); } catch (e) { return json(res, 500, { error: "写不进去：" + String(e.message ?? e) }); }
      return json(res, 200, { ok: true, bytes: Buffer.byteLength(text) });
    }

    // ── 往工作区上传文件（"把文件放到服务器上"）──
    if (url.pathname === "/api/workspace/upload" && req.method === "POST") {
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const files = Array.isArray(body.files) ? body.files : [];
        if (!files.length) return json(res, 400, { error: "没有文件" });
        const dir = path.join(INSTANCES_ROOT, me.username, "workspace");
        fs.mkdirSync(dir, { recursive: true });
        const saved = [];
        for (const f of files) {
          const safe = path.basename(String(f.name ?? ""));   // 只取文件名，防路径穿越
          if (!safe || safe.startsWith(".")) continue;
          fs.writeFileSync(path.join(dir, safe), Buffer.from(String(f.dataBase64 ?? ""), "base64"));
          saved.push(safe);
        }
        return json(res, 200, { saved, dir });
      } catch (err) { return json(res, 500, { error: String(err.message ?? err) }); }
    }

    // ── 把做出来的东西整个打包下载（一个项目 / 一个文件夹 / 一整个工作区）──
    // 为什么要有这条：以前学生只能一个一个文件点「下载」，一个多文件项目要下十几遍还容易漏。
    // 现在一次拿到一个 zip，解压出来就是原来的目录结构。
    //
    // 三条防呆（都有意的）：
    //   ① 直接发字节流，不先落盘 —— 临时文件会攒满服务器；
    //   ② 单次合计 ≤200MB、≤2000 条，超了明确回 413 让学生分批拿，而不是把内存吃光；
    //   ③ 连 zlib 都不用：学生项目里最重的是 png/jpg/mp4，本来就压过了，再压一遍几乎不省字节，
    //      只白烧 CPU。zip 的 store 模式 = 原样装箱，「放什么进去、出来就是什么」，一眼可验。
    //
    // 用法：
    //   GET /api/workspace/download             → 打包整个工作区
    //   GET /api/workspace/download?path=海龟汤   → 只打包这个文件夹（/ 结尾也行）
    if (url.pathname === "/api/workspace/download") {
      const rawPath = url.searchParams.get("path") ?? "";
      const segs = safeZipBase(rawPath);
      if (!segs) return json(res, 400, { error: "路径不合法" });
      // 注意：safeWorkspacePath() 对**空路径**返回 null（它按"必须指到某个文件"设计）——
      // 所以"打包整个工作区"（不带 path）不能走它，直接钉在 workspaceDirOf 上。
      if (segs.length) {
        const full = safeWorkspacePath(me, segs.join("/"));
        if (!full) return json(res, 400, { error: "路径不合法" });
      }
      let got;
      try { got = collectEntries({ base: workspaceDirOf(me), segs }); }
      catch (e) { return json(res, 500, { error: "打包失败：" + String(e.message ?? e) }); }
      if (got.error) return json(res, 404, { error: got.error });
      if (!got.entries.length) return json(res, 404, { error: rawPath ? "这里没有可以打包的东西" : "你的工作区还是空的" });
      if (got.truncated) {
        return json(res, 413, {
          error: "这些文件加起来太大了（一次最多 " + Math.round(MAX_TOTAL / 1048576) + "MB、2000 个文件）" +
                 "—— 点进某一个文件夹单独下载，分几次拿。",
        });
      }
      const name = zipName(segs.length ? segs[segs.length - 1] : (me.displayName || me.username));
      const zip = buildZip(got.entries);
      res.writeHead(200, {
        "content-type": "application/zip",
        "content-length": zip.length,
        "content-disposition": contentDisposition(name),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-download-options": "noopen",
      });
      return res.end(zip);
    }

    // ── 工作区文件列表（"我的文件"）──
    if (url.pathname === "/api/workspace/files") {
      const dir = workspaceDirOf(me);
      const files = listFiles(dir, 2);
      return json(res, 200, { dir, files: files.slice(0, 400) });
    }

    // ── 我的项目：把工作区的文件归成"项目"（一个文件夹 / 一组同名文件 = 一个项目）──
    if (url.pathname === "/api/workspace/projects") {
      const dir = workspaceDirOf(me);
      const files = listFiles(dir, 3);
      const { projects } = groupProjects(files);
      return json(res, 200, { dir, files: files.filter((f) => !f.dir).length, projects });
    }

    // ── 概览统计（给个人界面用）──
    if (url.pathname === "/api/overview") {
      const dir = workspaceDirOf(me);
      const files = listFiles(dir, 3);
      const real = files.filter((f) => !f.dir);
      const sessions = listSessions(sessionsRootOf(me));
      const reports = sessions.filter((s) => s.report).length;
      return json(res, 200, {
        workspace: { dir, files: real.length, bytes: real.reduce((s, f) => s + f.size, 0) },
        sessions: sessions.length,
        reports,
        managed: Boolean(me.instance?.kind === "managed" || me.instance?.workspaceDir),
      });
    }

    if (url.pathname === "/api/projects") {
      const dir = path.join(ROOT, "data", "projects");
      if (!fs.existsSync(dir)) return json(res, 200, []);
      const out = [];
      for (const n of fs.readdirSync(dir)) {
        const p = path.join(dir, n);
        if (!fs.statSync(p).isDirectory()) continue;
        let manifest = null;
        try { manifest = JSON.parse(fs.readFileSync(path.join(p, "manifest.json"), "utf8")); } catch {}
        let files = 0;
        const walk = (d, depth) => {
          if (depth > 4 || !fs.existsSync(d)) return;
          for (const x of fs.readdirSync(d)) {
            const xp = path.join(d, x);
            let st; try { st = fs.statSync(xp); } catch { continue; }
            if (st.isDirectory()) walk(xp, depth + 1); else files++;
          }
        };
        walk(path.join(p, "workspace"), 0);
        out.push({ name: n, files, counts: manifest?.counts ?? null, goal: manifest?.goal ?? null, packedAt: manifest?.packedAt ?? null });
      }
      return json(res, 200, out);
    }

    // ── AI 个人能力画像：综合多次协作 ──
    if (url.pathname === "/api/profile") {
      const key = "profile:" + me.username;
      const job = jobs.get(key);
      const f = path.join(RECAP_DIR, "profile-" + me.username + ".md");
      if (req.method === "GET") {
        const has = fs.existsSync(f);
        return json(res, 200, {
          report: has ? fs.readFileSync(f, "utf8") : null,
          mtime: has ? fs.statSync(f).mtimeMs : null,
          status: job?.status === "running" ? "running" : (job?.status === "error" ? "error" : "idle"),
          progress: job?.progress ?? "", error: job?.error ?? null,
        });
      }
      if (job?.status === "running") return json(res, 200, { status: "running", progress: job.progress });
      jobs.set(key, { id: ++jobSeq, status: "running", progress: "排队中" });
      runProfile(me.username, workspaceDirOf(me)).catch((e) => { const j = jobs.get(key); j.status = "error"; j.error = String(e.message ?? e); });
      return json(res, 200, { status: "running", progress: "排队中" });
    }

    if (url.pathname === "/api/sessions") return json(res, 200, listSessions(sessionsRootOf(me)));

    if (url.pathname === "/api/report") {
      const key = url.searchParams.get("id") ?? "";
      const { meta } = resolveSession(key, sessionsRootOf(me));
      const f = path.join(RECAP_DIR, meta.session + ".recap.md");
      if (!fs.existsSync(f)) return json(res, 404, { error: "还没有报告" });
      return json(res, 200, { report: fs.readFileSync(f, "utf8") });
    }

    if (url.pathname === "/api/analyze" && req.method === "POST") {
      const key = JSON.parse((await readBody(req)) || "{}").id;
      if (!key) return json(res, 400, { error: "缺少 id" });
      if (jobs.get(key)?.status === "running") return json(res, 200, { status: "running", progress: jobs.get(key).progress });
      jobs.set(key, { id: ++jobSeq, status: "running", progress: "排队中" });
      runAnalyze(key, sessionsRootOf(me)).catch((e) => { const j = jobs.get(key); j.status = "error"; j.error = String(e.message ?? e); });
      return json(res, 200, { status: "running", progress: "排队中" });
    }

    if (url.pathname.startsWith("/api/jobs/")) {
      const key = decodeURIComponent(url.pathname.slice("/api/jobs/".length));
      const j = jobs.get(key);
      if (!j) return json(res, 404, { error: "没有这个任务" });
      return json(res, 200, { status: j.status, progress: j.progress, error: j.error, report: j.report });
    }

    json(res, 404, { error: "未知路径 " + url.pathname });
  } catch (e) {
    // ⚠️ 兜底这一层**也可能已经被别人回过响应**了（2026-10-02 查线上日志发现的）：
    //   `[unhandledRejection] ERR_HTTP_HEADERS_SENT ... at json(app.mjs:521) ← app.mjs:1449`。
    //   当一个路由已经 res.writeHead/end 过、之后又抛错（异步竞态、客户端提前断开都算），
    //   这里再 json() 就是「往已经发过的响应上再写一次头」—— 抛异常、进 unhandledRejection，日志刷屏。
    //   做法：发过就不再发（响应已经交出去了，补一个 500 没有意义）。
    if (!res.headersSent) json(res, 500, { error: String(e.message ?? e) });
    else console.error("[api] 路由已经回过响应之后又抛错（不再补 500，也写不进去）:", String(e?.message ?? e));
  }
});

// ── 模型网关（免费优先 → 付费兜底的池子）──
// 必须放在**所有 const 之后**：放在文件顶部会踩暂时性死区
// （实测报 "Cannot access 'ROOT' before initialization"，靠外面那层 try/catch 才没拖垮平台）。
// 起不来只记日志：网关挂了，AI 用不了池子，但平台本身和已有工作台都照常。
try {
  startLlmGateway({ root: ROOT, port: LLM_PORT, auth: (req) => userFromToken(ROOT, req) });
} catch (e) {
  console.log("[pool] 模型网关没起来（不影响平台）：" + String(e?.message ?? e));
}

// ── 兜底：任何"没人接"的异步错误都不许把平台带走 ──
// 一个学生的某次操作失败，绝不能变成"全班掉线"。
// 2026-09-26 实测踩到过一次真事：起实例时目录权限不对（EACCES），
// 那个错落在 async 执行器里没被接住 → 进程 exit 1 → systemd 重启，所有在线同学的工作台全断。
// 根因已经修掉（startNative 改成普通 async 函数），这里再加一道网：
// **只保证进程活着 + 把现场写进日志**，不装死也不掩盖 —— 日志会明确说"这是 bug，要去修"。
process.on("unhandledRejection", (e) => {
  console.error("[unhandledRejection] 有异步错误没人接（平台继续跑，但这是 bug，必须去修）：", e?.stack ?? e);
});
process.on("uncaughtException", (e) => {
  console.error("[uncaughtException] 有异常没人接（平台继续跑，但这是 bug，必须去修）：", e?.stack ?? e);
});

server.listen(PORT, "127.0.0.1", () => console.log("[api] listening on http://127.0.0.1:" + PORT));

// 工作台实时通道的压缩中转（为什么要它，见 server/ws-compress.mjs 开头）。
// **默认关**：只有 PLATFORM_WS_COMPRESS=1 时才起；nginx 那边也只把
// PLATFORM_WS_COMPRESS_USERS 名单里的账号指过来（见 nginx-routes.mjs），所以是双保险的灰度。
if (process.env.PLATFORM_WS_COMPRESS === "1") {
  try {
    startWsCompress({ log: console.log });
  } catch (e) {
    console.log("[ws-compress] 没起来（不影响其它功能，走原路）:", String((e && e.message) || e));
  }
}