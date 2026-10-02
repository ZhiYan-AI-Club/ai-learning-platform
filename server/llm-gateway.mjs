/**
 * 「免费模型路由池」网关 —— 模型请求的统一入口。
 *
 * 为什么要有它（一句话）：**免费通道会随时死掉、额度会用完、价钱差 200 倍**；
 * 只有一个中间层，才能在一处做"免费优先 → 付费兜底 → 换一家重试 → 记账"。
 * 具体动机与设计见 doc/模型通道与额度.md。
 *
 * 形态：
 *   容器里的 dsh ── baseURL 指过来 ──> 本网关 ──┬─> 免费通道（智谱 GLM-4-Flash …）
 *                                              ├─> 付费通道（deepseek-flash）
 *                                              └─> （学生自带钥匙不走这里）
 *   鉴权：用实例那把平台钥匙（platform.token，同一个身份体系）
 *   记账：data/usage/<账号>/<日期>.jsonl，一行一次请求（含缓存命中/未命中/输出 + 价格点数）
 *
 * 设计取舍：
 *   · **零依赖**：只用 node 内置 http/fetch/fs —— 平台一贯风格，服务器上不会因装包失败起不来。
 *   · **只加载有钥匙的通道**：配了 5 家、只给了 1 把钥匙 → 就只启用 1 家（其余在 /v1/pool 里说明原因）。
 *   · **不编模型名**：默认配置里只放**已核实**的通道（智谱 GLM-4-Flash 官方免费；
 *     deepseek 付费兜底用现成钥匙）。其余通道留好位置但默认关着，等拿到钥匙再按各家控制台的模型名填。
 *   · **上游原样透传**：请求体只改 model 字段；流式(SSE)原样转发，只在旁边偷看 usage。
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
// 按账号的额度覆盖（管理员在管理页设的）—— 见 quota-admin.mjs 顶部说明
import { effectiveCap, quotaOf } from "./quota-admin.mjs";

/** 默认池配置（可以用 data/platform/llm-pool.json 覆盖，改完不用发版） */
export const DEFAULT_POOL = {
  note: "通道按顺序尝试；只有 enabled!==false 且环境变量里有钥匙的通道才会启用。模型名以各家控制台为准。",
  // ── 「思考」总开关（2026-09-27 他拍板：「把思考关了」）──
  //   "off"（默认）= 网关替所有通道显式发 `thinking:{type:"disabled"}`，学生这边彻底不思考；
  //   "default"    = 原样透传（谁想开谁自己发思考参数）。
  // 为什么非得网关来关：dsh 的 `reasoningEffort: off` 在 pi-ai 里被夹成 undefined —— **一个参数都不发**，
  //   而 DeepSeek / 魔搭这类模型**默认就会思考**。2026-09-27 拿三家真 key 各发一次实测：
  //     · 不带参数：DeepSeek 思考 84 字、魔搭思考 92 字（魔搭还不返回 reasoning_tokens，台账里看着像 0）；
  //     · `thinking:{type:"disabled"}`：**三家都 200 且思考清零** ← 选它；
  //     · `reasoning_effort:"off"`：DeepSeek **422 拒**（它只认 none/minimal/low/…/max）；
  //     · `enable_thinking:false`：魔搭有效、**DeepSeek 无效**（照样思考）。
  // 通道可以单独覆盖：给某条通道加 `thinking: "default"` 就让它自己决定。
  thinking: "off",
  channels: [
    // ── 2026-09-27 他拍板：**免费第一顺位给魔搭**（质量优先）──
    // 理由（tools/free-probe.mjs 实测）：同样的推理题，魔搭 3/3 对、智谱 3/3 错（0.3s 但答错）。
    // 对学习平台来说，"快 2 秒但答案是错的"比"慢 2 秒但答对"糟得多。
    // 代价两条，都能自动兜住：① 短问答每题慢 ~2s；② 它每天约 2000 次免费额度，用完 429 → 自动回落智谱。
    // 上限他定的仍是 **6 万**（"6w 够了"）——不往上抬，避免上游因上下文过长白等一轮再回落付费。
    { id: "modelscope", kind: "free", label: "魔搭 ModelScope（每日免费额度）", enabled: true,
      baseURL: "https://api-inference.modelscope.cn/v1", apiKeyEnv: "MODELSCOPE_API_KEY",
      // 实测（2026-09-26，绑定阿里云+实名后）：模型全部可用（此前 401 要求绑定阿里云），
      // 但**只有 DeepSeek-V4.1-Flash 真会调工具**（强制 tool_choice=required 也照调）；
      // 更快的 EA-29B-A4B(360ms)/LongCat-Flash-Lite(378ms) 都拒绝调工具 → agent 用不了。
      model: "deepseek-ai/DeepSeek-V4.1-Flash",
      // 2026-09-26 夜：免费通道能扛的上限抬到 6 万（原来 1.2 万）——"大活儿也先走免费"。
      maxPromptTokens: 60000,
      // 每日免费调用额度（2026-09-27 查实，两个来源对上：阿里云开发者社区《…注册就送每日2000次调用！》
      // + 第三方接入指南的「免费额度与限制」表）。
      // ⚠️ 这是**按账号/Key** 算的，而**全班共用同一把 key** → 2000/天是**全平台共享**，不是每人 2000。
      // 接口本身不返回额度响应头（真发请求验过），所以数字只能查文档。见 doc/模型通道与额度.md §10。
      dailyQuota: 2000,
      applyUrl: "https://modelscope.cn/my/myaccesstoken" },
    // 智谱：**快的兜底**（原先的免费第一顺位，09-27 让位给魔搭）。
    // 实测（2026-09-26，同一把 key）：glm-4-flash-250414 = 270ms 且支持工具调用；
    // glm-4-flash = 1100ms；glm-4.7-flash 返回 429「访问量过大」（就是"卡"的来源）；
    // glm-5.3-flash / glm-4-air 要余额。选最快的那个。
    // ⚠️ 它做不来多步推理（实测 3 次全错）——留着是因为快：魔搭额度用完时它顶上，短问答照样能用。
    { id: "zhipu", kind: "free", label: "智谱 GLM-4-Flash（官方免费）",
      baseURL: "https://open.bigmodel.cn/api/paas/v4", apiKeyEnv: "ZHIPU_API_KEY", model: "glm-4-flash-250414",
      // 免费只管**日常小问答**：请求一大就退出参选，自动落到付费兜底（2026-09-26 定）
      maxPromptTokens: 12000,
      applyUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys" },
    // ❌ 2026-09-26 实测（带真 key 发请求）：400 "User location is not supported for the API use."
    // —— **香港不在 Gemini 支持的地区里**。未带 key 时它回 403，看着像"可达"，其实不行：
    // 判断"能不能用"**必须用真 key 发一次真请求**（这次就是只看了未带 key 的响应，害我推荐错了两次）。
    // 要想用它，只能给服务器挂一个"支持地区"的出口（本机代理帮不上，调用是服务器发起的）。
    { id: "gemini", kind: "free", label: "Google Gemini（❌ 不支持本地区，别用）", enabled: false,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", apiKeyEnv: "GEMINI_API_KEY", model: "",
      applyUrl: "https://aistudio.google.com/apikey" },
    // ❌ 2026-09-26 实测：api.groq.com / console.groq.com 对本机与服务器**都返回 403 Forbidden**
    // （机房出口被封），拿到 key 也用不了 —— 留在这只是记着"别再来一轮"。
    { id: "groq", kind: "free", label: "Groq（❌ 本环境 403，别用）", enabled: false,
      baseURL: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY", model: "",
      applyUrl: "https://console.groq.com/keys" },
    // ❌ 同上：api.cerebras.ai 返回 403（Cloudflare 拦）
    { id: "cerebras", kind: "free", label: "Cerebras（❌ 本环境 403，别用）", enabled: false,
      baseURL: "https://api.cerebras.ai/v1", apiKeyEnv: "CEREBRAS_API_KEY", model: "",
      applyUrl: "https://cloud.cerebras.ai/" },
    // ⚠️ 2026-09-27 实测（tools/free-probe.mjs，走网关，学生路径）：这条**从免费链路里挪到最后**。
    //   · 它是个"闷头推理"的模型：问"1+1"要烧 650~900 个 reasoning token 才开口，3.6~5s 才出正文；
    //   · max_tokens 给小了（agent 里很常见）→ HTTP 200 但 **content 是空字符串**，
    //     学生看到的就是"AI 回了我一片空白"（网关按 200 判成功，不会自动换下一家）；
    //   · 同一个推理题直连 3 次都是空的，而智谱 0.3s、魔搭 2.3s 都能出正文。
    // 留着它是因为"免费 + 会调工具"这一点仍然稀缺；但只在前面两条都不可用时才轮到它。
    { id: "openrouter", kind: "free", label: "OpenRouter（:free 模型，垫底）", enabled: true,
      baseURL: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY",
      maxPromptTokens: 12000,
      // 2026-09-26 的选型：17 个 :free 里多数要么 403/429、要么根本不会调工具
      // （cohere/north-mini、liquid/lfm-2.5）。
      // ⚠️ 2026-09-29：「测试线路」按钮抓到 `ling-3.0-flash-fin:free` 已经**不再免费**
      // （404「This model is unavailable for free」）—— 配置看着好好的、上游其实早死了。
      // 换成同门新版 `ling-3.0-flash-sante:free`（实测：调工具 ✔、多步推理 ✔、约 1~2s）。
      model: "inclusionai/ling-3.0-flash-sante:free",
      freeOnly: true,                     // 只许用 :free 结尾的（免得误测/误用收费模型）
      applyUrl: "https://openrouter.ai/keys" },
    // ✅ 2026-09-26 实测：/models 未带 key 就返回 200（可达）。免费额度按它自己的政策。
    { id: "nvidia", kind: "free", label: "NVIDIA NIM（免费额度）", enabled: true,
      baseURL: "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", model: "",
      applyUrl: "https://build.nvidia.com/" },
    // ✅ 实测可达（401 = 只差 key），国内线路；免费额度要实名。
    { id: "siliconflow", kind: "free", label: "硅基流动 SiliconFlow", enabled: true,
      baseURL: "https://api.siliconflow.cn/v1", apiKeyEnv: "SILICONFLOW_API_KEY", model: "",
      applyUrl: "https://cloud.siliconflow.cn/account/ak" },
    // 2026-10-02 他拍板：「稳定通道只要一个模型就可以了，就是 DeepSeek V4.1」
    //   —— 于是这是**唯一**一条 kind: "paid" 的通道。凡是"稳定"的路线都只走它，不再到处兜底。
    //   实测（同一天）：deepseek-flash 的 /models 自报 default_level=high，
    //   也就是 DeepSeek-V4.1-Flash；报价见下面的 prices 表。
    { id: "deepseek", kind: "paid", label: "DeepSeek V4.1（稳定通道 · 唯一一家）",
      baseURL: "https://api.deepseek.com", apiKeyEnv: "DEEPSEEK_API_KEY", model: "deepseek-flash",
      // 实测（2026-09-26）：思考模式下它**不接受** tool_choice="required"（HTTP 400
      // "Thinking mode does not support this tool_choice"），但 auto 会正常调工具。
      // 标上这个，网关会把 required 降级成 auto —— 否则万一客户端发 required，这条泳道就白挂了。
      noToolChoiceRequired: true,
      applyUrl: "https://platform.deepseek.com/api_keys" },
    // ── 2026-09-28 他拍板：把「最新模型」单开一条**测试路由**（不混进免费/付费主链）──
    // 模型：stealth/space-bunny-alpha（2026-09-23 上架，OpenRouter 免费）。
    // 实测（2026-09-27，平台那 5 道标准题）：工具调用 / 多步推理 / 写代码 / 严格 JSON / 4 万字长文定位
    //   **5/5 全对**，1.5~6.2s；1M 上下文，还支持图片+视频输入。质量跟魔搭一个档。
    // ⚠️ 两条必须让学生知道，所以 route 名、模型名、usageNote 都写清楚：
    //   ① **它关不掉思考** —— OpenRouter 直接 400「Reasoning is mandatory for this endpoint and cannot be disabled」；
    //      网关发的 thinking:{type:"disabled"} 它也不认（OpenRouter 认的是 reasoning/*）。所以这条通道
    //      显式写 thinking: "default"：不假装关、就是会想。默认路 pool/pool-paid 的"全局关思考"不受影响。
    //   ② 它是**匿名 stealth 模型、is_moderated:false** —— 学生发的内容**可能被上游用于测试/模型改进**。
    //      所以只放在独立的测试路由里（学生要自己选），绝不进默认路。
    { id: "space-bunny", kind: "test", label: "🧪 新模型测试 Space Bunny Alpha", enabled: true,
      baseURL: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY",
      keyId: "openrouter",   // 复用 OpenRouter 那把钥匙（llm-keys.json 里存的名字是 openrouter，不是 id）
      model: "stealth/space-bunny-alpha",
      thinking: "default",   // 见上面注释：它关不掉思考，别发它不认的 thinking 参数
      usageNote: "匿名测试模型：你发的内容可能被上游用于测试或模型改进，请勿输入隐私、密码或真实身份信息。",
      applyUrl: "https://openrouter.ai/models/stealth/space-bunny-alpha" },
  ],
  // 模型名 → 用哪些 kind 的通道（顺序即优先级）。dsh 那边把 model 填成 pool / pool-free / pool-paid
  // pool-test / test = 只走「测试」通道（目前就 space-bunny 那条，见上面注释）
  // pool-paid-think = 与 pool-paid 同链路（只走付费），差别只在**开思考**（见下面 routeThinking）
  routes: { pool: ["free", "paid"], auto: ["free", "paid"], "pool-free": ["free"], "pool-paid": ["paid"], "pool-paid-think": ["paid"], "pool-test": ["test"], test: ["test"] },
  // ── 额度用完时，「稳定」那两条路**不许被免费通道兜底**（2026-10-02 他定的）──
  // 他的原话：「稳定通道只要一个模型就可以了，就是 DeepSeek V4.1」。
  //
  // 默认行为（不在这里列出的路线）是 2026-09-27 那次真事故修出来的：额度用完就**降级到免费**，
  // 宁可慢也不掐断活。这条对默认路（pool）仍然成立 —— 它本来就在免费上跑。
  // 但「稳定模式」是学生**明确选了"我要稳、我要快"**才走的：那时候把他悄悄甩到免费小模型上，
  // 等于骗他 —— 他还以为在用 DeepSeek V4.1。所以这两条路改成**明说**（503 + 人话），
  // 让他自己决定是等额度、还是切回「混合模式」。要找回旧的"温柔降级"就删掉下面这两行。
  "routeFallbackTo": { "pool-paid": [], "pool-paid-think": [] },
  // ── 路线级「思考」覆盖（2026-09-30 加，他定的「三档」）──
  // 为什么需要"路线级"，而不只是"通道级"：学生要**自己选要不要思考**，这个选择跟着"他选了哪条路"走
  // （免费 / 稳定 / 稳定·深度思考）。光有通道级做不到 —— `pool`（免费模式）的兜底里**也含付费通道**，
  // 一旦把 thinking 挂在 deepseek 通道上，「免费模式实在扛不住才借付费」那一跳也会开思考，
  // 与"免费不开思考"自相矛盾。
  // 优先级（见 buildUpstreamBody）：**通道级 > 路线级 > 池子默认**。
  //   通道级最优先，因为它是"这条上游的**能力事实**"（如 space-bunny 关不掉思考），能力不该被产品选项覆盖；
  //   路线级表达"这一档产品要什么"。
  // "off"=网关硬关（删客户端参数 + 发 thinking:{type:"disabled"}）；
  // "default"=原样透传、由上游决定。对 DeepSeek 而言**不带参数就是会思考**：
  //   2026-09-27 实测 deepseek-flash 不带参数回 84 字思考、thinking:{type:"disabled"} 回 0 字；
  //   2026-09-30 又从 /models 确认它 `default_level: "high"`（supported: low/high/max）。
  //   所以 "default" 就是"开思考"，且不硬塞参数、不怕上游改名（见 doc/模型通道与额度.md §16）。
  routeThinking: { "pool-paid-think": "default" },
  // 每一百万 token 的美元价（用于把 token 折成"点数"；比例来自官方价目，见 doc/模型通道与额度.md）
  prices: {
    "deepseek-flash": { hit: 0.003, miss: 0.15, out: 0.6 },
    "deepseek-v4-pro": { hit: 0.022, miss: 0.66, out: 1.98 },
    // 免费通道显式记 0：账上"点数 0"比 null 清楚（null 说不清是免费还是没算出来）
    "glm-4-flash-250414": { hit: 0, miss: 0, out: 0 },
    "glm-4-flash": { hit: 0, miss: 0, out: 0 },
    "deepseek-ai/DeepSeek-V4.1-Flash": { hit: 0, miss: 0, out: 0 },
    "qwen/qwen3.8-27b:free": { hit: 0, miss: 0, out: 0 },
    "inclusionai/ling-3.0-flash-sante:free": { hit: 0, miss: 0, out: 0 },   // openrouter 那条（见上面换型注释）
    // 测试通道（space-bunny）：免费，也显式记 0（见上面"免费通道显式记 0"那条）
    "stealth/space-bunny-alpha": { hit: 0, miss: 0, out: 0 },
  },
  // 这些状态码视为"这家不行，换下一家"（免费额度用光通常是 429）
  failoverStatus: [400, 401, 403, 404, 408, 409, 429, 500, 502, 503, 504],
  timeoutMs: 180000,
};

export function loadPool(root) {
  const f = path.join(root, "data", "platform", "llm-pool.json");
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (Array.isArray(j.channels) && j.channels.length) {
      // ⚠️ 2026-09-30 踩到的真坑（加「稳定·深度思考」那条路线时）：
      //    `{...DEFAULT_POOL, ...j}` 会让**配置文件里的 routes 整块盖掉代码里的 routes**。
      //    于是"代码里已经加了新路线、配置文件是旧的"这种状态下，新路线**静默不存在** ——
      //    学生端下拉框里有这一项（模板块是代码写的），网关却按"不认识这个路线"处理。
      //    （当时实测：`routeThinking` 在、`routes` 里没有 pool-paid-think，两边说的不是一回事。）
      // 修法：这两张"路线表"改成**合并** —— 代码是"认识的路线"的权威，配置文件可以覆盖/追加单条。
      //   只合并 routes / routeThinking，**不合并 channels**：那是部署配置，该由文件整体决定
      //   （哪家开、哪家关、换 key，都是运维动作，合并会让人删不掉一条通道）。
      const merged = {
        ...DEFAULT_POOL, ...j, file: f,
        routes: { ...DEFAULT_POOL.routes, ...(j.routes ?? {}) },
        routeThinking: { ...DEFAULT_POOL.routeThinking, ...(j.routeThinking ?? {}) },
        routeFallbackTo: { ...DEFAULT_POOL.routeFallbackTo, ...(j.routeFallbackTo ?? {}) },
      };
      // 只声明了"认识"但没配 kind 的路线，等于点了就报 503 —— 早一点说出来，别等学生踩
      for (const [name, kinds] of Object.entries(merged.routes)) {
        if (!Array.isArray(kinds) || !kinds.length) console.warn("[pool] 路线 " + name + " 没配任何 kind，会被判成不可用");
      }
      return merged;
    }
  } catch {}
  return { ...DEFAULT_POOL, file: f };
}

/**
 * 某条通道的钥匙：优先环境变量（/etc/ai-platform.env），其次 data/platform/llm-keys.json。
 * 为什么要有文件这一路：**加一把免费 key 不该需要重启平台** —— 文件每次请求现读
 * （环境变量那路只在进程启动时读一次）。
 * 查找顺序：`keyId` → 通道 id → `apiKeyEnv`。
 * 为什么要有 `keyId`（2026-09-28）：**同一条上游钥匙可能给多条通道用** ——
 * 比如 OpenRouter 的 key，既给老的 ling 通道、也给新加的「测试」通道 space-bunny。
 * 没有 keyId 时新通道按 id 找不到钥匙，会一直显示"没有钥匙"（上线后真踩到）。
 */
export function keyOf(root, ch, env = process.env) {
  const fromEnv = env[ch.apiKeyEnv];
  if (fromEnv) return String(fromEnv).trim();
  try {
    const f = path.join(root, "data", "platform", "llm-keys.json");
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    const v = (ch.keyId != null ? j[ch.keyId] : undefined) ?? j[ch.id] ?? j[ch.apiKeyEnv];
    return v ? String(v).trim() : "";
  } catch { return ""; }
}

/** 这次可用的通道（有钥匙 + 没被显式关掉）*/
export function liveChannels(pool, root, env = process.env) {
  return pool.channels.filter((c) => c.enabled !== false && c.model && keyOf(root, c, env));
}

/**
 * 拼一条通道的**上游请求体** —— 网关转发 和「测试线路」共用这一处，
 * 保证"测试"测的就是真实链路（尤其"关思考"那一手，见 DEFAULT_POOL.thinking 的实测注释）。
 *
 * 「思考」按三级决定，优先级：**通道级 > 路线级 > 池子默认**（理由见 DEFAULT_POOL.routeThinking）：
 *   · 通道级 `ch.thinking`  —— "这条上游的能力事实"（space-bunny 关不掉思考）→ 最优先；
 *   · 路线级 `pool.routeThinking[route]` —— "这一档产品要什么"（稳定·深度思考 = default）；
 *   · 池子默认 `pool.thinking` —— 兜底（off）。
 * @param {object} ch     通道
 * @param {object} body   客户端请求体
 * @param {object} pool   池子配置
 * @param {string} [route] 学生选的路线名（pool / pool-paid / pool-paid-think…）。
 *                 不传 = 不知道路线（如「测试线路」按钮只测某一条通道）→ 只按通道/池子默认。
 * @returns {{ thinkingOff: boolean, body: object, thinkingSource: string }} 给响应头/台账用
 */
export function buildUpstreamBody(ch, body, pool, route) {
  const routeLevel = route ? pool?.routeThinking?.[route] : undefined;
  const level = ch.thinking ?? routeLevel ?? pool?.thinking ?? "off";
  const thinkingOff = level === "off";
  const thinkingSource = ch.thinking != null ? "channel" : routeLevel != null ? "route" : "pool";
  const out = { ...body, model: ch.model };
  if (thinkingOff) {
    // 必须同时删掉客户端可能带来的思考参数：`reasoning_effort:"off"` 会被 DeepSeek 422 拒，
    // `enable_thinking:false` 对 DeepSeek 无效 —— 留着任何一个都可能把"关思考"变成"换一家"或"照想"。
    for (const k of ["reasoning_effort", "reasoning", "enable_thinking", "thinking", "thinking_budget", "thinking_budget_tokens"]) delete out[k];
    out.thinking = { type: "disabled" };
  }
  return { thinkingOff, body: out, thinkingSource };
}

/**
 * token → 点数：以"未命中输入"为 1 个单位（官方价目：命中 0.02、未命中 1、输出 4）。
 * 价格表里没有的模型返回 null（那就只记 token 数，不假装知道钱）。
 */
export function pointsOf(model, { hit = 0, miss = 0, out = 0 }, prices) {
  const p = prices?.[model];
  if (!p) return null;          // 价目表里没有这家 → 只记 token，不假装知道钱
  if (!p.miss) return 0;        // 免费通道：价目显式写 0 → 0 点（不是"不知道"）
  return Number(((hit * p.hit + miss * p.miss + out * p.out) / p.miss).toFixed(4));
}
/** 同一份价目折成美元（给管理页看钱）*/
export function costOf(model, { hit = 0, miss = 0, out = 0 }, prices) {
  const p = prices?.[model];
  if (!p) return null;
  return Number(((hit * p.hit + miss * p.miss + out * p.out) / 1e6).toFixed(6));
}

/**
 * ── 学生「强模型限额」（2026-09-27 加，他：「给学生做强模型限额吧」）──
 * 目的：免费通道不限（那是零成本的），但**花钱的强模型给每人每天一个小额度** ——
 * 真有难题能顶一下，又不会一不小心把余额烧穿。
 * 额度用完不是"报错"，而是**降级**：大提示词也硬走免费通道（慢、糙，但不断活、不花钱）。
 * 后期学校有经费 / 自己搭了推理机：换 key、加通道、把额度调大即可 —— 代码不用动。
 *   PLATFORM_STRONG_DAILY_TOKENS  每人每天在**付费通道**上最多烧多少 token（默认 1000 万）
 *   PLATFORM_STRONG_DAILY_USD     每人每天最多花多少美元（默认 0 = 不启用；设 0.15 就同时卡钱）
 *   PLATFORM_STRONG_NO_LIMIT      不受限的账号（逗号分隔，比如管理员自己）
 */
export function paidSpentToday(root, user) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    return Number(paidSpend(root, user, day).spentUSD.toFixed(6));
  } catch { return 0; }
}
/** 今天在**付费通道**上消耗的 token 总量（hit+miss+out）—— 额度按 token 算就用它 */
export function paidTokensToday(root, user) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    return paidSpend(root, user, day).tokens;
  } catch { return 0; }
}
const spendCache = new Map();   // key: 文件路径 → { mtimeMs, spentUSD, tokens }
function paidSpend(root, user, day) {
  const f = path.join(root, "data", "usage", user, day + ".jsonl");
  const zero = { spentUSD: 0, tokens: 0 };
  let st; try { st = fs.statSync(f); } catch { return zero; }
  const cached = spendCache.get(f);
  if (cached && cached.mtimeMs === st.mtimeMs) return cached;   // 同一秒内的多次请求不用重读（高频时不烧 CPU）
  let spentUSD = 0, tokens = 0;
  try {
    for (const line of fs.readFileSync(f, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (r.kind === "free" || !(r.cost > 0)) continue;     // 免费通道不占额度（零成本）
        spentUSD += r.cost;
        tokens += (r.hit ?? 0) + (r.miss ?? 0) + (r.out ?? 0);
      } catch {}
    }
  } catch { return zero; }
  const out = { mtimeMs: st.mtimeMs, spentUSD, tokens };
  spendCache.set(f, out);
  return out;
}
/**
 * 某人今天的强模型额度状态（token 和美元两个口子，谁设了谁生效，都设就都要满足）。
 *
 * ⚠️ 额度**不只看环境变量**了（2026-09-27 他要在管理页调别人的额度）：
 * 管理员在管理页设的**按账号覆盖**（data/platform/quotas.json）优先级最高，且**每次请求现读** ——
 * 所以"给他加额度"是**立刻生效、不用重启、不影响任何人**的。合并规则见 quota-admin.mjs 的 effectiveCap
 * （一份实现两处用：网关真拦的线和 管理页显示的线必须是同一个数）。
 */
export function strongBudget(root, user, env = process.env) {
  const cap = effectiveCap({ user, override: quotaOf(root, user), env });
  const { spentUSD, tokens } = paidSpend(root, user, new Date().toISOString().slice(0, 10));
  const base = { capTokens: cap.capTokens, capUSD: cap.capUSD, capSource: cap.source,
    spentTokens: tokens, spentUSD };
  if (cap.unlimited) {
    return { ...base, leftTokens: null, leftUSD: null, exhausted: false, unlimited: true };
  }
  const overTokens = cap.capTokens > 0 && tokens >= cap.capTokens;
  const overUSD = cap.capUSD > 0 && spentUSD >= cap.capUSD;
  let why = null;
  if (overTokens) why = "今天付费通道已用 " + tokens.toLocaleString("en-US") + " token（上限 " + cap.capTokens.toLocaleString("en-US") + "）";
  else if (overUSD) why = "今天付费通道已花 " + spentUSD.toFixed(4) + " 美元（上限 " + cap.capUSD + " 美元）";
  return {
    ...base,
    leftTokens: cap.capTokens > 0 ? Math.max(0, cap.capTokens - tokens) : null,
    leftUSD: cap.capUSD > 0 ? Number(Math.max(0, cap.capUSD - spentUSD).toFixed(6)) : null,
    exhausted: overTokens || overUSD, why,
  };
}

/**
 * 额度是怎么来的（给学生看的大白话）。
 *
 * ⚠️ 口径变更（2026-10-02 他拍板）：**所有账号都从"基础额度"起步，额度一律算在自己账上**。
 *   变化前只有"名单内"的账号才写池子配置、才受额度约束，名单外的人工作台里还是**直连 DeepSeek
 *   的旧路线**（走的是同一把 key，却**不记账、也无额度**）—— 那是这个平台最容易漏钱的一个口子。
 *   现在改成**默认全员接管**（例外用 PLATFORM_LLM_POOL_EXEMPT 点名），
 *   并把 PLATFORM_STRONG_NO_LIMIT 只留管理员 —— 于是每个人的用量都落在 data/usage/<账号>/ 里，额度按人算。
 *
 * ⚠️ 额度**只管稳定通道**（付费），免费通道不占额度 —— 这条没变，也不该变。
 */
export const QUOTA_NOTE = "额度算在你自己的账号上：每天一份（默认 1000 万 token），按 UTC 日期结账，第二天早上 8 点自动恢复。";

/**
 * 给学生看的那一份额度视图（`GET /api/quota` 回的就是它）。
 * 为什么把这段从 app.mjs 挪出来：学生真正看到的那句话（`hint`）要能被单测**逐字**验住 ——
 * 放在 app.mjs 里就得把整个平台拉起来才测得到，那不叫测。
 * 规矩：只回**自己的**数，不排名、不比较；拿不到就回 null，宁可少说也不瞎说。
 */
export function quotaView(root, user, env = process.env) {
  const b = strongBudget(root, user, env);
  const day = new Date().toISOString().slice(0, 10);
  return {
    day,
    tokensToday: b.spentTokens, capTokens: b.capTokens, leftTokens: b.leftTokens,
    capUSD: b.capUSD || null, spentUSD: Number(b.spentUSD.toFixed(6)), leftUSD: b.leftUSD,
    exhausted: b.exhausted, unlimited: !!b.unlimited, why: b.why,
    usingFree: b.exhausted,   // 用完 → 这一整天的请求都走免费通道
    hint: b.exhausted && !b.unlimited ? "今日额度已用完，已为您切换至免费模型，速度偏慢" : null,
    // 口径说明：额度算在**你账号上**（不再是"平台慷慨送一点"），而且**只算稳定通道**。
    // 页面/工作台要展示额度解释时用这一句，别各自另写一份（口径只有一个地方说了算）。
    quotaNote: QUOTA_NOTE,
    // 额度按 **UTC 日期**结账（台账文件名就是这个日期，和用量统计同一把尺子），
    // UTC 0 点 = 北京时间早上 8 点 —— 所以对学生要说"第二天早上 8 点"，说"0 点"他会以为是今晚零点。
    resetAt: "第二天早上 8 点额度自动恢复",
  };
}

/** 从一次响应/一个 SSE 片段里把 usage 抽出来（各家字段略有差异，都兜住）*/
export function usageFrom(j) {
  const u = j?.usage;
  if (!u) return null;
  const hit = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0;
  const miss = u.prompt_cache_miss_tokens ?? Math.max(0, (u.prompt_tokens ?? 0) - hit);
  return { hit, miss, out: u.completion_tokens ?? 0, reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0 };
}

function appendLedger(root, user, line) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(root, "data", "usage", user);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, day + ".jsonl"), JSON.stringify(line) + "\n");
  } catch (e) { console.error("[pool] 记账失败:", e.message); }
}

/**
 * 启动网关。
 * @param {object} o
 * @param {string} o.root     平台根目录（决定 data/ 与配置文件位置）
 * @param {number} [o.port]   监听端口（默认 9002）
 * @param {function} [o.auth] (req) => 账号名 | null（默认调用平台的钥匙校验；单测可注入假实现）
 */
export function startLlmGateway({ root, port = Number(process.env.PLATFORM_LLM_PORT ?? 9002), host = "127.0.0.1", auth, log = console.log }) {
  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    let user = null;
    try { user = auth ? auth(req) : null; } catch { user = null; }
    if (!user) { res.writeHead(401, { "content-type": "application/json" }).end('{"error":"未登录"}'); return; }

    const url = new URL(req.url, "http://x");
    const pool = loadPool(root);
    const live = liveChannels(pool, root);

    if (url.pathname === "/v1/pool" || url.pathname === "/pool") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({
        channels: pool.channels.map((c) => ({
          id: c.id, kind: c.kind, label: c.label, model: c.model, applyUrl: c.applyUrl ?? null,
          // 这条通道实际会不会被强制关思考（通道可覆盖池子默认，见 DEFAULT_POOL.thinking）
          thinking: c.thinking ?? pool.thinking ?? "off",
          // 数据用途提醒（目前只有测试通道用：内容可能被上游用于测试/模型改进）
          usageNote: c.usageNote ?? null,
          ready: live.includes(c),
          why: c.enabled === false ? "配置里关着" : (!c.model ? "还没填模型名" : (!keyOf(root, c) ? "没有钥匙（环境变量 " + c.apiKeyEnv + " 或 data/platform/llm-keys.json 的 " + c.id + "）" : "可用")),
        })),
        live: live.map((c) => c.id), routes: pool.routes, file: pool.file,
        thinking: pool.thinking ?? "off",
        // 路线级思考覆盖（如 pool-paid-think=default）。管理页/排障要能看出"哪一档开思考"
        routeThinking: pool.routeThinking ?? {},
        strongQuota: (() => {
          const b = strongBudget(root, user);
          return {
            capTokens: b.capTokens, spentTodayTokens: b.spentTokens, leftTokens: b.leftTokens,
            capUSD: b.capUSD || null, spentTodayUSD: Number(b.spentUSD.toFixed(6)), leftUSD: b.leftUSD,
            exhausted: b.exhausted, why: b.why, unlimited: !!b.unlimited,
            note: "免费通道不限；付费的「强模型」每人每天这个额度（按 token 算），用完自动降级走免费",
          };
        })(),
      }, null, 2));
      return;
    }
    if (url.pathname === "/healthz") { res.writeHead(200).end("ok"); return; }

    if (url.pathname !== "/v1/chat/completions" || req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"只有 POST /v1/chat/completions"}');
      return;
    }

    // ── 读请求体 ──
    let raw = "";
    for await (const c of req) { raw += c; if (raw.length > 32 * 1024 * 1024) { res.writeHead(413).end('{"error":"太大"}'); return; } }
    let body = null;
    try { body = JSON.parse(raw || "{}"); } catch { res.writeHead(400, { "content-type": "application/json" }).end('{"error":"请求体不是 JSON"}'); return; }

    const asked = String(body.model ?? "pool");
    const kinds = pool.routes[asked] ?? null;            // 认识的名字（pool/pool-free/pool-paid）→ 按 kind 选
    let chain = kinds
      ? live.filter((c) => kinds.includes(c.kind))
      : live.filter((c) => c.kind === "paid");           // 不认识的模型名 → 走付费兜底（保持老行为）
    // 估算输入规模（字符数/3 对中英文混排够用），然后**把扛不住的通道剔掉**：
    // 免费通道设了 maxPromptTokens（默认只管日常小问答），请求一大就自动落到付费兜底。
    // 为什么这样：免费小模型在长上下文 + 工具链里既慢又会"闷头推理不出正文"（实测过）。
    const estPromptTokens = Math.round(JSON.stringify(body.messages ?? body.prompt ?? "").length / 3);
    // ── 强模型限额（2026-09-27）：额度用完 → 只用免费通道，而且**不再按 maxPromptTokens 剔除** ──
    // 为什么这样降级：报错会把学生这一轮直接掐断；硬走免费虽然慢/糙，但活能干完，而且一分钱不花。
    let quotaNote = null;
    const budget = strongBudget(root, user);
    // 这条路线额度用完时**允许去哪**（默认：允许降级到免费；「稳定」那两条写的是 [] → 不许）。
    const fallbackTo = Object.prototype.hasOwnProperty.call(pool.routeFallbackTo ?? {}, asked)
      ? (pool.routeFallbackTo[asked] ?? [])
      : null;                                   // null = 没特别规定，走默认"降级到免费"
    if (budget.exhausted) {
      // ⚠️ 降级时要找的免费通道，**不能只看 chain**（2026-09-27 修的真 bug）。
      // 学生的「稳定模式」是 `pool-paid`，它按定义只含付费通道 → `chain.filter(free)` **恒为空**
      // → 老代码必然走进下面的"免费通道也不可用"分支、回 503。可实际上免费通道好着呢，
      // 只是**没去它们那儿找**。线上真事：一个学生额度用完，在稳定模式下连续 8 次请求全被掐断，
      // 报错却说"免费通道这会儿也不可用"（假的）。修法：chain 里没有，就**去全部可用通道里找**。
      const freeInChain = chain.filter((c) => c.kind === "free");
      const free = freeInChain.length ? freeInChain : live.filter((c) => c.kind === "free");
      // 「稳定」那两条路：**不降级**，直接明说（见 DEFAULT_POOL.routeFallbackTo 的注释）。
      // 为什么不是"静默换家"：他选的是"我要稳、我要快"，把他甩到免费小模型上等于骗他。
      if (Array.isArray(fallbackTo) && fallbackTo.length === 0) {
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
          estPromptTokens, error: "strong-quota-exhausted-on-stable-route" });
        log("[pool] " + user + " 在 " + asked + "（稳定路）上额度用完 → 按规矩不降级到免费，直接明说");
        res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({
            error: "这条「稳定模式」今天的额度用完了。稳定模式只走 DeepSeek V4.1，不会再偷偷换别的模型 —— " +
              "想接着干就把模型切回「混合模式」（免费垫底，照样能干活，只是慢一些）；" +
              "想继续用稳定模型，找管理员临时加额度。",
            strongQuota: { capTokens: budget.capTokens, spentTokens: budget.spentTokens, resetAt: "第二天早上 8 点额度自动恢复" },
          }, null, 2));
        return;
      }
      log("[pool] " + user + " 今日强模型额度已用完（" + Math.round(budget.spentTokens / 1000) + "k/" + Math.round(budget.capTokens / 1000) + "k token" +
        (budget.capUSD > 0 ? "，$" + budget.spentUSD.toFixed(4) + "/$" + budget.capUSD : "") + "）→ 只用免费通道" +
        (free.length ? "：" + free.map((c) => c.id).join(",") + (freeInChain.length ? "" : "（原路线里没有免费通道，已跨路线借用）")
                     : "（但免费通道这会儿真的没有可用的）"));
      if (!free.length) {
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
          estPromptTokens, error: "strong-quota-exhausted-and-no-free-lane" });
        res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({
            error: "今天的强模型额度已经用完了，免费模型这会儿也连不上。明天额度会自动重置；" +
              "现在要跑大活的话，可以找我临时加额度。",
            strongQuota: { capTokens: budget.capTokens, spentTokens: budget.spentTokens, resetAt: "明天 0 点（UTC）" },
          }, null, 2));
        return;
      }
      // 降级时也讲点质量：**扛得住这个大提示词的免费通道排前面**（通常是魔搭的 DeepSeek-V4.1-Flash），
      // 剩下的小通道放在后面兜底 —— 别把两万 token 的活先丢给最小的那个。
      const fitFree = free.filter((c) => !c.maxPromptTokens || estPromptTokens <= c.maxPromptTokens);
      chain = fitFree.length ? [...fitFree, ...free.filter((c) => !fitFree.includes(c))] : free;
      quotaNote = "strong-quota-exhausted";
    } else {
      const fit = chain.filter((c) => !c.maxPromptTokens || estPromptTokens <= c.maxPromptTokens);
      if (fit.length && fit.length < chain.length) {
        log("[pool] 请求约 " + estPromptTokens + " tokens → 免费通道扛不住，只用：" + fit.map((c) => c.id).join(","));
        chain = fit;
      }
    }
    if (!chain.length) {
      res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "池子里没有可用通道（检查钥匙/配置）", asked, live: live.map((c) => c.id) }, null, 2));
      return;
    }

    // ── 依次尝试 ──
    let lastErr = "";
    for (let i = 0; i < chain.length; i++) {
      const ch = chain[i];
      const upstream = ch.baseURL.replace(/\/+$/, "") + "/chat/completions";
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), pool.timeoutMs);
      try {
        // 「思考」总开关 + model 改写都收在 buildUpstreamBody 里（测试按钮共用同一处，见那边注释）
        // 传 asked（学生选的路线）进去 —— 路线级思考覆盖（如 pool-paid-think）靠它生效
        const { thinkingOff, thinkingSource, body: upstreamBody } = buildUpstreamBody(ch, body, pool, asked);
        const r = await fetch(upstream, {
          method: "POST", signal: ac.signal,
          headers: { "content-type": "application/json", authorization: "Bearer " + keyOf(root, ch) },
          // 流式要显式要 usage：否则大多数上游的 SSE 里**不带** token 数，账就是空的
          // （长对话项目全靠这个记账，不能漏）。个别不吃这个字段的通道可以用 noStreamUsage 关掉。
          body: JSON.stringify({
            ...upstreamBody,
            // 有些家（DeepSeek 思考模式）不认 tool_choice=required → 降级成 auto，别让整条泳道白挂
            ...(body.tool_choice === "required" && ch.noToolChoiceRequired ? { tool_choice: "auto" } : {}),
            ...(body.stream && !ch.noStreamUsage ? { stream_options: { include_usage: true } } : {}),
          }),
        });
        if (pool.failoverStatus.includes(r.status)) {
          // ⚠️ **必须把上游的报错正文记下来**（2026-09-27 加）。
          // 原来只记了 "xx 返回 400"，而 400 的原因只有上游正文里才有 ——
          // 结果就是"知道挂了、不知道为什么"，只能一个个去猜（这次就白查了一轮）。
          // 取正文要用 clone()：r.body 后面还要 cancel，直接读会把流消耗掉。
          let why = "";
          try {
            const t = await r.clone().text();
            why = String(t).replace(/\s+/g, " ").slice(0, 300);
          } catch {}
          lastErr = ch.id + " → HTTP " + r.status + (why ? "：" + why : "");
          try { r.body?.cancel(); } catch {}
          log("[pool] " + user + " " + asked + "：" + ch.id + " 返回 " + r.status + "，换下一家" + (why ? " —— " + why : "（上游没给正文）"));
          clearTimeout(timer);
          continue;
        }

        // 成功（含流式）：原样转发，顺手把 usage 抓下来
        const headers = { "content-type": r.headers.get("content-type") ?? "application/json" };
        for (const h of ["cache-control", "x-request-id"]) { const v = r.headers.get(h); if (v) headers[h] = v; }
        headers["x-pool-channel"] = ch.id;
        // 这次思考是开是关、由哪一级决定的（排障用）。以前只在"关"时才写这个头，
        // 于是"深度思考"档到底有没有真的开、开在哪条路线，从响应上完全看不出来。
        headers["x-pool-thinking"] = thinkingOff ? "off" : "default";
        headers["x-pool-thinking-src"] = thinkingSource;   // channel | route | pool
        if (i > 0) headers["x-pool-fallback"] = chain.slice(0, i).map((c) => c.id).join(",");
        if (body.tool_choice === "required" && ch.noToolChoiceRequired) headers["x-pool-note"] = "tool_choice-degraded";
        if (!budget.unlimited) {
          if (budget.leftTokens != null) headers["x-pool-strong-left-tokens"] = String(budget.leftTokens);   // 今天还能烧多少 token
          if (budget.leftUSD != null) headers["x-pool-strong-left"] = String(budget.leftUSD);               // 或者还能花多少美元
        }
        if (quotaNote) headers["x-pool-note"] = (headers["x-pool-note"] ? headers["x-pool-note"] + "," : "") + "strong-quota-exhausted";
        res.writeHead(r.status, headers);

        let u = null;
        const isStream = (headers["content-type"] ?? "").includes("text/event-stream");
        if (isStream && r.body) {
          let buf = "";
          for await (const chunk of r.body) {
            res.write(chunk);
            buf += Buffer.from(chunk).toString("utf8");
            let nl;
            while ((nl = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (payload === "[DONE]") continue;
              try { const j = usageFrom(JSON.parse(payload)); if (j) u = j; } catch {}
            }
          }
          res.end();
        } else {
          const text = await r.text();
          try { u = usageFrom(JSON.parse(text)); } catch {}
          res.end(text);
        }
        clearTimeout(timer);
        for (let k = 0; k < i; k++) log("[pool] " + user + " 已经从 " + chain[k].id + " 换到 " + ch.id);
        appendLedger(root, user, {
          at: Date.now(), user, asked, channel: ch.id, kind: ch.kind, model: ch.model,
          status: r.status, ms: Date.now() - t0, stream: isStream, estPromptTokens,
          hit: u?.hit ?? null, miss: u?.miss ?? null, out: u?.out ?? null, reasoning: u?.reasoning ?? null,
          points: u ? pointsOf(ch.model, u, pool.prices) : null,
          cost: u ? costOf(ch.model, u, pool.prices) : null,
          fellBackFrom: i > 0 ? chain.slice(0, i).map((c) => c.id) : null,
          note: [quotaNote ? "强模型额度已用完 → 降级走免费通道（今日 " + budget.spentTokens + " / " + budget.capTokens + " token）" : null,
            body.tool_choice === "required" && ch.noToolChoiceRequired ? "tool_choice 降级为 auto（这家不支持 required）" : null,
            thinkingOff ? "思考已由网关硬关（thinking:{type:disabled}）" : null,
          ].filter(Boolean).join("；") || null,
        });
        return;
      } catch (e) {
        clearTimeout(timer);
        lastErr = ch.id + " → " + String(e?.name === "AbortError" ? "超时" : (e?.message ?? e)).slice(0, 120);
        log("[pool] " + user + " " + asked + "：" + lastErr + "，换下一家");
      }
    }
    appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0, error: lastErr });
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "池子里所有通道都失败了：" + lastErr }, null, 2));
  });

  server.listen(port, host, () => log("[pool] 模型网关已就绪 http://" + host + ":" + port + "（免费优先 → 付费兜底）"));
  return server;
}
