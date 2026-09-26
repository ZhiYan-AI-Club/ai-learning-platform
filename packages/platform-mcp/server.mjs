#!/usr/bin/env node
/**
 * 「平台工具」MCP 服务器 —— 让工作台里的 AI 能替学生**发布作品、提反馈、看用量**。
 *
 * 为什么需要它（学生原话："我都用 AI 了还能没有登录态？"）：
 *   平台的登录态住在**浏览器 cookie** 里，AI 活在**实例进程**里，两者之间没有凭据通道，
 *   所以 AI 直接 curl 平台的写接口一律 401 —— 上传/发布这条路走不通。
 *   平台起实例时会往那台实例的 DSH_HOME 里放一把**平台钥匙**（platform.token），
 *   这个小程序就是"拿钥匙调平台接口"的那只手，由 dsh 以 MCP（stdio）方式拉起。
 *
 * 为什么手写协议、不依赖 @modelcontextprotocol/sdk：
 *   ① 零依赖 = 容器镜像里也能跑（镜像里没有 SDK，装它要联网 + 几十 MB）；
 *   ② 我们只用 tools 这一小块（resources/prompts 不用），协议本体就是"一行一个 JSON-RPC"。
 *
 * 边界（刻意收窄）：
 *   · 身份 = 这把钥匙对应的学生本人，能做的事和"他自己在网页上点"完全一样，越界检查一条不少；
 *   · 钥匙是**只读文件**，本程序不写、不转发、不打印它（日志只往 stderr 走，stdout 是协议通道）；
 *   · 平台关台/回收实例 → 钥匙立刻失效，这里直接报"钥匙不在"，不会静默假装成功。
 */
import fs from "node:fs";

// ── 启动参数：由平台写进实例的 skin.patch.yml，一个实例一套 ──
const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const TOKEN_FILE = arg("--token-file", "");
const API = String(arg("--api", "http://127.0.0.1:9000")).replace(/\/+$/, "");

const NO_KEY = "平台钥匙不在（" + (TOKEN_FILE || "未指定") + "）。" +
  "这通常是因为工作台被关过、钥匙被收回了 —— 让平台重新开一次工作台就能拿到新钥匙；" +
  "不要自己去找钥匙文件里的内容，也不要把它贴到任何地方。";

/** 每次调用都重新读钥匙：实例重启会换新钥匙，读一次就缓存会用到过期的 */
function readToken() {
  try { return fs.readFileSync(TOKEN_FILE, "utf8").trim(); } catch { return ""; }
}

/** 调平台接口；失败时把平台给的**那句人话**原样抛出来（学生看得懂，AI 也能照着改）*/
async function api(pathname, { method = "GET", body } = {}) {
  const t = readToken();
  if (!t) throw new Error(NO_KEY);
  const headers = { authorization: "Bearer " + t };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(API + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) throw new Error((j && j.error) || ("平台接口返回 " + r.status));
  return j ?? {};
}

const M = (n) => (Number(n) / 1e6).toFixed(2) + "M";
const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString("zh-CN", { hour12: false }) : "-");

// ── 工具清单（名字必须 ASCII，dsh 的模型接口只允许 [A-Za-z0-9_-]；描述用中文给学生看）──
const TOOLS = [
  {
    name: "publish_project",
    description: "把工作区里的一个文件或文件夹发布到平台「项目广场」，让同学能打开看。" +
      "一件作品最好是**一个文件夹**（里面有 index.html 和说明），这样别人点开就能玩。" +
      "发布成功后返回可分享的网址。同一个作品再发一次是发新版本，不是新建一个。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区里的相对路径，比如 我的作品/贪吃蛇 或 2048.html（不要用绝对路径）" },
        title: { type: "string", description: "作品名字（不填就用文件名）" },
        desc: { type: "string", description: "一句话说明这是什么、怎么玩" },
        type: { type: "string", enum: ["run", "read", "view"], description: "run=能玩能跑；read=文章/笔记；view=看图" },
      },
      required: ["path"],
    },
  },
  {
    name: "send_feedback",
    description: "给平台管理员提一条反馈或 bug（学生本人也可以自己在网页上提）。" +
      "写清楚：在哪个页面、做了什么、看到什么、本来应该是什么。别写密码或钥匙。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "反馈内容（至少 4 个字，最多 2000）" },
        page: { type: "string", description: "出问题的页面地址或名字（可选）" },
      },
      required: ["text"],
    },
  },
  {
    name: "my_usage",
    description: "看本人这个账号一共用了多少 token（不打分不排名，只给自己看）。" +
      "total 是和工作台「🔋 用量」同一个数（含缓存读取），billed 是真正新算的输入+输出。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browse_plaza",
    description: "看项目广场上有什么（别人发的作品），可以用来参考别人的做法、也能找到自己的作品 id。",
    inputSchema: {
      type: "object",
      properties: {
        sort: { type: "string", enum: ["new", "hot"], description: "new=最新，hot=最热（默认 new）" },
        type: { type: "string", enum: ["all", "run", "read", "view"], description: "按类型筛（默认 all）" },
        onlyMine: { type: "boolean", description: "只看自己发布过的" },
      },
    },
  },
  {
    name: "read_project",
    description: "打开广场上某个作品的详情（标题、作者、说明、版本、入口文件、评论），用来学习别人怎么写的。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "作品 id，形如 p-1a2b3c（从 browse_plaza 里拿）" } },
      required: ["id"],
    },
  },
];

/** 每个工具：跑一下，把结果整理成**给人看的中文**（模型直接转述就够，不用再加工）*/
async function call(name, a = {}) {
  if (name === "publish_project") {
    if (!a.path) throw new Error("要给我一个工作区里的路径（比如 我的作品/贪吃蛇）");
    const j = await api("/api/community/publish", {
      method: "POST",
      body: { path: String(a.path), title: a.title, desc: a.desc, type: a.type },
    });
    const p = j.project ?? {};
    // 同一个作品再发一次 = 走"更新已有作品"（server/community.mjs 里按 作者+标题 判定），
    // 所以这里要把"是更新"说清楚，免得 AI 以为换了个新作品、把旧链接丢掉。
    if (j.updated) return "更新成功 ✅（还是同一个作品，已经是 v" + (p.version ?? 1) + "）\n" +
      "  名字：" + (p.title ?? "-") + "\n" +
      "  网址：/p/" + (p.id ?? "?") + "（和上次一模一样，不用换链接）\n" +
      "  文件 " + (p.files ?? "?") + " 个　" + (p.bytes ?? 0) + " 字节";
    return "发布成功 ✅\n" +
      "  名字：" + (p.title ?? "-") + "\n" +
      "  网址：/p/" + (p.id ?? "?") + "（完整地址 = 平台网址 + 这串）\n" +
      "  版本：v" + (p.version ?? 1) + "　文件 " + (p.files ?? "?") + " 个　" + (p.bytes ?? 0) + " 字节\n" +
      "同学从「项目广场」就能看到；改完再发布一次就是新版本。";
  }
  if (name === "send_feedback") {
    const text = String(a.text ?? "").trim();
    if (text.length < 4) throw new Error("多写两句吧（至少 4 个字）");
    const j = await api("/api/feedback", { method: "POST", body: { text, page: a.page, ua: "工作台里的 AI 代提" } });
    return "反馈已送到管理员的收件箱 ✅（编号 " + (j.id ?? "-") + "）";
  }
  if (name === "my_usage") {
    const j = await api("/api/usage");
    return "用量（只给自己看，不打分不排名）\n" +
      "  总计：" + M(j.total) + "（和工作台「🔋 用量」同一个数，含缓存读取）\n" +
      "  其中新算的输入+输出：" + M(j.billed) + "，缓存读取：" + M(j.cached) + "\n" +
      "  输入 " + j.in + " · 输出 " + j.out + " · 聊过 " + j.sessions + " 次\n" +
      "  统计到：" + when(j.asOf);
  }
  if (name === "browse_plaza") {
    const q = new URLSearchParams();
    q.set("sort", a.sort === "hot" ? "hot" : "new");
    if (["run", "read", "view"].includes(a.type)) q.set("type", a.type);
    const j = await api("/api/community/list?" + q);
    let list = j.projects ?? [];
    if (a.onlyMine) list = list.filter((p) => p.author === j.me);
    if (!list.length) return a.onlyMine ? "你还没有发布过作品。" : "广场上还没有作品。";
    return "广场上" + (a.onlyMine ? "你发布过的" : "") + " " + list.length + " 件：\n" +
      list.map((p) => "  · [" + p.id + "] " + p.title + "　" + (p.type ?? "run") +
        "　作者 " + (p.authorName ?? p.author) + "　v" + (p.version ?? 1) +
        "　♥" + (p.likes ?? 0) + "　👁" + (p.views ?? 0) +
        "　" + (p.desc ? String(p.desc).slice(0, 40) : "")).join("\n") + "\n" +
      "看详情用 read_project，传 id。";
  }
  if (name === "read_project") {
    if (!a.id) throw new Error("要给我一个作品 id（从 browse_plaza 里拿）");
    const j = await api("/api/community/item?id=" + encodeURIComponent(String(a.id)));
    const p = j.project ?? {};
    return "【" + p.title + "】 作者 " + (p.authorName ?? p.author) + "　v" + (p.version ?? 1) +
      "　入口 " + (p.entry ?? "index.html") + "　" + (p.files ?? "?") + " 个文件\n" +
      (p.desc ? "说明：" + p.desc + "\n" : "") +
      "网址：/p/" + p.id + "\n" +
      "版本历史：" + ((p.history ?? []).map((h) => "v" + (h.v ?? h.version ?? "?") + " " + (h.note ?? "")).join("，") || "只有一版") + "\n" +
      "评论（" + (j.comments ?? []).length + "）：" +
      ((j.comments ?? []).map((c) => (c.authorName ?? c.author) + "：" + String(c.text ?? "").slice(0, 60)).join("；") || "还没有");
  }
  throw new Error("没有这个工具：" + name);
}

// ── MCP 协议本体（stdio：stdin 一行一个 JSON-RPC，stdout 一行一个回复）──
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const log = (...xs) => process.stderr.write("[platform-mcp] " + xs.join(" ") + "\n");

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handleLine(line);
  }
});
process.stdin.on("end", () => process.exit(0));

async function handleLine(line) {
  let msg; try { msg = JSON.parse(line); } catch { log("收到不是 JSON 的一行，忽略"); return; }
  const { id, method, params } = msg;
  // 通知（没有 id）不用回
  if (id === undefined || id === null) {
    if (method === "notifications/initialized" || method === "notifications/cancelled") log("已连接");
    return;
  }
  try {
    if (method === "initialize") {
      // 协议版本**原样回**：客户端只会接受自己支持的那几个，回声永远对得上
      const v = params?.protocolVersion ?? "2025-06-18";
      send({ jsonrpc: "2.0", id, result: {
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "platform", version: "1.0.0" },
      } });
      return;
    }
    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "ping") { send({ jsonrpc: "2.0", id, result: {} }); return; }
    if (method === "tools/call") {
      const name = params?.name;
      try {
        const text = await call(name, params?.arguments ?? {});
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      } catch (e) {
        // 工具自己的失败（钥匙没了/路径不合法/接口报错）—— 作为**结果**回给模型，
        // 让它能看见原因并自己改；当成协议错误抛出去，模型只会看到一句"工具炸了"
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "没做成：" + String(e?.message ?? e) }], isError: true } });
      }
      return;
    }
    // 其余（resources/prompts 之类）我们不支持，但也不能装死
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "不支持的方法：" + method } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
}
