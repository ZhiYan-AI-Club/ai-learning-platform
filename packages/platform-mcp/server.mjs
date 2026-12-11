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
import { fileURLToPath } from "node:url";

// ── 启动参数：由平台写进实例的 skin.patch.yml，一个实例一套 ──
const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const TOKEN_FILE = arg("--token-file", "");
const API = String(arg("--api", "http://127.0.0.1:9000")).replace(/\/+$/, "");
// 模型网关（llm-gateway，默认 9002）—— 和平台接口是**两个端口、同一把钥匙**。
// 为什么要单独一个地址：platform-mcp 最早只调平台业务接口（:9000），
// 而模型请求走的是网关（:9002）。ask_model 这个工具要的是后者，所以不能复用 API。
const LLM = String(arg("--llm", "http://127.0.0.1:9002")).replace(/\/+$/, "");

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

/**
 * 调**模型网关**（:9002）。和 api() 的差别不只是端口：
 *   · 额度用完时网关回 503，正文里是**给学生看的人话** —— 要原样转达，不能吞成"接口出错"；
 *   · 成功时响应头带 x-pool-channel / x-pool-fallback，把它读出来告诉学生"这次实际走了哪家"，
 *     否则学生以为自己在用 DeepSeek，其实被免费通道兜住了（网关的设计就是会静默换家）。
 * 超时给长一点：模型一跑就是几十秒，MCP 这条链路上面还有 dsh 在等。
 */
async function llm(pathname, { method = "GET", body, timeoutMs = 180000, billTo } = {}) {
  const t = readToken();
  if (!t) throw new Error(NO_KEY);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers = { authorization: "Bearer " + t };
    // 「这次花谁的额度」（2026-10-04 他要求）：缺省 = 调用者自己（学生）；
    // 传 "platform" = 平台买单（不占学生每日额度）。服务端只认 self / platform，
    // 传别的会被忽略并记回本人 —— 防止有人把账记到同学头上（见 llm-gateway 的 resolveBillTo）。
    if (billTo) headers["x-pool-bill-to"] = String(billTo);
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(LLM + pathname, {
      method, headers, signal: ac.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch {}
    if (!r.ok) {
      // 网关的人话优先（如"这条「稳定模式」今天的额度用完了…"），拿不到才退回通用说法
      throw new Error((j && j.error) || ("模型网关返回 " + r.status));
    }
    return { json: j ?? {}, headers: r.headers };
  } finally { clearTimeout(timer); }
}

const M = (n) => (Number(n) / 1e6).toFixed(2) + "M";
const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString("zh-CN", { hour12: false }) : "-");

// ── 工具清单（名字必须 ASCII，dsh 的模型接口只允许 [A-Za-z0-9_-]；描述用中文给学生看）──
const TOOLS = [
  {
    name: "publish_project",
    description: "把工作区里的一个文件或文件夹发布到平台「项目广场」，让同学能打开看。" +
      "一件作品最好是**一个文件夹**（里面有 index.html 和说明），这样别人点开就能玩。" +
      "发布成功后返回可分享的网址。同一个作品再发一次是发新版本，不是新建一个。" +
      "【多工作区】他可能有好几个工作区（比如「视频工作流开发」）。" +
      "path 默认按**主工作区**找；文件在别的工作区里时：① 先不填 ws 试一次，" +
      "工具若报「主工作区里没有」它会**自动列出他所有工作区**，照着挑一个填进 ws 再发一次。" +
      "也可以自己先调 /api/workspace/files 看每个文件属于哪个 ws。" +
      "【项目说明书】建议在项目文件夹里放一份 project.json（title / desc / entry / tags / need），" +
      "发布时平台会读它：tags 会显示在广场卡片上，need 是你申请的能力清单（如 save:user / memory / ai）。" +
      "没有它也能发（按最小能力给）。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区里的相对路径，比如 我的作品/贪吃蛇 或 2048.html（不要用绝对路径）" },
        ws: { type: "string", description: "哪个工作区（可选）。不填＝主工作区。可以填工作区 id，或它的标题（如「视频工作流开发」）。见 /api/workspace/files 的 workspaces 字段" },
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
    name: "my_feedback",
    // 为什么要有它（学生的真实问法）：「我上次提的那个怎么样了？」「管理员回我了吗？」
    // 没有这个工具时，助教只能猜或者让他自己去翻页面 —— 而他往往连自己提过什么都忘了。
    // ⚠️ 只看得到**这个学生自己提的**（服务端按登录账号过滤）。
    //    管理员的钥匙**永远不是管理员**（见 server/token-scope.mjs），所以读不到全班的反馈，
    //    这是有意的：那是管理页面的事，不该从工作台里漏出去。
    description: "看**本人**提过的反馈（含管理员的回复）。" +
      "什么时候用：他问「我上次提的那个怎么样了」「管理员回我了吗」，" +
      "或者你准备替他提一条新反馈之前，先看看是不是已经提过、有没有回复（别重复提）。" +
      "注意：只看得到他自己提的，看不到别人的。",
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
    name: "platform_manual",
    description: "读平台工具的用法说明（每个工具适合干什么、要哪些参数、谁花钱）。" +
      "准备调用任何 mcp__platform__* 工具前先调它 —— 别凭工具名猜参数。内容就是平台文档 #tool-ref 那一节。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ask_model",
    // ── 描述里必须**事先注明**扣谁的额度（2026-10-04 他要求："事先要注明一下"）──
    // 他的口径：「如果它里面的AI能力走的是平台的模型，那么就默认……今天我小明用了这个AI工具，
    // 那我就扣小明的额度」—— 也就是**谁用扣谁**，不用让调用方去选。
    // 所以这段文案要做三件事，缺一件都会让学生事后才发现被扣了：
    //   ① 说清扣谁的（用的人自己）；② 说清还能走免费（慢一点）；③ 说清共用同一份额度。
    description: "直接问**平台的模型池**一个问题，把模型的回答拿回来。" +
      "用途：当你想让另一个模型帮忙看看（换个思路、当第二意见、跑一段长推理），" +
      "或者想验证自己写的程序调用平台接口是否正确时用它。" +
      "【先说明白】这是**平台的模型**，所以**扣的是你自己的额度** —— " +
      "和你直接在对话框里聊天共用同一份（每人每天一份，第二天早上 8 点恢复）。" +
      "谁用扣谁：你用就扣你的，不会扣到同学头上。" +
      "【怎么选】默认 pool=免费模式：只用**开发池**（Agnes 3.0 Flash / 魔搭 DeepSeek-V4.1-Flash），" +
      "**绝不会用付费模型**，所以一分钱不花；但慢一些，而且它们都扛不住时会直接报错（不会偷偷换成付费的）。" +
      "要快、要稳就用 pool-paid=稳定模式（DeepSeek V4.1 Flash，扣你的付费额度）；" +
      "pool-paid-think=稳定模式·开思考（更慢更贵，难题用）。" +
      "日常小问答/小脚本要更快：写 **api**（API 池：Groq gpt-oss-20b / 智谱 GLM-4.7-Flash / OpenRouter）——" +
      "它**不适合改代码、多步 agent、长上下文**，那些请用 pool 或 pool-paid。" +
      "【指定通道】想「就用某一个模型」时，model 写 ch:<通道id>：" +
      "开发池 ch:agnes（实测扛 32 万 token、能看图、约 0.5~0.9 秒）、ch:modelscope（质量好、慢）；" +
      "API 池 ch:groq（最快）、ch:zhipu（会调工具）、ch:openrouter（垫底）；稳定 ch:deepseek。" +
      "不点名就按路线默认的顺序挑。" +
      "【注意】别把它放进循环里刷 —— 那是真的在花额度（每分钟还有次数上限，超了会 429）。" +
      "【联网】要它先上网查再答，加 搜索:true（模型自己决定搜什么、搜几轮，回答后面附来源；搜索按次计费）。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "要问的内容（也可以传 messages）" },
        messages: {
          type: "array",
          description: "完整的对话消息数组（[{role,content}]），要自己控制多轮上下文时用它；和 prompt 二选一",
          items: {
            type: "object",
            properties: {
              role: { type: "string", enum: ["system", "user", "assistant"] },
              content: { type: "string" },
            },
            required: ["role", "content"],
          },
        },
        model: { type: "string",
          // ⚠️ 这里**不能**只写 enum：他要求"模型名字也可以自己指定，免费池子里一个特定的模型"。
          //    所以改成"枚举 + ch:<通道id>"两种写法，枚举部分仍列在 description 里给模型看。
          description: "走哪条路线或哪条通道。路线：pool=免费模式（默认，开发池 Agnes/魔搭，慢但一分钱不花）；" +
            "pool-free=纯免费；pool-paid=稳定模式 DeepSeek V4.1 Flash（快，扣你的额度）；" +
            "pool-paid-think=稳定+开思考；api/api-light=API 池（Groq/智谱/OpenRouter，适合日常问答，不扛开发）。" +
            "也可以点名**具体的通道**：写成 ch:<通道id>，例如 ch:agnes、ch:modelscope、ch:groq、ch:deepseek —— " +
            "适合「我就想用魔搭试一次」或某家出问题要单独验证时。可用 id 见 /v1/pool 的 namedChannels。" },
        maxTokens: { type: "number", description: "最多生成多少 token（默认 2048）" },
        temperature: { type: "number", description: "0~2，越低越稳（默认不传，由上游决定）" },
        system: { type: "string", description: "系统提示词（想给模型定个角色时用）" },
        "搜索": { type: "boolean", description: "true = 让模型自己联网搜（最多 3 轮 / 6 次），回答后面会附来源。" +
          "搜索按次计费，账记在 billTo 那一方（默认你自己）。要最新事实/出处/价格时再开，闲聊别开。" },
        billTo: { type: "string", enum: ["self", "platform"],
          description: "这次花谁的额度。self=你自己的每日额度（默认）；" +
            "platform=平台买单（不占你的额度，适合平台自己的批量任务）。" +
            "只能填这两个值 —— 填别人的账号会被忽略并记回你自己。" },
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
  {
    name: "project_memory",
    description: "读/写**这个项目在服务器上的长期存储**（跨会话记忆）。" +
      "把「这个项目是干嘛的、踩过什么坑、下次注意什么」写进去；下次接着做这个项目时先 list + read 一遍，" +
      "就不用从头摸索。文件放哪、放几个都随你，建议先写一个 memory.md。" +
      "单个文件 ≤ 256KB；存储额度按账号算（默认 20MB），不够时平台会提示去申请。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read", "write", "delete"], description: "要做什么" },
        id: { type: "string", description: "广场作品 id（p-xxxx）。不知道就填 title" },
        title: { type: "string", description: "作品标题（在你名下唯一时可用）" },
        path: { type: "string", description: "存储里的相对路径，如 memory.md 或 notes/plan.md" },
        content: { type: "string", description: "write 时写什么（纯文本）" },
      },
      required: ["action"],
    },
  },
];

const MANUAL_URI = "platform://tools/manual";
const MANUAL_PATH = fileURLToPath(new URL("../../web/docs.html", import.meta.url));

/**
 * 说明书正文：**先问平台**（/api/tool-manual），平台接口不可用才退回读本地文件。
 *
 * ⚠️ 为什么不能只读文件（2026-11-07 真事故）：MCP 跑在容器里，容器只挂了
 *   /opt/ai-platform/{packages,data} —— `web/` 不存在，下面那个 ../../web/docs.html
 *   在容器里是 ENOENT，`platform_manual` 和 `platform://tools/manual` 全都会失败。
 *   而我在宿主机上起进程自测是好的，所以一直没发现。平台接口那条路对容器无感。
 */
async function toolManual() {
  try {
    const j = await api("/api/tool-manual");
    if (j && typeof j.text === "string" && j.text.trim()) return j.text;
  } catch { /* 平台没起来 / 老版本没有这个接口 → 退回读文件（本地开发时靠这条）*/ }
  return toolManualFromFile();
}

function toolManualFromFile() {
  const html = fs.readFileSync(MANUAL_PATH, "utf8");
  const start = html.indexOf('<section id="tool-ref">');
  if (start < 0) throw new Error("平台工具说明书章节不存在");
  const end = html.indexOf("</section>", start);
  if (end < 0) throw new Error("平台工具说明书章节未闭合");
  return html.slice(start, end + 10)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
}

/**
 * 「让模型自己联网搜」（2026-11-07 加，他要的「AI 自己决定搜不搜」）。
 * 网关自己的 /v1/tools/search（按次计费、有每日次数闸）当工具用；循环在这边跑：
 * 模型要搜 → 这边去搜 → 把结果塞回去再让它答。和网页里 `问AI({搜索:true})` 是同一套规矩。
 */
const WEB_SEARCH_TOOL = { type: "function", function: {
  name: "web_search",
  description: "联网搜索。需要最新事实、出处、价格、版本号时先搜再说；返回标题/链接/摘要/日期。",
  parameters: { type: "object", properties: {
    query: { type: "string", description: "搜索词" },
    count: { type: "number", description: "要几条，默认 8" },
  }, required: ["query"] },
} };

/** 每个工具：跑一下，把结果整理成**给人看的中文**（模型直接转述就够，不用再加工）*/
async function call(name, a = {}) {
  if (name === "publish_project") {
    if (!a.path) throw new Error("要给我一个工作区里的路径（比如 我的作品/贪吃蛇）");
    const body = { path: String(a.path), title: a.title, desc: a.desc, type: a.type };
    if (a.ws) body.ws = String(a.ws);
    let j;
    try {
      j = await api("/api/community/publish", { method: "POST", body });
    } catch (e) {
      // ── 「文件不存在」时**自己去看一眼**，别把一句干巴巴的报错丢回给 AI（2026-10-06）──
      // 实据：有同学把作品放在**子工作区**（「视频工作流开发」）里，
      //   而发布默认只找主工作区 → 反复报"这个文件/文件夹不存在"，
      //   他连试 4 种写法（文件夹/单文件/ASCII 副本/软链接）全失败，因为他不知道要指定工作区。
      //   软链接那条尤其冤：safeWorkspacePath 的 realpath 检查**故意**拒绝指向工作区外的链接
      //   （防的是"软链接偷别人文件"），所以顺着他的思路试多久都没用。
      // 这里做的是：报错时顺手查一下他有哪些工作区，**把可选项直接列给他**，
      //   他（或 AI）照着填一次 ws 就能成功，不用自己猜。
      if (/不存在/.test(String(e.message ?? "")) && !a.ws) {
        let extra = "";
        try {
          const l = await api("/api/workspace/files");
          const ws = l.workspaces ?? [];
          if (ws.length > 1) {
            extra = "\n⚠️ 他有 " + ws.length + " 个工作区 —— 发布默认只找**主工作区**，" +
              "文件很可能在别的里面。把 ws 填成下面某一个再发一次：\n" +
              ws.map((w) => "  · ws=\"" + (w.title || w.id) + "\"" + (w.primary ? "（主工作区，=不填）" : "")).join("\n");
            // 该路径名在哪个工作区里出现过？直接点出来，省得再猜
            const name = String(a.path).replace(/\/+$/, "").split("/").filter(Boolean).pop();
            const hit = (l.files ?? []).filter((f) => String(f.name).replace(/\/+$/, "").split("/").filter(Boolean).pop() === name);
            if (hit.length) {
              const owners = [...new Set(hit.map((f) => f.wsTitle || f.ws))];
              extra += "\n✅ 顺带查到：名字叫「" + name + "」的东西在 **" + owners.join(" / ") + "** 里 —— " +
                "八成就是它，填对应的 ws。";
            }
          }
        } catch { /* 查不到就算了，原来的报错照样抛出去 */ }
        throw new Error(String(e.message ?? e) + extra);
      }
      throw e;
    }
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
  if (name === "my_feedback") {
    const j = await api("/api/my-feedback");
    const list = j.items ?? [];
    if (!list.length) {
      return "他还没提过反馈。\n" +
        "  要是他有意见想反映，你可以用 send_feedback 替他提一条（提之前先跟他说一声）。";
    }
    // 按"有没有回复"排前面 —— 他最关心的就是"回了没有"
    const answered = list.filter((x) => x.reply);
    const waiting = list.filter((x) => !x.reply);
    const one = (x) => {
      const head = "· " + String(x.text).slice(0, 60) + (String(x.text).length > 60 ? "…" : "");
      const meta = "  " + when(x.at) + (x.done ? " · 已处理" : "");
      if (!x.reply) return head + "\n" + meta + "\n  ⏳ 还没有回复";
      return head + "\n" + meta + "\n  ✅ 管理员回复（" + when(x.repliedAt) + "）：" + String(x.reply);
    };
    const lines = [];
    lines.push("他提过的反馈：共 " + list.length + " 条（有回复 " + answered.length + " 条）");
    if (answered.length) lines.push("");
    if (answered.length) lines.push("【有回复的】");
    for (const x of answered) lines.push(one(x));
    if (waiting.length) lines.push("");
    if (waiting.length) lines.push("【还在等的】");
    for (const x of waiting) lines.push(one(x));
    lines.push("");
    lines.push("（只看得到他自己提的。要提新的就用 send_feedback —— 提之前先跟他说一声。）");
    return lines.join("\n");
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
  if (name === "project_memory") {
    const q = new URLSearchParams();
    if (a.id) q.set("id", String(a.id));
    if (a.title) q.set("title", String(a.title));
    if (!a.id && !a.title) throw new Error("要告诉我是哪个项目：填 id（p-xxxx）或者 title（作品标题）");
    const action = String(a.action || "read");
    const MB = (n) => (Number(n) / 1024 / 1024).toFixed(1) + "MB";
    if (action === "list") {
      const j = await api("/api/community/memory?" + q.toString());
      const files = j.files ?? [];
      const head = "项目存储额度 " + MB(j.quota) + "，已用 " + MB(j.used?.total ?? 0) + "。";
      return head + "\n" + (files.length
        ? "里面有这些文件：\n" + files.map((f) => "  · " + f.path + "（" + f.bytes + " 字节）").join("\n")
        : "还是空的。用 action=write、path=memory.md 写第一条笔记吧。");
    }
    if (action === "read") {
      if (!a.path) throw new Error("read 要给我 path");
      q.set("path", String(a.path));
      const j = await api("/api/community/memory?" + q.toString());
      return "【" + a.path + "】\n" + String(j.content ?? "");
    }
    if (action === "write") {
      if (!a.path) throw new Error("write 要给我 path（比如 memory.md）");
      const body = { path: String(a.path), content: String(a.content ?? "") };
      if (a.id) body.id = String(a.id);
      if (a.title) body.title = String(a.title);
      const j = await api("/api/community/memory", { method: "POST", body });
      return "写好了：" + j.path + "（这个账号现在用了 " + MB(j.used) + " / " + MB(j.quota) + "）";
    }
    if (action === "delete") {
      if (!a.path) throw new Error("delete 要给我 path");
      const body = { path: String(a.path), delete: true };
      if (a.id) body.id = String(a.id);
      if (a.title) body.title = String(a.title);
      await api("/api/community/memory", { method: "POST", body });
      return "删掉了：" + a.path;
    }
    throw new Error("action 只认 list / read / write / delete");
  }
  if (name === "platform_manual") return await toolManual();
  if (name === "ask_model") {
    // ── 组 messages：prompt / messages 二选一，system 可另挂 ──
    let msgs;
    if (Array.isArray(a.messages) && a.messages.length) {
      msgs = a.messages.map((m) => ({ role: String(m?.role ?? "user"), content: String(m?.content ?? "") }));
    } else if (a.prompt) {
      msgs = [{ role: "user", content: String(a.prompt) }];
    } else {
      throw new Error("要给我 prompt（一句话）或者 messages（完整对话数组），两个都没有就没法问。");
    }
    if (a.system) msgs = [{ role: "system", content: String(a.system) }, ...msgs];

    // ── 当前日期（2026-11-07 加；同日改成"只补到天、补在提问末尾"）──
    // 模型不知道自己处在哪一年时，会把 2026 的事答成"还没发生"，连搜索都不去搜。
    // ⚠️ 不能写进 system 提示：那等于每次请求都改前缀，上游的提示词缓存全废（他明确要求别这么干）。
    //   补在最后一条 user 消息末尾：前面的历史原样不动，缓存照中；而且只到「天」，一天才变一次。
    // 用北京时间：容器时区不保证是 UTC+8，这里显式指定。
    const 部位 = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const 取 = (t) => (部位.find((x) => x.type === t) || {}).value || "";
    const 今天 = 取("year") + "年" + Number(取("month")) + "月" + Number(取("day")) + "日";
    const 日期行 = "（当前日期：" + 今天 + "）";
    let 已补 = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.role !== "user") continue;
      msgs[i] = { ...msgs[i], content: String(msgs[i].content || "") + "\n\n" + 日期行 };
      已补 = true;
      break;
    }
    if (!已补) msgs = [...msgs, { role: "user", content: 日期行 }];

    // 路线白名单：只认网关认识的这四条，别让模型自己编一个名字
    // （网关对不认识的名字会**悄悄走付费兜底**，那不是学生想要的）
    // ⚠️ pool-free 也要放进来：它是"纯免费"那条（只含 free、连付费候选都没有）。
    //    和 pool 的区别：pool 是免费优先但**候选里本来就没有付费**（freeOnlyRoutes 会把付费摘掉），
    //    两者现在行为一致；留着 pool-free 是为了将来万一放宽 pool 时，"纯免费"这个选项还在。
    const ROUTES = ["pool", "pool-free", "pool-paid", "pool-paid-think", "pool-test", "api", "api-light"];
    // 「点名某一条通道」（2026-10-04 他要求）：model 写 `ch:<通道id>`，例如 ch:modelscope / ch:zhipu。
    // 为什么放行：免费池里好几家（魔搭/智谱/OpenRouter）质量和速度差很多，
    //   学生想"就用魔搭试一次"时现在只能靠路由顺序碰运气 —— 点名才可控。
    // ⚠️ 只放 `ch:` 前缀的 ASCII id（[A-Za-z0-9_-]），别的字符一律不认，
    //    免得有人往里塞路径/命令；具体存不存在由**网关**校验（它才认识自己有哪些通道）。
    const NAMED = /^ch:[A-Za-z0-9_-]{1,40}$/;
    const model = ROUTES.includes(a.model) ? a.model
      : (NAMED.test(String(a.model ?? "")) ? String(a.model) : "pool");
    const body = { model, messages: msgs, max_tokens: Number(a.maxTokens) > 0 ? Number(a.maxTokens) : 2048 };
    if (typeof a.temperature === "number") body.temperature = a.temperature;

    // 花谁的额度：只认 self / platform（别的值服务端会忽略并记回本人）
    const billTo = a.billTo === "platform" ? "platform" : "self";

    // ── 联网搜索（2026-11-07 他要的「AI 自己决定搜不搜」）──
    // 搜索:true 时给模型一个 web_search 工具，它决定搜什么、搜几轮；这边去调网关的
    // /v1/tools/search（按次计费，账记在 billTo 那一方），把结果回填后再让它答。
    // 上限：3 轮 / 6 次 —— 和网页里的 `问AI({搜索:true})` 一致，别让它无限刷。
    const wantSearch = a.搜索 === true || a.web_search === true;
    const sources = [];
    let json, headers;
    if (!wantSearch) {
      ({ json, headers } = await llm("/v1/chat/completions", { method: "POST", body, billTo }));
    } else {
      const convo = msgs.slice();
      let rounds = 0, calls = 0;
      for (;;) {
        const r = await llm("/v1/chat/completions", { method: "POST", body: { ...body, messages: convo, tools: [WEB_SEARCH_TOOL] }, billTo });
        json = r.json; headers = r.headers;
        const m = json?.choices?.[0]?.message ?? {};
        const tc = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        if (!tc.length) break;
        // 只跑我们给的那个工具；模型要是叫了别的东西，就把这轮回复原样交回去（别瞎猜）
        if (tc.some((c) => c?.function?.name !== "web_search")) break;
        if (rounds >= 3 || calls + tc.length > 6) break;
        convo.push({ role: "assistant", content: m.content ?? null, tool_calls: tc });
        for (const c of tc) {
          const args = (() => { try { return JSON.parse(c.function?.arguments || "{}") || {}; } catch { return {}; } })();
          try {
            const q = String(args.query ?? "").trim();
            const s2 = await llm("/v1/tools/search", { method: "POST", billTo, timeoutMs: 30000,
              body: { query: q, count: Number(args.count) > 0 ? Math.min(Number(args.count), 20) : 8 } });
            const results = Array.isArray(s2.json?.results) ? s2.json.results : [];
            for (const x of results) sources.push({ title: x.title ?? "", url: x.url ?? "", snippet: x.snippet ?? "", date: x.date ?? "" });
            convo.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(results).slice(0, 4000) });
          } catch (e) {
            // 搜索失败不该把整轮炸掉：把原因回填给模型，让它照现有信息答
            convo.push({ role: "tool", tool_call_id: c.id, content: "搜索失败：" + String(e?.message ?? e) });
          }
        }
        calls += tc.length; rounds++;
      }
    }
    const ch = headers.get("x-pool-channel") ?? "?";
    const fell = headers.get("x-pool-fallback");
    const usedModel = json?.model ?? body.model;

    // 正文可能为空（思考型模型把额度烧在思考上很常见）——那**不是成功**，要说清楚
    const content = String(json?.choices?.[0]?.message?.content ?? "").trim();
    const reasoning = String(json?.choices?.[0]?.message?.reasoning_content ?? "").trim();
    if (!content) {
      throw new Error("模型这次只回了空正文（上游 " + ch + "）。" +
        (reasoning ? "它把额度烧在思考上了（思考 " + reasoning.length + " 字）—— 把 maxTokens 调大再试。" :
          (wantSearch ? "开了搜索时常见于「搜完还没来得及答」—— 把 maxTokens 调大，或换个更稳的路线（pool-paid）再试。" :
            "把 maxTokens 调大、或者 model 换成 pool-paid 再试。")));
    }

    const u = json?.usage ?? {};
    const lines = [
      content,
      "",
      "──",
      "路线 " + model + "　实际通道 " + ch + "　模型 " + usedModel,
      // 花的是谁的额度 —— 学生问"怎么我的额度少了"时，这一行就是答案
      // ⚠️ 这里比的必须是**网关回的台账账号名**（"__platform__"），不是请求参数名（"platform"）。
      //    2026-10-04 自测抓到的自己的 bug：比错了值 → 平台买单也显示成"你自己的账号"，
      //    正好把这一行要回答的问题答反。
      "额度记在：" + (headers.get("x-pool-billed-to") === "__platform__" ? "平台（没占你的）" : "你自己的账号"),
    ];
    if (fell) lines.push("⚠️ 前面几家没成，实际是从 " + fell + " 换过来的");
    if (u.prompt_tokens !== undefined) {
      lines.push("本次用量：输入 " + (u.prompt_tokens ?? 0) + " · 输出 " + (u.completion_tokens ?? 0) + " token");
    }
    if (sources.length) {
      lines.push("", "联网检索来源（照抄给学生看时用得上）：");
      const seen = new Set();
      for (const x of sources) {
        if (!x.url || seen.has(x.url)) continue;
        seen.add(x.url);
        lines.push("- " + String(x.title || x.url) + " " + x.url);
        if (seen.size >= 5) break;
      }
    }
    return lines.join("\n");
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
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: "platform", version: "1.0.0" },
        instructions: "平台工具使用规则：准备调用任何 mcp__platform__* 工具前，先读取 MCP resource platform://tools/manual。它是当前平台文档的工具参数章节；按其中的适用场景、参数和调用顺序操作。发布作品前必须先征求用户同意。",
      } });
      return;
    }
    if (method === "resources/list") {
      send({ jsonrpc: "2.0", id, result: { resources: [{ uri: MANUAL_URI, name: "平台工具说明书", description: "平台 MCP 工具的适用场景、参数和调用规则；调用任何平台工具前先读。", mimeType: "text/plain" }] } });
      return;
    }
    if (method === "resources/read") {
      if (params?.uri !== MANUAL_URI) throw new Error("没有这份说明书：" + String(params?.uri ?? ""));
      const text = await toolManual();
      send({ jsonrpc: "2.0", id, result: { contents: [{ uri: MANUAL_URI, mimeType: "text/plain", text }] } });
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
