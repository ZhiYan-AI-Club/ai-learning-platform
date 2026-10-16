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
  // ── 「看图」怎么标（2026-10-03 定）────────────────────────────────
  // `vision: true` 的意思是"**拿真钥匙实测过、它真能看图**"，不是"它名字像多模态"。
  // 2026-10-03 用 tools/vision-probe.mjs 逐条实测过（现场用代码画一张白底黑数字的图，问它是几）：
  //   ✅ modelscope 答「7」 · ✅ deepseek 答「7」（630ms） · ✅ space-bunny 答「7」
  //   ❌ zhipu      400「messages.content.type 参数非法，取值范围 ['text']」
  //   ❌ openrouter 404「No endpoints found that support image input」
  // 看不见的那两家是**当场拒绝、不是假装看见随口编** —— 所以标错的风险是"白花一次往返"，
  // 不是"给学生一个编出来的答案"（这是敢标的前提）。带图请求只发给 vision 的通道，见 pickChain。
  // ⚠️ 新增/换通道时必须重新实测：上游会变（openrouter 那条 :free 就这么死过一次）。
  channels: [
    // ── 免费第一顺位：Agnes（2026-10-04 他拍板置顶）────────────────────────
    // 他原话：「agnes 放到首位吧」。为什么它排第一 —— 三个实测结论：
    //   · **能看图**（画 1/4/0 三张图全对）—— 免费通道里只有它和 modelscope 能看；
    //   · **扛得住 32 万 token**（实测 320,088）—— modelscope 6 万、zhipu/openrouter 1.2 万；
    //   · **会调工具**（免费模型最常见的短板），短请求 500~880ms。
    // ⚠️ 它唯一的约束是**每分钟约 9 次**（实测第 10 次开始 429、等 45 秒恢复）——
    //    正常打字问答的节奏够用；哪天发现学生撞限，就是该买 Token Plan 的信号。
    // 和 zhipu 的取舍（2026-10-04 实测）：zhipu 326ms 更快，但**不会多步推理、看不了图**；
    //    Agnes 521ms、全能。zhipu 接在它后面当兜底（它更快，短问答也够用）。
    // ── Agnes AI（2026-10-04 加，他提供钥匙后实测）────────────────────────
    // 为什么它值得排在 openrouter 前面（都是免费，但 Agnes 强得多）：
    //   · **实测能看图**：我用代码画了三张白底黑字的图（1/4/0），三张全对、每张约 550ms ——
    //     不是"名字像多模态"，是真的看懂了（这个方法就是 DEFAULT_POOL 里「看图怎么标」要求的实测）。
    //   · **实测吃长上下文**：塞了 320,088 token 进去，它能正确回答埋在里面的那句话 ——
    //     而我们的免费通道 modelscope 只有 6 万、zhipu/openrouter 只有 1.2 万。
    //     这一条直接堵住了 2026-10-04 那个坑（21 万 token 被剔到付费、一次烧掉 218,686）。
    //   · **实测会调工具**：tool_choice=required 时正确调了函数（免费模型最常见的短板）。
    //   · **快**：短请求 500~880ms，和付费的 deepseek 一个量级。
    //   · **限速是每分钟 ~9 次**（连发 30 次实测：第 10 次开始 429，等 45 秒恢复）——
    //     是**每分钟**不是每天：正常"打一句等回复"的节奏完全够用，比 openrouter 的 50 次/天宽得多。
    // ⚠️ 两个必须知道的：
    //   ① 免费是**优惠价**（官方列了"刊例价/现价"两列，现价全为 ¥0）—— 随时可能恢复收费，
    //      所以排序上它是"省钱的选择"，但价格真要变了你得再决定；
    //   ② 官方 model card 明说：**开源的那份 33B 是 Preview，和 API 版不是同一个检查点**，
    //      网上流传的跑分是 Preview 的、**不能代表你调的这个**。所以这里只按实测行为标注，不抄跑分。
    { id: "agnes", kind: "free", label: "Agnes 3.0 Flash（免费 · 能看图 · 长上下文）", enabled: true,
      baseURL: "https://api.agnes-ai.cn/v1", apiKeyEnv: "AGNES_API_KEY",
      model: "agnes-3.0-flash",
      vision: true,                       // 实测三张图全对（见上面那段）
      // 不设 maxPromptTokens：他 2026-10-04 定过"免费通道不用加上下文限制"。
      // 而且它实测扛得住 32 万 token，正是我们最缺的那一档。
      // ⚠️⚠️ 2026-10-05 修的真 bug：它**不接受 max_tokens > 65536**，直接回 400
      //   （"max_tokens 不能超过 65536"）。而 dsh 给所有池子路线写的是 maxTokens: 384000 ——
      //   于是**每一次**请求 Agnes 都 400、再换到 modelscope，等于置顶完全没生效、
      //   还白多花一次往返；而 modelscope 撞限流时整条链就一起挂了（线上真事：502）。
      //   修法：加 maxOutputTokens，由网关在上游请求里夹到这条通道的上限（见 buildUpstreamBody）。
      maxOutputTokens: 65536,
      // ⚠️ 它**不认** `thinking:{type:disabled}`（实测：照想，75% 的输出 token 花在思考上），
      //    官方开关是 `chat_template_kwargs:{enable_thinking:false}` —— 换过去之后
      //    同一句话输出 24→2 token、思考 21→0。见 buildUpstreamBody 里 thinkingOffVia 的注释。
      thinkingOffVia: "chat_template_kwargs",
      // ── 为什么这里是"关"（2026-10-05 他拍板，**别改回来**）────────────────────
      // 我跑了 20 道题、关/开各一遍，结论：
      //   关思考 17/20（85%）· 平均 886ms · 平均输出 6 token
      //   开思考 20/20（100%）· 平均 2074ms · 平均输出 100 token
      // 掉的 3 题**全是多步算术**（(17*23+91)/2、3×20−15、200×0.7−20）；
      // 逻辑/陷阱/代码/常识/指令这 17 题**关着也全对**。
      // 关思考下算术不是"算错"而是"没算"：同一道 (17*23+91)/2 换三种问法给出
      //   224 / 55 / 428 三个不同答案，输出只有 4~6 个 token，正确值一次都没出现。
      // 他的判断：「算式需求不大，不开」—— 用 2.3 倍速度和 94% 的输出换掉"偶尔算错"。
      // ⚠️ 真要改回"开"或改成"看算式自动开"，先读上面这组数，别只凭感觉。
      applyUrl: "https://agnes-ai.cn/" },
    // ── 2026-09-27 他拍板：**免费第一顺位给魔搭**（质量优先）──
    // 理由（tools/free-probe.mjs 实测）：同样的推理题，魔搭 3/3 对、智谱 3/3 错（0.3s 但答错）。
    // 对学习平台来说，"快 2 秒但答案是错的"比"慢 2 秒但答对"糟得多。
    // 代价两条，都能自动兜住：① 短问答每题慢 ~2s；② 它每天约 2000 次免费额度，用完 429 → 自动回落智谱。
    // 上限他定的仍是 **6 万**（"6w 够了"）——不往上抬，避免上游因上下文过长白等一轮再回落付费。
    { id: "modelscope", kind: "free", label: "魔搭 ModelScope（每日免费额度）", enabled: true,
      baseURL: "https://api-inference.modelscope.cn/v1", apiKeyEnv: "MODELSCOPE_API_KEY",
      // 60 秒（不是全局 180 秒）：它台账里中位 **18.9 秒**、最大 97.9 秒 —— 大请求是真慢，
      // 但 180 秒只会让学生干等。60 秒还不出来基本就是这家今天不行了，早点换下一家。
      timeoutMs: 60000,
      // 实测（2026-09-26，绑定阿里云+实名后）：模型全部可用（此前 401 要求绑定阿里云），
      // 但**只有 DeepSeek-V4.1-Flash 真会调工具**（强制 tool_choice=required 也照调）；
      // 更快的 EA-29B-A4B(360ms)/LongCat-Flash-Lite(378ms) 都拒绝调工具 → agent 用不了。
      model: "deepseek-ai/DeepSeek-V4.1-Flash",
      vision: true,                       // 实测能看图（见上面「看图怎么标」）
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
      // ⚠️ 30 秒（不是全局 180 秒）：它是**垫底**那条，轮到它时前面都失败了。
      //    线上实测它会卡满 200 秒再回 400（上下文超上限）—— 白等 3 分钟。
      //    30 秒还不出来基本就是不会出来了，早点失败让学生看到人话。
      timeoutMs: 30000,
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
      // 实测能看图（见上面「看图怎么标」）—— **这条就是学生说的"稳定通道"**，
      // 它能不能看图，直接决定 `input: [text, image]` 那个声明能不能写（见 server/mymodel.mjs）。
      vision: true,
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
      vision: true,          // 实测能看图（⚠️ 测它时 max_tokens 要给足，否则思考吃光额度、正文回空）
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
  // ── 「免费路线不许落到付费」（2026-10-04 他要求）────────────────────────
  // 他的原话：「把免费池不允许路由到付费模型这个加上」。
  //
  // 为什么必须由网关强制、而不是靠配置自觉：
  //   2026-10-04 实测（again 的会话）—— 他明明在用「混合模式」，却走了付费 deepseek 并烧掉
  //   218,686 token。查下来是**静默降级**：那次历史累积到 21 万 token + 32 张图，
  //   免费第一条 modelscope 的 maxPromptTokens 是 6 万 → 被"扛不住"规则剔掉，
  //   而 chain 里只剩付费那条，于是**一声不响地**把请求交给了 deepseek。
  //   网关日志里只有一行「免费通道扛不住，只用：deepseek」—— 学生那头一个字都看不到。
  //   他的判断很清楚：**"免费"就该是免费**，宁可失败也不能偷偷扣钱。
  //
  // 语义：列在这里的路线，**候选链里一旦只剩付费通道，就当这条路线不可用**：
  //   · 不是"跳过付费再试别的"—— 免费的那几条本来就已经被剔干净了；
  //   · 报错要说明白"为什么免费不行"（太大 / 带图）以及"想继续该怎么办"，
  //     否则学生只会看到一句"池子里没有可用通道"，又得来找人问。
  // 与 routeFallbackTo 的分工：那条管"额度用完时能不能借别的 kind"，
  // 这条管"压根不许出现付费通道"。两条都读，互不覆盖。
  "freeOnlyRoutes": ["pool", "auto", "pool-free"],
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
    // Agnes（2026-10-04 加）：免费通道，显式记 0。⚠️ 官方是"优惠价 ¥0"，恢复收费时要来改这里
    "agnes-3.0-flash": { hit: 0, miss: 0, out: 0 },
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
      // ── 逐通道能力继承：`vision` **从代码继承**（文件没写时才算数）──────────────
      // 为什么单为 vision 破例（2026-10-03 踩到，而且是**静默**的）：
      //   上面那段说了"channels 不合并、由文件整体决定" —— 那是对的（哪家开、哪家关、换 key
      //   都是运维动作）。但 `vision` **不是部署配置，是"这条上游能不能看图"的能力事实**。
      //   代码里标了 `vision: true`、线上配置文件是旧的（没这个字段）→ **整个看图功能
      //   一声不响地关掉**：代码改了、也发版了，`/v1/pool` 里连这个字段都不出现，
      //   学生发图仍旧被告知"看不了图"。和上面 routes 那个坑**同一个形状**，只是字段不同。
      // 规则：文件里**没写** → 从代码里同名通道继承；**写了** → 以文件为准
      //   （想手工关掉某条的看图能力，在文件里写 `"vision": false` 即可）。
      //   "有哪些通道"仍然 100% 由文件决定，老规矩一个字没改。
      const codeById = new Map(DEFAULT_POOL.channels.map((c) => [c.id, c]));
      merged.channels = merged.channels.map((c) => {
        if (c.vision !== undefined) return c;
        const d = codeById.get(c.id);
        return d && d.vision !== undefined ? { ...c, vision: d.vision } : c;
      });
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
  // ── freeOnly 通道的**真强制**（2026-10-05 加）────────────────────────────
  // 他的要求：「openrouter 我现在有别的用处，一定不能让免费池调到它的付费模型」。
  //
  // ⚠️ 查下来发现：通道上那个 `freeOnly: true`（openrouter 配的）**从来没被检查过** ——
  //    只有 tools/pool-bench.mjs（测试脚本）用它筛模型名，**真正的转发路径完全不看**。
  //    也就是说：现在没出事，靠的是"配置里 model 名恰好带着 :free 后缀"，
  //    而不是代码在拦。谁改了名字（或者将来加一条 freeOnly 通道时忘了带后缀），
  //    就会真的扣钱 —— 而 OpenRouter 的付费模型是**直接扣账户余额**的。
  //
  // 这道闸放在**组装上游请求**这一处：网关转发和「测试线路」按钮共用它，
  //   所以两边行为必然一致（改一处就够，不会出现"测试没事、线上扣钱"）。
  if (ch.freeOnly === true) {
    const named = String(out.model ?? "");
    if (!/:free$/.test(named)) {
      throw new Error("通道 " + ch.id + " 标了 freeOnly，但模型名 \"" + named +
        "\" 不是 :free 结尾 —— 拒绝发送（这是防止免费池误调到付费模型的闸，见 buildUpstreamBody 的注释）");
    }
  }
  // ── 输出上限按通道夹一次（2026-10-05 修的真 bug）─────────────────────────
  // 为什么必须有：dsh 给所有池子路线写的是 maxTokens: 384000，而**不是每家上游都收**这么大的值 ——
  //   Agnes 直接回 400「max_tokens 不能超过 65536」，于是每次请求都 400、再换家，
  //   置顶白设、还多花一次往返；modelscope 一撞限流整条链就挂（线上真事：502）。
  // 为什么在**网关**夹而不是去改 dsh 的配置：那个 maxTokens 是**路线级**的（四条路共用一份），
  //   跟着某一家上游的脾气走，就会把别家一起改坏。上限是"这条上游的能力事实"，就该写在通道上。
  // 只在**超了**才动：客户端本来就传小值时原样透传（老行为不变）。
  if (Number.isFinite(ch.maxOutputTokens) && ch.maxOutputTokens > 0) {
    const want = Number(out.max_tokens ?? out.max_completion_tokens ?? 0);
    if (want > ch.maxOutputTokens) {
      out.max_tokens = ch.maxOutputTokens;
      delete out.max_completion_tokens;   // 有些家认这个名字；留着两个可能又被判"同一个参数给了两次"
    }
  }
  if (thinkingOff) {
    // 必须同时删掉客户端可能带来的思考参数：`reasoning_effort:"off"` 会被 DeepSeek 422 拒，
    // `enable_thinking:false` 对 DeepSeek 无效 —— 留着任何一个都可能把"关思考"变成"换一家"或"照想"。
    for (const k of ["reasoning_effort", "reasoning", "enable_thinking", "thinking", "thinking_budget", "thinking_budget_tokens", "chat_template_kwargs"]) delete out[k];
    // 怎么表达"关思考"**每家方言不同**（2026-10-05 修的真 bug）。
    // 起因（他发现的）：「agnes 有几个请求不对，输入77tk输出50tk」—— 那 50 个 token 全是思考，
    //   正文只有 2 个。实测 agnes **完全无视** `thinking:{type:disabled}`，把这个参数当空气；
    //   官方文档里它自己的开关是 `chat_template_kwargs:{enable_thinking:false}` —— 换成这个之后
    //   输出 24→2 token、思考 21→0（同一句话，同一把钥匙，当场对比）。
    // ⚠️ 这类"上游不认却也不报错"的参数最难发现：请求 200、正文看着也对，
    //   只有对着 token 数看才发现 75% 的钱花在你看不到的思考上。
    //   所以 byThinkingParam 这种"通道级方言"要写清楚，别让下一个人再去猜。
    if (ch.thinkingOffVia === "chat_template_kwargs") {
      out.chat_template_kwargs = { enable_thinking: false };
    } else {
      out.thinking = { type: "disabled" };
    }
  }
  return { thinkingOff, body: out, thinkingSource };
}

/** 一次请求里带图了吗（OpenAI 的 image_url，以及各家常见变体都认一下）*/
export function hasImageInput(body) {
  const ms = body?.messages;
  if (!Array.isArray(ms)) return false;
  for (const m of ms) {
    const c = m?.content;
    if (!Array.isArray(c)) continue;
    for (const part of c) {
      const t = part?.type;
      if (t === "image_url" || t === "image" || t === "input_image") return true;
    }
  }
  return false;
}

/**
 * 估这次请求的输入规模（用来把"扛不住"的通道剔掉，见下面 maxPromptTokens）。
 *
 * ⚠️ 图片**必须先摘掉 base64 再量**（2026-10-03 修的真坑）：
 *   一张图经 dsh 归一化后 ≤1MB，转成 base64 就是 ~140 万字符；按"字符数 / 3"算 ≈ 45 万 token，
 *   于是所有设了 `maxPromptTokens` 的免费通道（魔搭 6 万）**在带图时全部被剔掉** ——
 *   明明是"免费通道看得见图、只是这张图大"，却被推去付费，白花钱。
 *   图片的真实开销由上游按图算（各家规则都不一样，也不要假装算得准），
 *   这里只把每张图折一个常量，够用来判断"扛不扛得住"就行。
 */
const IMAGE_TOKEN_COST = 1600;   // 一张归一化后的图大概这么多 token（各家 1000~2000，取中间）
export function estimatePromptTokens(body) {
  const src = body?.messages ?? body?.prompt ?? "";
  let images = 0;
  const countImages = (c) => {
    if (Array.isArray(c)) { for (const x of c) countImages(x); return; }
    if (!c || typeof c !== "object") return;
    const t = c.type;
    if (t === "image_url" || t === "image" || t === "input_image") { images++; return; }
    if (c.content !== undefined) countImages(c.content);
  };
  countImages(src);
  // 走 JSON 序列化的长度（和以前的口径一致，别动它 —— 动了我也不知道哪天会歪）
  const text = JSON.stringify(src, (k, v) => (typeof v === "string" && v.startsWith("data:image") ? "<image>" : v));
  return Math.round(text.length / 3) + images * IMAGE_TOKEN_COST;
}

/**
 * 按「路线 → 通道列表」推出这次的候选链，并**在带图时把看不了图的通道剔掉**。
 *
 * 为什么必须有这一步（2026-10-03 加的，和 server/mymodel.mjs 的 `input: [text, image]` 是一对）：
 *   dsh 只在"模型声明了 image"时才肯把图发给网关（见 dsh-llm-pi-ai 的 DEFAULT_INPUT 注释）。
 *   而**声明是路线级的、通道是路线里的成员** —— `pool`（混合模式）里有 4 条通道，
 *   其中 zhipu / openrouter 看不了图。声明了 image 却不在这里过滤，就等于
 *   "骗 dsh 说能看，然后把图丢给看不见的通道"：轻则白花一次往返（它们 400/404），
 *   重则被静默忽略图片、模型照编一段（最坏的情况）。
 * @returns {{ chain: object[], dropped: string[] }} dropped = 因为看不了图被剔掉的通道 id
 */
export function pickChain(chain, wantsImage) {
  if (!wantsImage) return { chain, dropped: [] };
  const canSee = chain.filter((c) => c.vision === true);
  return { chain: canSee, dropped: chain.filter((c) => c.vision !== true).map((c) => c.id) };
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
/**
 * ── 「这次花谁的额度」（2026-10-04 他要求）──────────────────────────────
 *
 * 他的原话：「应该还要传一个参数，就是用户现在用的就是用户的额度」。
 * 语义：调用方可以指定**这次请求记账到谁头上**（也就决定了额度算谁的）。
 *
 * ⚠️ 这是一条**账单归属**的边界，所以规则写死、由服务端强制（不能只靠参数自觉）：
 *   · 缺省（不传）：记到**调用者自己** —— 老行为一个字不变；
 *   · 传 `"self"`：同上，显式版本；
 *   · 传 `"platform"`：记到**平台**头上（不占任何学生的额度）。给"平台自己的 AI 工具"用；
 *   · 传**任何别的账号名**：**一律忽略并记回自己**，同时留一条日志。
 *     为什么必须拒：网关的身份只来自平台钥匙，而学生拿得到自己的钥匙 ——
 *     不拦的话，任何学生都能把账记到同学头上，**花光别人的额度**。
 *     这一条和 token-scope.mjs 的"平台 AI 改不了平台本身"是同一个思路：
 *     越权要在**校验凭据的那一层**挡，不是在"被约束"的那一层。
 *
 * 为什么允许 "platform"：平台自己的自动化（MCP 工具替学生干活、批量任务）不该挤占
 * 那个学生的每日额度 —— 那是平台的成本，不该由学生买单。
 * 平台账就是台账里的一个特殊账号名（见 PLATFORM_LEDGER_USER），和真人的区分开，
 * 免得哪天有人注册一个叫 platform 的账号把账搅在一起。
 */
export const PLATFORM_LEDGER_USER = "__platform__";

/**
 * 把请求里要的"记账给谁"换算成**实际允许**的账号。
 * @param {string} caller  钥匙对应的账号（服务端解析出来的，不信客户端）
 * @param {string|undefined} want  客户端传来的 X-Pool-Bill-To（可能没有、可能是伪造的）
 * @returns {{user:string, ignored:string|null}}  ignored = 被拒的伪造目标（要记日志）
 */
export function resolveBillTo(caller, want) {
  const w = String(want ?? "").trim();
  if (!w || w === "self") return { user: caller, ignored: null };          // 老行为：记自己
  if (w === "platform") return { user: PLATFORM_LEDGER_USER, ignored: null };  // 平台买单
  // 其余一律拒绝：不报错（那会把调用整个打断），但**记回自己**并留痕
  return { user: caller, ignored: w };
}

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

/**
 * ── 缓存排查用的"上一条是什么"（2026-10-04 他要求）────────────────────
 *
 * 为什么要单独记：命中率低有四种完全不同的成因，光看 hit/miss 分不出来 ——
 *   · 切模型 / 换通道 → 上游按模型分家，缓存整段作废（这是线上最贵的一种）
 *   · 系统提示词或历史被改 → 前缀变了，同样全 miss
 *   · 间隔太久 → 上游缓存过期（TTL）
 *   · 上下文被压缩 → 消息条数突然变少
 * 记下"上一条的 model/channel/时间"，下一次请求就能算出是哪种。
 *
 * ⚠️ 只存**统计量**（模型名、通道名、时间戳、条数），**绝不存消息内容** ——
 *    学生的对话不该进日志。这也是为什么不用"存上一条 body 再 diff"。
 */
const lastSeen = new Map();   // user → { model, channel, at, msgs }

/**
 * 算出"这次和上一条比，有什么会让缓存失效的变化"。
 * @returns {{modelChanged:boolean|null, channelChanged:boolean|null, gapMs:number|null, msgsDelta:number|null}}
 *   没有上一条时三个都返回 null（首次请求本来就不可能命中，没什么可解释的）。
 */
function cacheHintOf(user, { model, channel, at, msgs }) {
  const prev = lastSeen.get(user);
  lastSeen.set(user, { model, channel, at, msgs });
  if (!prev) return { modelChanged: null, channelChanged: null, gapMs: null, msgsDelta: null };
  return {
    modelChanged: prev.model !== model,
    channelChanged: prev.channel !== channel,
    gapMs: at - prev.at,
    msgsDelta: (typeof msgs === "number" && typeof prev.msgs === "number") ? msgs - prev.msgs : null,
  };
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
 * ── 每人每分的请求速率闸（2026-10-04 加）────────────────────────────────
 *
 * 为什么必须有它：网关原先只对**平台自己的**客户端开放（dsh 里的 AI 一轮一轮地调），
 * 那种调用天然是"人打一句、模型回一句"。2026-10-03 起 /v1/ 对外开放、学生能拿自己的
 * 平台钥匙写程序调 —— 于是出现了一种全新用法：**死循环**。
 *   while (true) { await ask(...) }   ← 学生调试时手一抖就是这个（我自己也写过）
 * 网关没有任何速率概念：它会照单全收，直到把上游打限流、把当天额度烧光。
 * 更糟的是 failoverStatus 把 429 当"这家不行、换下一家"，于是死循环会**顺着池子
 * 把每一家都轰一遍** —— 上游那边看到的是一次小型 DDoS，而额度是平台的。
 *
 * 口径（这几条是刻意的）：
 *   · **按账号**，不按 IP：学生都在同一个出口后面，按 IP 等于全班连坐；
 *   · **令牌桶**，允许突发：正常对话/多步工具链会连着发十几个请求，不能一限就掐；
 *   · 窗口 60 秒、容量 RATE_PER_MIN、按时间均匀回填 —— 稳态就是"每分钟这么多"；
 *   · 超了回 **429 + Retry-After**，并且**不换下一家**（换家是给上游故障用的，
 *     限流是我们自己掐的，换家等于把闸门拆了）；
 *   · 管理员可调 PLATFORM_LLM_RATE_PER_MIN（0 = 关掉限流，应急用）。
 *
 * ⚠️ 内存实现、单进程 —— 平台就是单进程（见 app.mjs 的 startLlmGateway 只有一处调用）。
 *    进程重启即清零，这是可接受的（限流是"防跑飞"，不是计费）。
 */
const RATE_PER_MIN = Number(process.env.PLATFORM_LLM_RATE_PER_MIN ?? 120);
const rateBuckets = new Map();   // user → { tokens, at }
export function takeRateToken(user, now = Date.now(), perMin = RATE_PER_MIN) {
  if (!(perMin > 0)) return { ok: true, left: Infinity, retryAfter: 0 };   // 关掉了
  let b = rateBuckets.get(user);
  if (!b) { b = { tokens: perMin, at: now }; rateBuckets.set(user, b); }
  // 按流逝时间回填（上限就是桶容量）
  const elapsed = Math.max(0, now - b.at) / 60000;
  b.tokens = Math.min(perMin, b.tokens + elapsed * perMin);
  b.at = now;
  if (b.tokens < 1) {
    const need = (1 - b.tokens) / perMin * 60;   // 还要等几秒才够一个
    return { ok: false, left: 0, retryAfter: Math.max(1, Math.ceil(need)) };
  }
  b.tokens -= 1;
  return { ok: true, left: Math.floor(b.tokens), retryAfter: 0 };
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

    // ── 「这次花谁的额度」（2026-10-04 他要求）──────────────────────────────
    // caller = 钥匙对应的账号（**只信服务端解析出来的这个**）；
    // billTo = 实际记账到谁（可能被显式指定，但**只允许 self / platform**，见 resolveBillTo）。
    // 下面所有"算额度、写台账、限速"的地方一律用 billTo —— 身份仍是 caller，
    // 这样"谁能调"和"花谁的钱"是两件事，分开管。
    const caller = user;                                  // 钥匙对应的账号（真实身份，不可伪造）
    const bill = resolveBillTo(caller, req.headers["x-pool-bill-to"]);
    user = bill.user;                                     // 之后的"算额度/写台账/限速"都用它
    if (bill.ignored) {
      log("[pool] " + caller + " 想把账记到「" + bill.ignored + "」—— 不允许（只能 self / platform），已记回本人");
    }

    if (url.pathname === "/v1/pool" || url.pathname === "/pool") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({
        channels: pool.channels.map((c) => ({
          id: c.id, kind: c.kind, label: c.label, model: c.model, applyUrl: c.applyUrl ?? null,
          // 这条通道实际会不会被强制关思考（通道可覆盖池子默认，见 DEFAULT_POOL.thinking）
          thinking: c.thinking ?? pool.thinking ?? "off",
          // 能看图吗（**实测**的结论，不是猜的 —— 见 DEFAULT_POOL 里「看图怎么标」那段）
          vision: c.vision === true,
          // 数据用途提醒（目前只有测试通道用：内容可能被上游用于测试/模型改进）
          usageNote: c.usageNote ?? null,
          ready: live.includes(c),
          why: c.enabled === false ? "配置里关着" : (!c.model ? "还没填模型名" : (!keyOf(root, c) ? "没有钥匙（环境变量 " + c.apiKeyEnv + " 或 data/platform/llm-keys.json 的 " + c.id + "）" : "可用")),
        })),
        live: live.map((c) => c.id), routes: pool.routes, file: pool.file,
        // 点名某条通道时，model 就填 `ch:<这里的 id>`（2026-10-04 加）。
        // 要"就用魔搭试一次"时看这一行；只列**当前真的可用**的那些。
        namedChannels: live.map((c) => ({ id: c.id, model: "ch:" + c.id, kind: c.kind, label: c.label, channelModel: c.model })),
        // 现在"看得见图"的通道有哪些（学生发图时能不能用，看这一行）
        visionLive: live.filter((c) => c.vision === true).map((c) => c.id),
        thinking: pool.thinking ?? "off",
        // 每分钟请求上限（0 = 没限）。对外开放 API 之后学生需要知道这个数，
        // 否则"程序跑着跑着 429"会被当成平台坏了。
        ratePerMinute: RATE_PER_MIN,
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

    // ── 速率闸：按账号，超了直接 429（**不换下一家** —— 理由见 takeRateToken 的注释）──
    // 位置刻意放在"读完体、正式干活之前"：放在最前面会连 /v1/pool 这类只读探测一起限，
    // 而学生排查问题时最喜欢连着点它。
    const rate = takeRateToken(user);
    if (!rate.ok) {
      appendLedger(root, user, { at: Date.now(), user, asked: String(body.model ?? "pool"), channel: null,
        status: 429, ms: Date.now() - t0, error: "rate-limited" });
      log("[pool] " + user + " 触发速率限制（每分钟 " + RATE_PER_MIN + " 次）→ 429，等 " + rate.retryAfter + "s");
      res.writeHead(429, { "content-type": "application/json; charset=utf-8", "retry-after": String(rate.retryAfter) })
        .end(JSON.stringify({
          error: "请求太快了：每分钟最多 " + RATE_PER_MIN + " 次（这是防止程序死循环把额度烧光）。" +
            "请等 " + rate.retryAfter + " 秒再试；如果你确实需要更高的速率，找管理员调 PLATFORM_LLM_RATE_PER_MIN。",
          rateLimited: true, perMinute: RATE_PER_MIN, retryAfter: rate.retryAfter,
        }, null, 2));
      return;
    }

    const asked = String(body.model ?? "pool");
    // ── 「点名某一条通道」（2026-10-04 他要求）────────────────────────────
    // 他的原话：「模型名字也可以自己指定，可以选择稳定通道，也可以是免费池子里一个特定的模型」。
    // 形态：model 写 `ch:<通道id>`，例如 ch:deepseek / ch:modelscope / ch:zhipu。
    // 为什么要有它：
    //   · 稳定通道（pool-paid）目前只有一条付费通道，点名等于没差 —— 但要留出将来加通道的余地；
    //   · 免费池里有好几家（魔搭/智谱/OpenRouter），质量与速度差很多，学生想试某一家时
    //     现在只能靠"运气"（路由按顺序挑）—— 点名才可控；
    //   · 排障也用得上：怀疑某一家有问题时，直接点名它，不用改配置。
    // ⚠️ 安全：点名**只对"这次请求的候选链"生效**，且必须在 live（有钥匙+没被关掉）里 ——
    //    点了不存在的通道 → 当不认识处理（走付费兜底，保持老行为），**不报 500**。
    //    它**不绕过**额度、速率、vision 过滤：点名叫一个看不了图的免费通道、又带了图，
    //    照样会被后面的 pickChain 剔掉（宁可报错，不可假装看得见）。
    const named = /^ch:([A-Za-z0-9_-]+)$/.exec(asked);
    const namedChannel = named ? live.find((c) => c.id === named[1]) ?? null : null;
    const kinds = namedChannel ? null : (pool.routes[asked] ?? null);   // 认识的名字（pool/pool-free/pool-paid）→ 按 kind 选
    let chain = namedChannel
      ? [namedChannel]                                   // 点名：这条通道就是全部候选
      : (kinds
        ? live.filter((c) => kinds.includes(c.kind))
        : live.filter((c) => c.kind === "paid"));        // 不认识的模型名 → 走付费兜底（保持老行为）
    if (named && !namedChannel) {
      log("[pool] " + user + " 点名了通道「" + named[1] + "」，但它现在不可用（没钥匙/被关掉/拼错）→ 按不认识的名字处理");
    }
    if (namedChannel) {
      log("[pool] " + user + " 点名走通道 " + namedChannel.id + "（kind=" + namedChannel.kind + "）");
    }
    // 估算输入规模（字符数/3 对中英文混排够用），然后**把扛不住的通道剔掉**：
    // 免费通道设了 maxPromptTokens（默认只管日常小问答），请求一大就自动落到付费兜底。
    // 为什么这样：免费小模型在长上下文 + 工具链里既慢又会"闷头推理不出正文"（实测过）。
    // ⚠️ 带图时它会先把 base64 摘掉再量（见 estimatePromptTokens 的注释）。
    const wantsImage = hasImageInput(body);        // 这次带图了吗（2026-10-03）
    const estPromptTokens = estimatePromptTokens(body);
    // ── 强模型限额（2026-09-27）：额度用完 → 只用免费通道，而且**不再按 maxPromptTokens 剔除** ──
    // 为什么这样降级：报错会把学生这一轮直接掐断；硬走免费虽然慢/糙，但活能干完，而且一分钱不花。
    let quotaNote = null;
    // 缓存排查用的"这次和上一条比变了什么"——在真正记账那一刻才填（见下面的 cacheHintOf 调用）
    let cacheHint = {};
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
              "想接着干就把模型切回「免费模式」（只用免费通道，照样能干活，只是慢一些）；" +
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
    }
    // ── 「免费通道不再按大小剔除」（2026-10-04 他定的）─────────────────────
    // 他的原话：「免费通道不用加上下文限制了，反正是免费的」。
    //
    // 为什么去掉（这条规则本来是"省时间"用的，结果成了"偷偷花钱"的入口）：
    //   · 旧行为：请求超过 maxPromptTokens（魔搭 6 万 / 智谱 1.2 万）就把免费通道剔掉，
    //     "自动落到付费兜底"。线上实测那次：21 万 token → 免费全被剔 → 只剩 deepseek，
    //     一次烧掉 218,686 token，而学生选的是「混合模式」、界面上一个字都没提示。
    //   · 他的取舍很清楚：**免费通道就是免费的，让它去试**。上游扛不住会自己回 429/400，
    //     网关本来就把它当"这家不行、换下一家"（failoverStatus）—— 试错成本是零，
    //     而"提前替它认输"的成本是真金白银。
    //   · 代价：长上下文走免费会**慢**（魔搭 21 万 token 可能要几十秒），甚至因上游超时换家。
    //     这个代价由学生承担，但**不花钱** —— 比"偷偷升级到付费"好得多。
    //
    // ⚠️ `maxPromptTokens` 字段**保留**（仍写在 channels 上），只是不再参与"剔通道"：
    //    · 额度降级那段仍有排序用途（把扛得住的排前面，见上面 fitFree）；
    //    · /v1/pool 与报错文案里也还报这个数，方便排障看清"这条上游历史上认为能扛多少"。
    //    想恢复旧行为：把这里被删掉的三行加回来（git 历史里有）。
    // ── 「免费路线不许落到付费」（2026-10-04 加）────────────────────────────
    // 位置刻意放在"尺寸剔除"**之后**：那一步正是把免费通道剔掉、只留付费的地方
    //（线上那次就是 estPromptTokens=210700 > modelscope 的 60000 → 只剩 deepseek）。
    // 放在这里才能把"其实已经降级到付费了"这个事实拦下来 —— 放在前面拦不到，
    // 因为那时 chain 里还看得见免费通道，看着一切正常。
    const freeOnly = Array.isArray(pool.freeOnlyRoutes) && pool.freeOnlyRoutes.includes(asked);
    // ⚠️ 只拦"只剩付费"是不够的（2026-10-04 自测发现的缺口）：
    //   chain 里同时有「免费 + 付费」时，**免费上游临时挂了（429/超时/400）就会换到付费** ——
    //   学生照样被扣钱，只是原因从"太大"变成了"上游抖动"。
    //   所以对免费路线：**先把付费通道从候选里摘掉**，让"依次尝试"这个循环物理上够不着付费；
    //   摘完若还有免费通道 → 正常往下走；一条免费都没有 → 才走下面的拒绝分支。
    // ⚠️ 顺序很重要（2026-10-04 自测抓到的自己的 bug）：
    //   必须**先算"摘完还有没有免费"**，再去摘 —— 反过来写（先摘再判）时，
    //   摘完 chain 就成了空数组，chain.length 为假 → 那个"讲人话"的 503 分支**永远不执行**，
    //   学生只会看到通用的一句「池子里没有可用通道」，等于把有用的解释弄丢了。
    const wouldRide = freeOnly ? chain.filter((c) => c.kind === "paid").map((c) => c.id) : [];
    const noFreeLeft = freeOnly && chain.length > 0 && !chain.some((c) => c.kind === "free");
    if (freeOnly && chain.some((c) => c.kind === "paid")) {
      chain = chain.filter((c) => c.kind !== "paid");
      log("[pool] " + user + " " + asked + "（免费路）→ 摘掉付费通道 " + wouldRide.join(",") +
        "，候选只剩：" + (chain.map((c) => c.id).join(",") || "（空）"));
    }
    if (noFreeLeft) {
      // 说清楚"为什么免费的都不行"：尺寸/带图是最常见的两个原因，分开讲比一句"不可用"有用得多
      const freeLive = live.filter((c) => c.kind === "free");
      const tooBig = freeLive.filter((c) => c.maxPromptTokens && estPromptTokens > c.maxPromptTokens);
      const blindOnImage = wantsImage ? freeLive.filter((c) => c.vision !== true) : [];
      const why = [];
      if (tooBig.length) why.push("这次请求约 " + estPromptTokens.toLocaleString("en-US") + " token，超过免费通道的上限" +
        "（" + tooBig.map((c) => c.id + " " + c.maxPromptTokens.toLocaleString("en-US")).join("、") + "）");
      if (blindOnImage.length) why.push("带了图片，而免费通道里 " + blindOnImage.map((c) => c.id).join("、") + " 看不了图");
      if (!why.length) why.push("免费通道现在都不可用");
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
        estPromptTokens, img: wantsImage || null, error: "free-only-route-would-ride-paid" });
      log("[pool] " + user + " " + asked + "（免费路）只剩付费通道 " + wouldRide.join(",") +
        "，按规矩**不许**降级 → 拒绝。" + why.join("；"));
      res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({
          error: "这条「" + asked + "」是免费路线，不会再偷偷用付费模型 —— 所以这次没发出去。" +
            why.join("；") + "。想继续的话：① 开一个新对话（历史清零，免费通道就扛得住了）；" +
            "② 把模型切到「稳定模式」再发一次（那条走付费，但要花你每天的额度）。",
          freeOnly: true, asked, reasons: why, wouldHaveRiddenPaid: wouldRide,
          freeChannels: freeLive.map((c) => ({ id: c.id, maxPromptTokens: c.maxPromptTokens ?? null, vision: c.vision === true })),
        }, null, 2));
      return;
    }
    // ── 带图的请求：**只交给实测能看图的通道**（见 pickChain 的注释）──
    //    这一步和 server/mymodel.mjs 的 `input: [text, image]` 是一对，缺一个就是骗 dsh：
    //    声明了却不在这里过滤，等于把图丢给看不见的通道。
    if (wantsImage) {
      const picked = pickChain(chain, true);
      if (picked.dropped.length) {
        log("[pool] " + user + " " + asked + "：带图 → 剔掉看不了图的通道 " +
          picked.dropped.join(",") + "（剩下 " + (picked.chain.map((c) => c.id).join(",") || "无") + "）");
      }
      chain = picked.chain;
      if (!chain.length) {
        const canSee = live.filter((c) => c.vision === true).map((c) => c.id);
        const canSeePaid = live.filter((c) => c.vision === true && c.kind === "paid").map((c) => c.id);
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
          estPromptTokens, img: true, error: "no-vision-channel-on-this-route" });
        log("[pool] " + user + " " + asked + "：带图，但这条路上没有能看图的通道（全池能看的：" + (canSee.join(",") || "没有") + "）");
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({
            error: "这条路线上的模型看不了图片。" +
              (canSee.length ? "现在能看图的是：" + canSee.join("、") + "。" : "池子里现在没有任何能看图的模型。") +
              (!budget.exhausted && canSeePaid.length
                ? "把模型切到「稳定模式」再发一次 —— 稳定模式走 " + canSeePaid.join("、") + "，看得见图。"
                : ""),
            visionCapable: canSee, asked, img: true,
          }, null, 2));
        return;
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
      // 超时按**通道**可覆盖（2026-10-05 修的真 bug）：垫底那家原来也用全局 180 秒，
      //   而线上实据是 openrouter 每次卡满 200 秒**然后回 400**（上下文超它上限）——
      //   学生白等 3 分钟，最后还是一场空。排在越后面的通道，越不该给长超时：
      //   轮到它时前面已经失败过一轮，此刻"再等 3 分钟"几乎不可能变好。
      const timer = setTimeout(() => ac.abort(), Number(ch.timeoutMs) > 0 ? Number(ch.timeoutMs) : pool.timeoutMs);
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
        // 这次花的是谁的额度（排查账单/"怎么我的额度少了"时一眼可见）
        headers["x-pool-billed-to"] = user;
        // 这次思考是开是关、由哪一级决定的（排障用）。以前只在"关"时才写这个头，
        // 于是"深度思考"档到底有没有真的开、开在哪条路线，从响应上完全看不出来。
        headers["x-pool-thinking"] = thinkingOff ? "off" : "default";
        headers["x-pool-thinking-src"] = thinkingSource;   // channel | route | pool
        // 这次是带图的请求（排障用：学生说"我给 AI 看了张图，它答得驴头不对马嘴"时，
        // 有这一行就能立刻分清"没走到能看图的通道"还是"走到了但模型本身不行"）
        if (wantsImage) headers["x-pool-img"] = "1";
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
        // 算"这次和上一条比有什么变化会让缓存失效"（切模型/换通道/间隔/消息数）
        cacheHint = cacheHintOf(user, {
          model: asked + "/" + ch.model, channel: ch.id, at: Date.now(),
          msgs: Array.isArray(body?.messages) ? body.messages.length : null,
        });
        appendLedger(root, user, {
          at: Date.now(), user, asked, channel: ch.id, kind: ch.kind, model: ch.model,
          status: r.status, ms: Date.now() - t0, stream: isStream, estPromptTokens,
          // 带图标记（记账里也留一笔：图片会明显推高输入 token，将来算账/排查都用得上）
          img: wantsImage || null,
          hit: u?.hit ?? null, miss: u?.miss ?? null, out: u?.out ?? null, reasoning: u?.reasoning ?? null,
          points: u ? pointsOf(ch.model, u, pool.prices) : null,
          cost: u ? costOf(ch.model, u, pool.prices) : null,
          fellBackFrom: i > 0 ? chain.slice(0, i).map((c) => c.id) : null,
          // ── 缓存排查用的上下文（2026-10-04 他要求："再加一个模型的token日志，
          //    到时候如果又出现缓存的问题，我能直接查"）─────────────────────────
          // 为什么记这几个字段：命中率低时，光看 hit/miss 分不出**是哪一种**原因 ——
          //   · msgs           几条消息（消息数突变 = 历史被裁/被压缩过）
          //   · msgChars       消息体的字符数（和 estPromptTokens 对照，看估算准不准）
          //   · hasSystem      这次带 system 了吗（系统提示词一变，前缀整个作废 → 全 miss）
          //   · modelChanged   这次模型和上一条不同（切模型/换通道 = 缓存按模型分家）
          //   · sameChannelAs  上一条是不是同一条通道（换通道也是换缓存）
          //   · gapMs          距上一条多久（间隔长 → 上游缓存可能过期）
          // ⚠️ 只记**统计量**，绝不记消息内容本身（学生的对话不该进日志）。
          msgs: Array.isArray(body?.messages) ? body.messages.length : null,
          msgChars: JSON.stringify(body?.messages ?? "").length,
          hasSystem: Array.isArray(body?.messages) ? body.messages.some((m) => m?.role === "system") : null,
          ...cacheHint,
          note: [quotaNote ? "强模型额度已用完 → 降级走免费通道（今日 " + budget.spentTokens + " / " + budget.capTokens + " token）" : null,
            body.tool_choice === "required" && ch.noToolChoiceRequired ? "tool_choice 降级为 auto（这家不支持 required）" : null,
            // ⚠️ 措辞要**如实**（2026-10-05 修）：原来一律写"思考已由网关硬关（thinking:{type:disabled}）"，
            //    但 agnes 根本不认那个参数 —— 台账里写着"已硬关"、实际 75% 输出是思考，
            //    我今天排查时就被这条**误导**了一次。改成分方言如实描述。
            thinkingOff ? (ch.thinkingOffVia === "chat_template_kwargs"
              ? "思考已关（chat_template_kwargs.enable_thinking=false，这家不认 thinking 参数）"
              : "思考已由网关硬关（thinking:{type:disabled}）") : null,
          ].filter(Boolean).join("；") || null,
        });
        return;
      } catch (e) {
        clearTimeout(timer);
        lastErr = ch.id + " → " + String(e?.name === "AbortError" ? "超时" : (e?.message ?? e)).slice(0, 120);
        // ⚠️⚠️ 2026-10-05 修的真 bug：**响应头已经发出去了**就不能再"换下一家"。
        //   起因（线上实据）：zhipu 返回 200、res.writeHead 已执行，随后转发中途抛错
        //   （"Cannot write headers after they are sent to the client"）—— 原来这里把它当
        //   "这家不行"继续 for 循环，于是①**又一个健康通道被记成失败**（zhipu 台账 54/54 成功，
        //   却天天在日志里"换下一家"）；②循环走到底后第 1097 行再 writeHead 一次 → 又是一条错误日志。
        //   响应只要开过头，**这次请求就只能就此结束**：上游可能已经吐了半截内容给学生，
        //   再补一个 502 也写不进去，只会刷日志。
        //   所以这里判断 headersSent：已发送 → 记一笔台账 + 结束响应，**直接 return**。
        if (res.headersSent) {
          log("[pool] " + user + " " + asked + "：" + ch.id + " 在响应中途出错（" + lastErr + "）—— 头已发出，不再换下一家");
          appendLedger(root, user, {
            at: Date.now(), user, asked, channel: ch.id, kind: ch.kind, model: ch.model,
            status: 0, ms: Date.now() - t0, estPromptTokens, img: wantsImage || null,
            error: lastErr, abortedAfterHeaders: true,
          });
          try { res.end(); } catch { /* 已经断了，无所谓 */ }
          return;
        }
        log("[pool] " + user + " " + asked + "：" + lastErr + "，换下一家");
      }
    }
    appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0, error: lastErr });
    // 走到这里说明**一次头都没发过**（上面 headersSent 的分支会先 return）——
    // 但为了不再犯同一个错，还是判一下：头若已发就只能 end，不能再 writeHead。
    if (res.headersSent) { try { res.end(); } catch {} return; }
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "池子里所有通道都失败了：" + lastErr }, null, 2));
  });

  server.listen(port, host, () => log("[pool] 模型网关已就绪 http://" + host + ":" + port + "（免费优先 → 付费兜底）"));
  return server;
}
