/**
 * 「免费模型路由池」网关 —— 模型请求的统一入口。
 *
 * 为什么要有它（一句话）：**免费通道会随时死掉、额度会用完、价钱差 200 倍**；
 * 只有一个中间层，才能在一处做"免费优先 → 付费兜底 → 换一家重试 → 记账"。
 * 具体动机与设计见 doc/模型通道与额度.md。
 *
 * 形态：
 *   容器里的 dsh ── baseURL 指过来 ──> 本网关 ──┬─> 开发池（Agnes 3.0 Flash / 魔搭 DeepSeek）
 *                                              ├─> API 池（Groq / 智谱 / OpenRouter，给小程序做问答）
 *                                              ├─> 付费通道（deepseek-flash）
 *                                              └─> （学生自带钥匙不走这里）
 *   鉴权：用实例那把平台钥匙（platform.token，同一个身份体系）
 *   记账：data/usage/<账号>/<日期>.jsonl，一行一次请求（含缓存命中/未命中/输出 + 价格点数）
 *
 * 设计取舍：
 *   · **零依赖**：只用 node 内置 http/fetch/fs —— 平台一贯风格，服务器上不会因装包失败起不来。
 *   · **只加载有钥匙的通道**：配了 5 家、只给了 1 把钥匙 → 就只启用 1 家（其余在 /v1/pool 里说明原因）。
 *   · **不编模型名**：默认配置里只放**已核实**的通道（Agnes / 魔搭 / Groq 等都实测过；
 *     deepseek 付费兜底用现成钥匙）。其余通道留好位置但默认关着，等拿到钥匙再按各家控制台的模型名填。
 *   · **上游原样透传**：请求体只改 model 字段；流式(SSE)原样转发，只在旁边偷看 usage。
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
// 按账号的额度覆盖（管理员在管理页设的）—— 见 quota-admin.mjs 顶部说明
import { effectiveCap, quotaOf } from "./quota-admin.mjs";
// 实验 key 的白名单（管理员在管理页勾"谁能用实验通道"）—— 见 experiment-whitelist.mjs 顶部说明
import { applyWhitelist } from "./experiment-whitelist.mjs";
import { ORBIT_PREFIX, config as orbitConfig, dispatch as orbitDispatch, visibleModels as orbitVisibleModels } from "./subscription.mjs";
import { loadCatalog, catalogChannels, catalogRoutes } from "./provider-catalog.mjs";
import { policyFor, permits } from "./account-policy.mjs";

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
    // ── 平台管理员自己的 CommandCode（2026-11-07 加，自带钥匙）──────────────
    // 为什么要它：香港机房到 Google/Gemini 是地区封的（直连和经 OpenRouter 都 403/400），
    //   而能扛长上下文的免费通道经常被上游限流 —— 这条是"自己有额度"的兜底。
    // ⚠️ allowUsers 只放 again：花的是他自己的 coding plan，不给学生共用。
    { id: "commandcode", kind: "free", label: "CommandCode（again 自己的 coding plan · 仅 again）",
      enabled: true, baseURL: "https://api.commandcode.ai/provider/v1",
      // 2026-11-08 他点名要 fast 版（上游 /provider/v1/models 里叫
      // "DeepSeek V4.1 Flash Fast (latest)"，只走 /chat/completions，正合网关的发法）。
      apiKeyEnv: "COMMANDCODE_API_KEY", model: "deepseek/deepseek-v4.1-flash-fast",
      timeoutMs: 90000, allowUsers: ["again"] },
    { id: "agnes", kind: "free", group: "agnes", groupLabel: "Agnes 3.0 Flash",
      label: "Agnes 3.0 Flash（免费 · 能看图 · 长上下文）", enabled: true,
      baseURL: "https://api.agnes-ai.cn/v1", apiKeyEnv: "AGNES_API_KEY",
      // 这把钥匙**只在 data/platform/llm-keys.json 里**（他 2026-10-25 定：三把都进钥匙文件）。
      // 不加这个开关的话，/etc/ai-platform.env 里同名的 AGNES_API_KEY 会**静默盖掉**文件里的值 ——
      // 改完文件、重启、一切看着正常，实际用的还是旧钥匙。见 keySourceOf 的注释。
      keysFromFile: true,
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
      // 上游限速（2026-10-25 查官方文档 + 实测核对）：免费/默认档文本模型**实际 10 RPM**。
      //   官方原话见 doc/模型通道与额度.md §25；实测 apk 那把连发第 10 次开始 429、约 1 分钟恢复。
      //   ⚠️ 同账号下多建 key 不叠加（文档 §8），所以这里是"每把钥匙 10 次"，不是"整家 10 次"。
      rpm: 10,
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
    // ── Agnes 的第二档：**同一个上游、同一个模型，只是换一把钥匙**（2026-10-25 加）──────────
    // 他给了一把 Agnes 的 apikey 和一把别人提供的 sk-…，要求"接进免费池"并"轮流使用，防止被并发卡"。
    //
    // 为什么是**两条通道**、而不是一条通道挂两把钥匙：
    //   · 钥匙按 keyId 查，一条通道只能有一个 keyId —— 两把钥匙在两个 name 下互不覆盖，
    //     各自还能单独换成别的上游（哪天某一把被禁用，只改这一条就行）；
    //   · 排在 `agnes` **后面**：同模型同速度，放前面没有收益，放后面只在它撞限速时接上。
    // ⚠️ 它**不是**"多出来的额度"：两把钥匙都属于 Agnes，限速按**账号**算 —— 并发被分摊到两个账号上，
    //    单个账号还是 ~9 次/分钟。**不要**去算"现在是 18 次/分钟"。
    // ⚠️ 网关对**同一条通道**的多把钥匙会先换钥匙再换家（见 handleChat 里的钥匙循环）；
    //    两条通道之间则是普通的 failover（先 agnes 一整条 → 再 agnes-2）。
    // 实测（2026-10-25，两把钥匙都跑了）：`/models` 200、chat 200；看图（画 3/7 问数字）全对；
    //   工具调用 auto / required 都对；`max_tokens` > 65536 → 400（所以 maxOutputTokens 必须带上）；
    //   连发第 10 次开始 429、约 1 分钟恢复；`thinking:{type:"disabled"}` **拦不住它思考**（和上面同一条上游）。
    // 三把钥匙 = 三个账号 = 三条通道（2026-10-25 他定：「这三把轮换用当作免费的主力」）。
    // 为什么一个账号一条通道、而不是一条通道挂三把钥匙：两者的限速效果一样（都按账号算），
    // 但分开以后**每条能单独禁用/换掉**（某一把被撤销时只动这一条，不碰另外两条）。
    // ⚠️ 合计约 30 次/分钟，但**每一把还是 10**；且这属于"多账号叠加"，
    //   官方条款 5.4 禁止"规避速率限制"，见 doc/模型通道与额度.md §25.2 —— 别再往上加账号。
    { id: "agnes-2", kind: "free", group: "agnes", groupLabel: "Agnes 3.0 Flash",
      label: "Agnes 3.0 Flash · 2 号（免费 · 限速满时切到它）", enabled: true,
      baseURL: "https://api.agnes-ai.cn/v1", apiKeyEnv: "AGNES_API_KEY_2", keyId: "agnes-2",
      keysFromFile: true,                 // 同上：钥匙只在钥匙文件里
      model: "agnes-3.0-flash",
      vision: true,
      maxOutputTokens: 65536,
      thinkingOffVia: "chat_template_kwargs",
      rpm: 10,                            // 同 agnes：每把钥匙 10 RPM（官方免费档实际值）
      applyUrl: "https://agnes-ai.cn/" },
    { id: "agnes-3", kind: "free", group: "agnes", groupLabel: "Agnes 3.0 Flash",
      label: "Agnes 3.0 Flash · 3 号（免费 · 限速满时切到它）", enabled: true,
      baseURL: "https://api.agnes-ai.cn/v1", apiKeyEnv: "AGNES_API_KEY_3", keyId: "agnes-3",
      keysFromFile: true,
      model: "agnes-3.0-flash",
      vision: true,
      maxOutputTokens: 65536,
      thinkingOffVia: "chat_template_kwargs",
      // 2026-10-31 他确认：这把是**充值账号**，不是免费档 → 试 20 RPM（企业认证档），观察 429。
      // 判据：跑一天，看 journalctl 里 "agnes-3 这把钥匙冷却" 与台账 429 的次数；
      // 明显变多就回 10（改这一行 + 发版）。其余两把仍是免费档 10，别一起改。
      rpm: 20,
      applyUrl: "https://agnes-ai.cn/" },
    // ── 2026-09-27 他拍板：**免费第一顺位给魔搭**（质量优先）──
    // 理由（tools/free-probe.mjs 实测）：同样的推理题，魔搭 3/3 对、智谱 3/3 错（0.3s 但答错）。
    // 对学习平台来说，"快 2 秒但答案是错的"比"慢 2 秒但答对"糟得多。
    // 代价两条：① 短问答每题慢 ~2s；② 它每天约 2000 次免费额度，用完 429 → 自动换 Agnes 的下一把钥匙。
    // ⚠️ 2026-11-01 起智谱已移出开发池（进 API 池），不要再写"回落到智谱"。
    // 上限他定的仍是 **6 万**（"6w 够了"）——不往上抬，避免上游因上下文过长白等一轮再回落付费。
    { id: "modelscope", kind: "free", label: "魔搭 DeepSeek-V4.1-Flash（每日免费额度）", enabled: true,
      baseURL: "https://api-inference.modelscope.cn/v1", apiKeyEnv: "MODELSCOPE_API_KEY",
      // 60 秒（不是全局 180 秒）：它台账里中位 **18.9 秒**、最大 97.9 秒 —— 大请求是真慢，
      // 但 180 秒只会让学生干等。60 秒还不出来基本就是这家今天不行了，早点换下一家。
      timeoutMs: 60000,
      // 实测（2026-09-26，绑定阿里云+实名后）：模型全部可用（此前 401 要求绑定阿里云），
      // 但**只有 DeepSeek-V4.1-Flash 真会调工具**（强制 tool_choice=required 也照调）；
      // 更快的 EA-29B-A4B(360ms)/LongCat-Flash-Lite(378ms) 都拒绝调工具 → agent 用不了。
      //
      // ⚠️⚠️ 2026-10-25 换 id（线上真事，白查了一轮）：旧名 `DeepSeek-V4.1-Flash` 在 `/models`
      //   里**还列着**，但真发请求回 400「has no provider supported」—— 就是"名字还在、没人服务"。
      //   同系列带日期后缀的 `-1017` 可用（实测：聊天 1.3s、工具调用 ✔、看图 ✔ 答对数字 4）。
      //   以后每换一次 id，都要**真的发一次请求**，不能只看 `/models` 列表。
      model: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
      vision: true,                       // 实测能看图（见上面「看图怎么标」）
      // 2026-09-26 夜：免费通道能扛的上限抬到 6 万（原来 1.2 万）——"大活儿也先走免费"。
      maxPromptTokens: 60000,
      // 每日免费调用额度（2026-09-27 查实，两个来源对上：阿里云开发者社区《…注册就送每日2000次调用！》
      // + 第三方接入指南的「免费额度与限制」表）。
      // ⚠️ 这是**按账号/Key** 算的，而**全班共用同一把 key** → 2000/天是**全平台共享**，不是每人 2000。
      // 接口本身不返回额度响应头（真发请求验过），所以数字只能查文档。见 doc/模型通道与额度.md §10。
      dailyQuota: 2000,
      applyUrl: "https://modelscope.cn/my/myaccesstoken" },
    // 智谱：**现在在 API 池**（2026-11-01 他拍板「免费模型大砍，日常开发只用 Agnes+魔搭」后移过来的）。
    // 它仍然值得留着：会调工具、快，适合学生自己项目里的日常问答；只是不再参与开发池的路由。
    // ── 2026-10-18 他换型：「免费池怎么一直路由到 glm4.flash，根本没有工具调用能力，加一个 4.7flash」──
    // 旧型 `glm-4-flash-250414` 的问题：2026-09-26 那次实测它"支持工具调用"，但**只测了强制
    //   tool_choice=required 的那一种**，而且旧型本来就不擅长多步推理（3 次全错）；
    //   学生在工作台里一路落到它身上，agent 就只会说不会干。他说的"根本没有工具调用能力"就是它。
    // 换 `glm-4.7-flash`（官方文档 2026-10-18 现场查的：<https://docs.bigmodel.cn/cn/guide/models/free/glm-4.7-flash>）：
    //   30B 级、**200K 上下文 / 128K 输出**、Function Calling，官方原话是"面向 Agentic Coding
    //   强化了编码、长程任务规划与工具协同…**工具调用时指令遵循更强**"—— 正好补上"便宜但不会调工具"这个洞。
    // ⚠️ 它曾在同一把 key 上回 429「访问量过大」—— 所以 API 池里也排在 Groq 之后。
    // ⚠️ 学生说"老是落到 glm 4 flash"的历史原因：旧免费链里能调工具的只有 agnes / 魔搭，
    //   那两家撞限后剩下的就是它。2026-11-01 起它不再在开发链里，这个问题从路由上消失。
    { id: "zhipu", kind: "api", label: "智谱 GLM-4.7-Flash（API 池 · 会调工具）",
      baseURL: "https://open.bigmodel.cn/api/paas/v4", apiKeyEnv: "ZHIPU_API_KEY", model: "glm-4.7-flash",
      // 保留"免费只管日常小问答"这个定位（2026-09-26 定；剔通道那段已不按它剔，只用于降级排序）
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
    // ❌ 2026-10-25 他给了新钥匙，再验一次：**不带钥匙也 403**（`{"error":{"message":"Forbidden"}}`，
    //    Cloudflare 边缘、cf-ray 在 HKG）→ 是**地区/出口拦截**，不是钥匙的问题。
    //    当天的结论：换钥匙没用，除非给服务器挂一个"支持地区"的出口（和 Gemini 同一个形状）。
    // ✅ 2026-10-25 通了：**必须经地区中转**（直连时本机与香港服务器都 403，连不带钥匙都 403；
    //    Cloudflare Worker 中转也被拦 —— 它拦的是 Cloudflare 的出口 IP）。
    //    实际能通的是 Val Town 那台（非 CF 出口），中转地址放在 `data/platform/llm-pool.json`
    //    的 `baseURL` 里（文件对 baseURL 说了算），**不进 git**。
    //    实测 `qwen/qwen3.8-27b`：聊天 200、工具调用 ✔、看图 ✔（画 7 答 7、画 4 答 4）。
    //    `openai/gpt-oss-120b` 工具也能调，但**看图 400** → 不能标 vision。
    // ⚠️ 免费档**按 token 限速**（响应头 `x-ratelimit-limit-tokens` 5000~8000/分钟），
    //    所以 `maxPromptTokens` 压到 6000：大上下文直接跳过它，别等上游 429。
    // 2026-10-25 实测吐字速度（同一段 600 字，经中转）：gpt-oss-20b **932 tok/s**、
    //   qwen3.8-27b 544、gpt-oss-120b 410。所以**快的这条用 gpt-oss-20b**（它只收文本、看不了图，
    //   所以 vision 不能标 —— 标了就是骗人，带图的请求会被退回来）。
    { id: "groq", kind: "api", label: "Groq gpt-oss-20b（API 池 · 最快 ~930 tok/s）", enabled: true,
      baseURL: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY",
      model: "openai/gpt-oss-20b",
      maxPromptTokens: 6000,
      applyUrl: "https://console.groq.com/keys" },
    // 同一条上游、同一把钥匙，**只为看图**：gpt-oss-20b 回 "content must be a string"，
    //   而 qwen3.8-27b 实测能读图（画 7 答 7、画 4 答 4）。拆成两条，带图时才轮到它。
    { id: "groq-v", kind: "api", label: "Groq qwen3.8-27b（API 池 · 能看图）", enabled: true,
      baseURL: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY", keyId: "groq",
      model: "qwen/qwen3.8-27b",
      vision: true,
      maxPromptTokens: 6000,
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
    { id: "openrouter", kind: "api", label: "OpenRouter dots-3-note-preview:free（API 池 · 垫底）", enabled: true,
      baseURL: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY",
      maxPromptTokens: 12000,
      // 2026-09-26 的选型：17 个 :free 里多数要么 403/429、要么根本不会调工具
      // （cohere/north-mini、liquid/lfm-2.5）。
      // ⚠️ 2026-09-29：「测试线路」按钮抓到 `ling-3.0-flash-fin:free` 已经**不再免费**
      // （404「This model is unavailable for free」）—— 配置看着好好的、上游其实早死了。
      // 换成同门新版 `ling-3.0-flash-sante:free`（实测：调工具 ✔、多步推理 ✔、约 1~2s）。
      //
      // ⚠️⚠️ 2026-10-25 又死了一次（和上次同一个形状）：`ling-3.0-flash-sante:free` 回
      //   404「is no longer available on OpenRouter」。这次换成实测过的 `dots-3-note-preview:free`：
      //   聊天 200 / 1.9s、工具调用 ✔、**看图 ✔（画"7"答对）**、上下文 512K。
      //   同批实测里 `nvidia/nemotron-3.5-super-vl:free` 聊天和工具都行、但**看图返回空**（别标 vision）；
      //   `thinkingmachines/inkling:free` 直接 403「only available on agentic harnesses」。
      model: "dots-studio/dots-3-note-preview:free",
      freeOnly: true,                     // 只许用 :free 结尾的（免得误测/误用收费模型）
      vision: true,                       // 2026-10-25 实测 dots-3-note-preview:free 看得懂图（画 7 答 7）
      // ⚠️ 30 秒（不是全局 180 秒）：它是**垫底**那条，轮到它时前面都失败了。
      //    线上实测它会卡满 200 秒再回 400（上下文超上限）—— 白等 3 分钟。
      //    30 秒还不出来基本就是不会出来了，早点失败让学生看到人话。
      timeoutMs: 30000,
      applyUrl: "https://openrouter.ai/keys" },
    // ✅ 2026-09-26 实测：/models 未带 key 就返回 200（可达）。免费额度按它自己的政策。
    // ⚠️ 2026-10-25 重新验：**线上那把 nvapi- 钥匙已经失效** —— 85 个模型的聊天全部
    //   403「Authorization failed」。注意 `/models` **不带钥匙也回 200**，所以"能列出模型"
    //   根本不能证明钥匙有效（这次差点又只看列表就下结论）。等换新钥匙再填 model。
    //   现在 model 空 → liveChannels 不会选它，等于自动关着，不用额外改 enabled。
    { id: "nvidia", kind: "api", label: "NVIDIA NIM（API 池 · 钥匙待换）", enabled: true,
      baseURL: "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", model: "",
      applyUrl: "https://build.nvidia.com/" },
    // ✅ 实测可达（401 = 只差 key），国内线路；免费额度要实名。
    { id: "siliconflow", kind: "api", label: "硅基流动 SiliconFlow（API 池）", enabled: true,
      baseURL: "https://api.siliconflow.cn/v1", apiKeyEnv: "SILICONFLOW_API_KEY", model: "",
      applyUrl: "https://cloud.siliconflow.cn/account/ak" },
    // 2026-10-02 他拍板：「稳定通道只要一个模型就可以了，就是 DeepSeek V4.1」
    //   —— 于是这是**唯一**一条 kind: "paid" 的通道。凡是"稳定"的路线都只走它，不再到处兜底。
    //   实测（同一天）：deepseek-flash 的 /models 自报 default_level=high，
    //   也就是 DeepSeek-V4.1-Flash；报价见下面的 prices 表。
    //   ⚠️ 2026-10-17：上游把**同名** `deepseek-flash` 升到了 DeepSeek-V4.1-Flash-1017
    //   （官方更新日志：Agent/编码提升、输出更短；调用名与单价都不变）——
    //   所以池子里这条**不用改模型名**，也不用换 key，学生下一次请求拿到的就是新版。
    //   label 跟着带上 "Flash"，好让「模型与额度」页看得出稳定通道用的是哪一档。
    { id: "deepseek", kind: "paid", label: "DeepSeek V4.1 Flash（稳定通道 · 唯一一家）",
      baseURL: "https://api.deepseek.com", apiKeyEnv: "DEEPSEEK_API_KEY", model: "deepseek-flash",
      // 实测能看图（见上面「看图怎么标」）—— **这条就是学生说的"稳定通道"**，
      // 它能不能看图，直接决定 `input: [text, image]` 那个声明能不能写（见 server/mymodel.mjs）。
      vision: true,
      // 实测（2026-09-26）：思考模式下它**不接受** tool_choice="required"（HTTP 400
      // "Thinking mode does not support this tool_choice"），但 auto 会正常调工具。
      // 标上这个，网关会把 required 降级成 auto —— 否则万一客户端发 required，这条泳道就白挂了。
      noToolChoiceRequired: true,
      applyUrl: "https://platform.deepseek.com/api_keys" },
    // ── 实验通道：GPT-6 Luna（2026-11-01 加，**只给白名单**；名单在管理页勾，出厂是 again / tanglai）──
    // 他花钱买了一把 OpenAI 的 key（和另一个同学各出 40），要接进来给两个人试。
    //
    // 为什么不是直连：`api.openai.com` 在**本机**和**香港服务器**上都是
    //   403 `unsupported_country_region_territory`（2026-11-01 两边都实测过）。
    //   只有 Val Town 那台（出口在美国）能过 —— 就是下面这个中转。
    // ⚠️ 这意味着它是**绕地区限制**的用法，条款上站不住：OpenAI 随时可以封 key / 封这个出口。
    //   所以刻意做成：kind "luna"（自己一档，不进 free/paid 两条链）+ allowUsers 白名单（别人选不到）。
    //
    // 实测（2026-11-01，服务器上原样请求，不是看文档猜的）：
    //   · `/openai/v1/models` 200，列表里有 gpt-6-luna；
    //   · 普通对话 1.17s 回 "pong"；带工具 2.17s 正确回 get_weather({"city":"Beijing"})；流式正常；
    //   · `max_tokens` → 400（只认 max_completion_tokens）；带工具时必须 `reasoning_effort:"none"`。
    // ⚠️ kind 用**自己的一档 "luna"**、不用 "test"（2026-11-01 实测踩到）：线上还挂着一台
    //    `test-nemotron`（kind:"test"），它排在前面且对所有人可见 —— 走 "test" 档时
    //    学生的 `pool-luna` 会先被 nemotron 接走，看着像"Luna 变成了 Nemotron"。
    //    一档只挂一条通道，链里就只会是它。
    { id: "gpt-luna", kind: "luna", label: "GPT-6 Luna（实验 · 经中转 · 仅指定账号）", enabled: true,
      baseURL: "https://groq-gemini-relay.val.run/openai/v1", apiKeyEnv: "OPENAI_API_KEY",
      model: "gpt-6-luna",
      // 只认这个名字（见上面实测 ③）；buildUpstreamBody 里按这个字段改名
      maxTokensField: "max_completion_tokens",
      // 带 function tools 必须关推理，否则 400（官方要求走 /v1/responses）
      toolsNeedReasoningNone: true,
      // `temperature: 0` 它不收（实测 400「does not support 0 with this model」）——
      // 「测试线路」那个探针固定发 temperature:0，不删掉的话按钮永远报 400。
      stripParams: ["temperature"],
      // 中转的门禁头：值是**环境变量名**，真实值只放 /etc/ai-platform.env，不进仓库、不进日志
      extraHeadersEnv: { "X-Relay-Key": "RELAY_GATE_KEY" },
      // 实验通道标记：名单不再写死，改成**管理页可改**的白名单（2026-11-01 他要求）——
      //   名单文件 data/platform/experiment-whitelist.json，见 experiment-whitelist.mjs。
      //   下面这个 allowUsers 只是**出厂默认**（文件还没落地时用它），管理员一保存就以文件为准。
      experiment: true,
      allowUsers: ["again", "tanglai"],
      // 工作台下拉里那一项的 id / 名字（applyPoolModel 的 extraModels 用，见 app.mjs）
      dshModel: "pool-luna",
      dshName: "实验：GPT-6 Luna（经中转 · 自费）",
      // ⚠️ 2026-11-01 实测踩到的：网关默认会给上游发 `thinking:{type:"disabled"}`（池子默认 off），
      //   而 OpenAI 直接回 400「Unknown parameter: 'thinking'」。所以这条通道必须声明
      //   `thinking:"default"`（= 别碰思考参数），否则每次请求都 400 → 白算一次换家。
      thinking: "default",
      // 看图没实测过 → 不声明（宁可少声明，见上面「看图怎么标」）
      vision: false,
      // 实测 100000 能收；再大没试，先按 10 万夹（客户端发 384000 也不会把上游惹毛）
      maxOutputTokens: 100000 },
    // ── 「测试」通道 2026-10-18 全部撤掉（他拍板：「全部撤掉吧，留个 openrouter 名字就行」）──
    // 撤的是 space-bunny（stealth/space-bunny-alpha，2026-09-23 上架、2026-09-28 我们加进测试路由）：
    //   OpenRouter 的 /api/v1/models 里已经**没有它**，`.../models/stealth/space-bunny-alpha/endpoints`
    //   仍然回 200 但 `endpoints: []` —— 就是"名字还在、但没有一家在服务"，和上面 ling 那次同一个形状。
    // ⚠️ 顺带查出一条更要紧的：**免费垫底的 openrouter 通道也空了**（ling-3.0-flash-sante:free
    //   endpoints 为空、:free 名单里已经没有它）。他的处理是"撤掉全部测试通道、只保留 openrouter 这个名字"，
    //   所以那条通道**本次一个字没改**，只是这里留个记号 —— 下次动 openrouter 之前先实测。
    // 于是现在**没有 kind:"test" 的通道**：routes 里的 pool-test / test 保留（学生端下拉框和文档都写着），
    // 点到它时网关找不到测试通道 → 503 人话。哪天真有新模型，往这里加一条 kind:"test" 即可，不用改路线表。
  ],
  // 模型名 → 用哪些 kind 的通道（顺序即优先级）。dsh 那边把 model 填成 pool / pool-free / pool-paid
  // pool-test / test = 只走「测试」通道（2026-10-18 起没有测试通道了，见上面那段，点了回 503）
  // pool-paid-think = 与 pool-paid 同链路（只走付费），差别只在**开思考**（见下面 routeThinking）
  // pool-luna = 实验通道（kind:"luna"，线上那条 gpt-luna），只有白名单账号调得到
  //   （名单来自 data/platform/experiment-whitelist.json，loadPool 末尾 applyWhitelist 合并进来）。
  //   为什么单开一条路线、而不是让 dsh 填 `ch:gpt-luna`：模型 id 里带冒号要赌 dsh 不拆，
  //   而路线名是普通标识符 —— 少一个不确定（2026-11-01）。
  //   为什么要单独一档 kind：线上的 `test-nemotron` 也是 kind:"test"、排在前面、对所有人可见，
  //   共用 "test" 档时 pool-luna 会先被 nemotron 接走（实测踩到）。
  //
  // ── 「开发池」与「API 池」分开（2026-11-01 他拍板）──────────────────────────
  // 他的原话：「免费模型大砍，日常开发只能用 agnes+modelscope」「抽出一部分给大家做 api
  //   放自己项目里面，比如日常问答，groq 承受不住开发但这种问题可以」。
  // 所以：
  //   · kind:"free" = **开发池**，只剩 Agnes（三把钥匙一组）+ 魔搭。答得准、会调工具、能看图，
  //     适合在工作台里写代码/多步任务。
  //   · kind:"api"  = **API 池**，Groq / 智谱 / OpenRouter 这些。快、便宜，适合"问一句答一句"
  //     的小脚本，不扛多步 agent、上下文也小 —— 不要拿它跑开发。
  //   · 两条路线互不兜底：pool 永远不会落到 api（否则"砍掉"就是假的）；
  //     api 也不会偷偷用 paid（学生做的小项目不该悄悄花额度）。
  // 想临时用某一条：仍然可以 ch:<id> 点名（见 /v1/pool 的 namedChannels）。
  routes: { pool: ["free", "paid"], auto: ["free", "paid"], "pool-free": ["free"], "pool-paid": ["paid"], "pool-paid-think": ["paid"], "pool-test": ["test"], test: ["test"], "pool-luna": ["luna"],
    // API 池：日常问答 / 小脚本。两个名字都认（api 短，api-light 说得更清楚）。
    api: ["api"], "api-light": ["api"] },
  // ── 额度用完时，「稳定」那两条路**不许被免费通道兜底**（2026-10-02 他定的）──
  // 他的原话：「稳定通道只要一个模型就可以了，就是 DeepSeek V4.1」。
  //
  // 默认行为（不在这里列出的路线）是 2026-09-27 那次真事故修出来的：额度用完就**降级到免费**，
  // 宁可慢也不掐断活。这条对默认路（pool）仍然成立 —— 它本来就在免费上跑。
  // 但「稳定模式」是学生**明确选了"我要稳、我要快"**才走的：那时候把他悄悄甩到免费小模型上，
  // 等于骗他 —— 他还以为在用 DeepSeek V4.1。所以这两条路改成**明说**（503 + 人话），
  // 让他自己决定是等额度、还是切回「免费模式」。要找回旧的"温柔降级"就删掉下面这两行。
  "routeFallbackTo": { "pool-paid": [], "pool-paid-think": [] },
  // ── 「免费路线不许落到付费」（2026-10-04 他要求）────────────────────────
  // 他的原话：「把免费池不允许路由到付费模型这个加上」。
  //
  // 为什么必须由网关强制、而不是靠配置自觉：
  //   2026-10-04 实测（again 的会话）—— 他明明在用「免费模式」，却走了付费 deepseek 并烧掉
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
  // ⚠️ 搜索/抓取的按次价**不写在这里**：它不是"每条通道 × 每百万 token"，而是每天兜底的次数闸
  //   + 单价常量 WEB_CALL_COST（见上面 handleWebTool 那段），2026-10-17 加。
  prices: {
    "deepseek-flash": { hit: 0.003, miss: 0.15, out: 0.6 },
    "deepseek-v4-pro": { hit: 0.022, miss: 0.66, out: 1.98 },
    // GPT-6 Luna（2026-11-01 加的实验通道）：价目抄 OpenRouter 的公开报价
    // （prompt $1/M、cache read $0.01/M、completion $0.5/M）。⚠️ 这是转售价，不是 OpenAI 官方价；
    // 哪天换成官方 key 要按官方价目重算，否则账上只是"差不多"。
    "gpt-6-luna": { hit: 0.01, miss: 1, out: 0.5 },
    // 免费通道显式记 0：账上"点数 0"比 null 清楚（null 说不清是免费还是没算出来）
    // 智谱免费那条（2026-10-18 由 glm-4-flash-250414 换成 glm-4.7-flash，见通道注释）。
    // 旧名一并留着：台账里还有历史记录，删了那几天会变成"不知道价"的 null。
    "glm-4.7-flash": { hit: 0, miss: 0, out: 0 },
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

// 文件里与代码不一致的能力字段：**每种不一致每个进程只提醒一次**（2026-11-01 晚统一，见下面那段）。
// 线上文件里那些旧值（kind:free、旧的 model 名…）本来就不会跟着代码改，每请求刷一遍只会把日志淹掉。
const capWarned = new Set();

function withProviderCatalog(root, pool) {
  let catalog;
  try { catalog = loadCatalog(root); } catch (e) { console.warn("[provider-catalog] 使用空目录：" + String(e.message ?? e)); catalog = { version: 1, providers: [], routes: {} }; }
  const additions = catalogChannels(catalog).filter((c) => !pool.channels.some((old) => old.id === c.id));
  const routeData = catalogRoutes(catalog);
  for (const name of Object.keys(routeData.routes)) if (Object.hasOwn(pool.routes || {}, name)) throw Error("目录 route 与平台内置 route 冲突：" + name);
  for (const name of Object.keys(routeData.routes)) if (!routeData.routes[name].length) delete routeData.routes[name];
  return {
    ...pool,
    channels: [...pool.channels, ...additions],
    routes: { ...(pool.routes || {}), ...routeData.routes },
    freeOnlyRoutes: [...new Set([...(pool.freeOnlyRoutes || []), ...routeData.freeOnlyRoutes,
      ...additions.filter((c) => c.freeOnlyRoute).map((c) => c.freeOnlyRoute)])],
    routeThinking: { ...(pool.routeThinking || {}), ...routeData.routeThinking },
    routeFallbackTo: { ...(pool.routeFallbackTo || {}), ...routeData.routeFallbackTo },
  };
}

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
      // ── 逐通道能力继承：`vision` / `model` / `label` 等**能力事实从代码继承**──────────────
      // 前提（上面那段）：文件的 channels 整块决定"有哪些通道、开不开、用哪把 key"。
      // 但有几个字段描述的是"这条上游**是什么**"，不是运维开关 —— 它们必须跟代码走：
      //   ① `vision`（2026-10-03 踩到）：代码标了能看图、线上文件是旧的没这个字段 →
      //      **整个看图功能一声不响地关掉**：发了版、`/v1/pool` 里却没有，学生发图仍被拒。
      //   ② `model` / `label`（2026-10-18 又踩了同一个形状）：代码里把 zhipu 换成 glm-4.7-flash、
      //      发版、重启，结果 `/v1/pool` 里还是 `glm-4-flash-250414` —— 线上 llm-pool.json
      //      写着 `"model": "glm-4-flash-250414"`，盖掉了代码。**"改代码就能换型"变成了假的**。
      //   ③ `maxOutputTokens` / `thinkingOffVia`：同样是"这家上游的脾气"，代码补上、文件没有时要生效。
      // 规则：能力字段**一律以代码为准**（文件里写别的 → 打一行警告，不再静默）；
      //   运维要调的字段（enabled / apiKeyEnv / keyId / timeoutMs / maxPromptTokens / dailyQuota）
      //   仍然文件说了算。"有哪些通道"也仍然 100% 由文件决定。
      // ⚠️ `vision: false` 是**例外，保留"手工关掉"的能力**（2026-10-03 定下它时就承诺过这条；
      //   .runtime/test-pool-vision.mjs 钉着它）。其余的"文件里写了啥"一律被代码覆盖。
      // ⚠️ `freeOnly` 不在这个名单里：它是**安全闸，必须 fail-closed** —— 文件里多标了无害，
      //   少标了就成了"免费路可能扣钱"，所以永远取 `文件 || 代码`（只许收紧、不许放松）。
      // ⚠️ `rpm` 必须在这张名单里（2026-10-25）：它是"上游给多少"的**事实**，不是运维开关。
      //   不加的话，服务器上那份旧 llm-pool.json 里没有 rpm → 限速在线上静默不生效，
      //   本机自检全绿、线上照样 429 —— 正是 2026-10-18 换型那次踩过的同一个形状。
      const CAPABILITY = ["model", "label", "maxOutputTokens", "thinkingOffVia", "noToolChoiceRequired",
        "noStreamUsage", "rpm", "keysFromFile",
        // `thinking`（2026-11-01 加）：也是"上游吃不吃这个参数"的事实 —— gpt-luna（OpenAI）收到
        // `thinking:{type:"disabled"}` 直接 400，代码里必须能声明"别碰"。
        // 文件里写了别的（如某条要强制开思考）不生效，会打一行警告（见下面那段）。
        "thinking",
        // `kind` / `group` / `groupLabel`（2026-11-01 加）：同样是"这条通道是什么"，不是运维开关。
        // ⚠️ 必须进这张表，否则线上 llm-pool.json 里旧的 `kind:"free"` 会**盖掉**代码里的切分 ——
        //    "免费池已经砍到只剩 Agnes + 魔搭"在文件面前是假的，学生照样被路由到 groq/智谱。
        //    （和 2026-10-18 的 model 那次是同一个形状。）
        "kind", "group", "groupLabel",
        // `experiment` / `dshModel` / `dshName`（2026-11-01 加）：实验通道的身份与它在工作台下拉里的样子。
        // 必须进这张表，否则线上 llm-pool.json 里那条 gpt-luna 不会带上 experiment 标记 ——
        // 白名单就**完全不生效**（自费 key 对全班开放），而且一点症状都没有。
        "experiment", "dshModel", "dshName"];
      const codeById = new Map(DEFAULT_POOL.channels.map((c) => [c.id, c]));
      merged.channels = merged.channels.map((c) => {
        const d = codeById.get(c.id);
        if (!d) return c;
        const out = { ...c };
        for (const k of CAPABILITY) {
          if (d[k] === undefined) continue;
          // ⚠️ 2026-10-23 加：代码里**留空**的字段（目前只有 NVIDIA / 硅基流动的 model）让配置文件说了算。
          //   为什么：这两条上游「有什么模型」本来就要看控制台，代码里没有可信的名字 ——
          //   写成 "" 又不许文件改，等于"加钥匙也没用"，而换一次型号还得发一次版。
          //   留空 = "我不知道，运维填"；代码里有值（包括 true/false）仍然以代码为准。
          if (d[k] === "") continue;
          if (c[k] !== undefined && JSON.stringify(c[k]) !== JSON.stringify(d[k])) {
            const key = c.id + "\u0000" + k + "\u0000" + JSON.stringify(c[k]);
            // ⚠️ **每种不一致每个进程只提醒一次**（2026-11-01 晚改）。
            //    原来只对 kind/group 去重，其余（model / label / rpm…）**每个请求都刷一遍**。
            //    线上实测：日志 65437 行里有 36210 行是这类告警（55%），最近 300 行占了 290 行 ——
            //    真出问题时想找一行有用的，得先翻过几百行"××在配置文件里是……"。
            //    提醒的意义是"让人去改文件"，一次就够；要复核随时看 /v1/pool。
            if (!capWarned.has(key)) {
              console.warn("[pool] 通道 " + c.id + " 的 " + k + " 在配置文件里是 " + JSON.stringify(c[k]) +
                "，代码里是 " + JSON.stringify(d[k]) + " —— 以**代码**为准（这几项是上游能力事实，不是运维开关）");
              capWarned.add(key);
            }
          }
          out[k] = d[k];
        }
        // 实验通道的**默认名单**：文件里没写 allowUsers 时用代码里的（2026-11-01 加）——
        // 不然线上那份旧 llm-pool.json（只写了通道、没写名单）会让这条通道变成"谁都不可用"。
        // 真正的名单由管理页那份文件决定，见 applyWhitelist（loadPool 最后一步）。
        if (d.experiment === true && out.allowUsers === undefined && Array.isArray(d.allowUsers)) out.allowUsers = d.allowUsers;
        // 看图：代码标 true 就生效（文件没写时），文件写 false 仍可手工关掉（见上面 ⚠️）
        if (c.vision === undefined && d.vision !== undefined) out.vision = d.vision;
        // 免费闸：只许收紧（文件或代码任一说 true 就 true），不许放松
        if (d.freeOnly === true) out.freeOnly = true;
        return out;
      });
      // 只声明了"认识"但没配 kind 的路线，等于点了就报 503 —— 早一点说出来，别等学生踩
      for (const [name, kinds] of Object.entries(merged.routes)) {
        if (!Array.isArray(kinds) || !kinds.length) console.warn("[pool] 路线 " + name + " 没配任何 kind，会被判成不可用");
      }
      // 最后一步：把「实验 key 的白名单」合并进来（2026-11-01）——
      // 只有 experiment:true 的通道会被改名册；名单存在 data/platform/experiment-whitelist.json，
      // 管理员在管理页勾完**下一次请求就生效**（这个函数每个请求都会跑一次）。
      return applyWhitelist(root, withProviderCatalog(root, merged));
    }
  } catch {}
  return applyWhitelist(root, withProviderCatalog(root, { ...DEFAULT_POOL, file: f }));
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
/** 钥匙文件里这条通道配的钥匙（可能是一组；兼容老写法"单个字符串"） */
function fileKeysOf(root, ch) {
  try {
    const f = path.join(root, "data", "platform", "llm-keys.json");
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    const raw = (ch.keyId != null ? j[ch.keyId] : undefined) ?? j[ch.id] ?? j[ch.apiKeyEnv];
    return (Array.isArray(raw) ? raw : [raw])
      .map((x) => (x == null ? "" : String(x).trim()))
      .filter(Boolean);
  } catch { return []; }
}

/**
 * 这条通道的钥匙从哪来。
 *
 * 默认优先级（老行为）：**环境变量 > 钥匙文件**。
 * 但 `keysFromFile: true` 时反过来：**钥匙文件里有就用文件的，环境变量不再参与**（2026-10-25 加）。
 *
 * 为什么需要这个开关（他 2026-10-25 定「三把都写进 llm-keys.json」）：
 *   环境变量优先级更高，意味着**文件里写的那把会被静默忽略** —— 改完文件、重启、看着一切正常，
 *   实际用的还是环境变量里那把旧钥匙。这种"改了没生效、且没有任何提示"的坑，
 *   平台已经踩过好几次（2026-10-18 的 model / vision 都是同一个形状）。
 *   所以给一条通道一个明说的地方：这条的钥匙只在文件里。
 *
 * ⚠️ 注意这里是"文件里有才优先"，**不是**"只读文件"：文件里还没填时仍然退回环境变量，
 *   免得发版顺序一错就把整条通道弄丢（deploy 先于填钥匙的话）。
 */
export function keySourceOf(root, ch, env = process.env) {
  const file = fileKeysOf(root, ch);
  if (ch.keysFromFile && file.length) return { keys: file, from: "file" };
  const fromEnv = env[ch.apiKeyEnv];
  if (fromEnv) return { keys: [String(fromEnv).trim()], from: "env" };
  return { keys: file, from: file.length ? "file" : "none" };
}

export function keyOf(root, ch, env = process.env) {
  return keySourceOf(root, ch, env).keys[0] ?? "";
}

/**
 * 一条通道的**全部**钥匙（2026-10-25 加：同一个上游的多把钥匙轮流用，分摊限速）。
 *
 * 为什么需要：上游的限速是**按账号（按 key）**算的。Agnes 实测 ~9 次/分钟、按 key 算 ——
 * 一个班几十个人同时聊天，一把 key 不到一分钟就撞 429，撞了就得换下一家（换家 = 学生被悄悄甩到别的模型）。
 * 多一把 key 就把这个额度**翻一倍**，而不是"多一条通道"（多通道只会让 9 次/分钟被两家平分，一点没多）。
 *
 * 形态：`llm-keys.json` 里那一项可以写成字符串（老写法）或字符串数组（新写法）。
 * ⚠️ 数组里的钥匙**必须属于同一个上游/同一个模型**：网关会在 429 时从一把换到另一把，
 *   换的只是"哪个账号的额度"，不换家 —— 所以学生的模型自始至终没变（这点和 failover 换家不同）。
 * ⚠️ 去重：同一个值写两遍不算两把（否则会"轮到一个早就该淘汰的洞里"）。
 */
export function keysOf(root, ch, env = process.env) {
  // 来源与优先级见 keySourceOf（`keysFromFile` 就是"文件优先"的开关）；这里只是去重
  return [...new Set(keySourceOf(root, ch, env).keys)];
}

/**
 * 这条通道这次该先用哪把钥匙（轮流，2026-10-25）。
 *
 * 轮转的粒度是**每一次上游尝试**，不是每一条通道 —— 因为"撞 429 换成另一把"发生在一次请求内部，
 * 要能把游标推着走。每把钥匙的"上次被挑中"记在内存里（进程重启清零，无所谓：这只是分摊，
 * 不是正确性）。**不用随机**：随机会让同一把钥匙连续被挑中好几次，分摊不均。
 * 只有一把钥匙时直接返回它，行为和老版本一模一样。
 */
const keyTurn = new Map();   // "通道id" → 上一次用到的钥匙下标
/**
 * 挑一把钥匙：**先从"这一分钟还有余量"的钥匙里轮流挑**（2026-10-25 加限速之后）。
 *
 * 为什么不能只轮转、不看余量：上游按**账号**限速（Agnes 免费档 10 RPM，见下面 upRpmOf 的注释），
 * 轮转只保证"摊得均匀"，摊到一把已经烧满 10 次的钥匙上仍然是 429 ——
 * 那一次往返白花，还会被上游记账。所以轮转必须**跳过没余量的**。
 *
 * @returns {string} 有容量时返回该钥匙；**全都满了返回 ""**（调用方据此跳过这家，别发请求）
 */
export function nextKeyOf(root, ch, env = process.env, now = Date.now()) {
  const keys = keysOf(root, ch, env);
  if (!keys.length) return "";
  const rpm = upRpmOf(ch);
  if (!(rpm > 0)) {                       // 没配上游限速（老通道）→ 行为和以前一模一样
    if (keys.length <= 1) return keys[0];
    const i = keyTurn.get(ch.id) ?? -1;
    const pick = keys[(i + 1 + keys.length) % keys.length];
    keyTurn.set(ch.id, keys.indexOf(pick));
    return pick;
  }
  // 有容量的钥匙按轮转顺序排一遍，取第一个
  const n = keys.length;
  const start = (keyTurn.get(ch.id) ?? -1) + 1;
  for (let step = 0; step < n; step++) {
    const idx = ((start + step) % n + n) % n;
    const k = keys[idx];
    if (keyHasRoom(ch, k, rpm, now)) {
      keyTurn.set(ch.id, idx);
      return k;
    }
  }
  return "";                              // 全都烧满了
}

// ── 上游限速：按**钥匙**（= 上游的账号）算每分钟发了几次（2026-10-25 加）────────
/**
 * 为什么网关自己也要限：官方文档写死了 —
 *   · 免费/默认档文本模型**实际 10 RPM**（2026-09-23 由 20 下调；允许发起 30、实际只给 10）；
 *   · 企业认证 20 RPM；Token Plan 1000 RPM（另受每 5 小时/每周次数配额）；
 *   · ⚠️ **同账号下多建 key 不叠加**，它们共享同一个池（文档 §8：限制按"密钥类型"共享）。
 *     所以"多把钥匙"能加容量**只当我们用的是不同账号的钥匙**（目前 agnes / agnes-2 就是）。
 * 实测（2026-10-25）：apk 那把连发第 10 次开始 429、约 1 分钟恢复 —— 和官方的 10 RPM 对得上。
 *
 * 为什么必须在**我们这边**先掐，而不是等上游 429：
 *   429 往返一次要 200~900ms，而且每发一次都算一次请求；一个 agent 轮次几十个请求，
 *   学生看到的就是"一会儿快一会儿卡"。提前掐掉能换来两件事：① 不白白消耗上游的计数；
 *   ② 这家满了就直接走下一家，学生那头是连续的。
 *
 * ⚠️ 这是**单进程内存**计数（平台就是单进程，见 RATE_PER_MIN 那段同样的理由）：
 *   重启清零、多进程会各算各的。限速是"别把对方惹毛"，不是计费，这个精度够。
 */
const keyWindow = new Map();    // "通道路径\u0000钥匙指纹" → {at:[时间戳...], cool:直到何时}
const KEY_WINDOW_MS = 60000;

/** 钥匙的指纹：只用于**区分**，不进日志、不打印（日志里出现钥匙就是事故） */
function keyFp(key) { return createHash("sha256").update(String(key)).digest("hex").slice(0, 12); }

/** 这条通道的上游 RPM 上限（`rpm` 字段；没写就是 0 = 不管） */
export function upRpmOf(ch) { const n = Number(ch?.rpm); return n > 0 ? n : 0; }

// ⚠️ 计数按 **(上游地址 + 钥匙)** 分桶，**不是按通道**（2026-10-25 改）。
//   为什么：同一把钥匙完全可能被挂在两条通道上（比如线上 `agnes` 读环境变量、
//   我们又在 llm-keys.json 里给另一个 id 配了同一把）。按通道分桶就会把一个账号算成两个账号，
//   限速当场翻倍 → 上游 429。按"地址+钥匙"分桶才是上游真实的计数口径（限速跟着账号走）。
function bucketOf(ch, key) {
  const id = String(ch.baseURL || "") + "\u0000" + keyFp(key);
  let b = keyWindow.get(id);
  if (!b) { b = { at: [], cool: 0 }; keyWindow.set(id, b); }
  return b;
}

/** 这把钥匙现在还有余量吗（并顺手清掉过期的计数 / 过期的冷却） */
export function keyHasRoom(ch, key, rpm = upRpmOf(ch), now = Date.now()) {
  if (!(rpm > 0)) return true;
  const b = bucketOf(ch, key);
  if (b.cool > now) return false;
  b.at = b.at.filter((t) => now - t < KEY_WINDOW_MS);
  return b.at.length < rpm;
}

/** 记一次"用掉了这把钥匙的一个名额"（**在发请求之前**记，见下一段注释） */
export function takeKeySlot(ch, key, now = Date.now()) {
  const b = bucketOf(ch, key);
  b.at.push(now);
}

/**
 * 上游回了 429：这把钥匙进入冷却。
 * 冷却时长优先用上游给的 `Retry-After`，没有就按"一个窗口"算（60s，实测 Agnes 约 1 分钟恢复）。
 * ⚠️ 冷却**按钥匙**记，不按通道：另一个账号的钥匙不该被连坐。
 */
export function coolKey(ch, key, ms = KEY_WINDOW_MS, retryAfterSec) {
  const b = bucketOf(ch, key);
  const sec = Number(retryAfterSec);
  const dur = sec > 0 ? sec * 1000 : ms;
  b.cool = Math.max(b.cool, Date.now() + dur);
  return dur;
}

/** 还要等多久才有名额（毫秒）；有容量返回 0。给"整池都满了"那句人话用 */
export function waitMsForKey(ch, key, rpm = upRpmOf(ch), now = Date.now()) {
  if (!(rpm > 0)) return 0;
  const b = bucketOf(ch, key);
  if (b.cool > now) return b.cool - now;
  const live = b.at.filter((t) => now - t < KEY_WINDOW_MS);
  if (live.length < rpm) return 0;
  return Math.max(0, live[0] + KEY_WINDOW_MS - now);
}

/** 这条通道最近一次"算过"的最短等待（整条池子都满了时，用它告诉学生等几秒） */
export function waitMsForChannel(ch, root, env = process.env, now = Date.now()) {
  const rpm = upRpmOf(ch);
  if (!(rpm > 0)) return 0;
  const keys = keysOf(root, ch, env);
  if (!keys.length) return 0;
  return Math.min(...keys.map((k) => waitMsForKey(ch, k, rpm, now)));
}

/** 测试/排障用：清掉所有计数 */
export function resetKeyWindows() { keyWindow.clear(); }

// ── 「你选的那家现在不能用」的待确认状态（2026-10-25 他定的"问过才换"）──────────
/**
 * 为什么要它：以前学生选了 Agnes，Agnes 满了就**自动换到魔搭**，答完才在下面写一行
 * "已自动改用…"。他不接受这个：那是**替他做了决定**。现在改成 —— 你选了谁就等谁，
 * 等不到就停下来问"要不要换"，学生点了才换。
 *
 * 这个 Map 就是那份"正在等学生点头"的状态，工作台每 8 秒拉 `/api/pool/free` 时读它，
 * 顶部那条就从"上一轮由谁回答"变成"Agnes 满了：[改用 ModelScope] [继续等]"。
 * 只在内存里且请求结束就删 —— 它描述的是"此刻有一个请求挂着"，不是持久设置。
 */
const pendingConsent = new Map();   // user → { chosen, chosenLabel, offer: [id], why, at, until }
export function pendingOf(user) { return pendingConsent.get(user) ?? null; }
/** 学生选了具体某家、而它不可用时，最多挂多久等他点头（默认 60 秒，可用环境变量调） */
const WAIT_CONSENT_MS = Math.max(0, Number(process.env.PLATFORM_POOL_WAIT_SEC ?? 60)) * 1000;

/**
 * 这次可用的通道（有钥匙 + 没被显式关掉 + 这个账号能用）。
 * `user` 不传 = 只列**不限人**的通道：带 `allowUsers` 的（实验通道）默认不出现 ——
 * 宁可少列，也别出现"谁都能看见、只是调不动"这种半截状态（2026-11-01 加 gpt-luna 时定）。
 */
export function liveChannels(pool, root, env = process.env, user = null) {
  // 钥匙可能是**一组**（同一家的多把，轮流用）—— keysOf 兼容老写法（单个字符串）
  return pool.channels.filter((c) => c.enabled !== false && c.model && keysOf(root, c, env).length > 0 &&
    (!c.allowUsers || (user && c.allowUsers.includes(user))));
}

/**
 * ── 学生自己选「免费模式用哪一家」（2026-10-23 加，**2026-11-01 停用**）──────────
 *
 * ⚠️ 停用原因：他改主意了 ——「日常开发只提供免费组，内部转发逻辑我们自己做，不让学生选了」。
 *    现在 handleChat 里 `chosen` 恒为 null，下面这些函数/状态只保留给旧数据与排障，
 *    **不再影响路由**。下次清理时整段删（连同 /api/pool/free 的旧客户端兼容）。
 *
 * 原来的设计原话：「免费模式我觉得应该要学生自己选免费模型，然后失败时有提醒降级」。
 *
 * 为什么是**按账号存**、而不是让 dsh 的模型下拉多几项：
 *   · dsh 的下拉是"选模型"，选了就一直用它；而这里要的是"优先用它，坏了自动换下一家" ——
 *     这是**路由偏好**，不是模型身份。挂在下拉里会出现"界面写着 Agnes、其实魔搭答的"。
 *   · 所以选择存在平台这一侧（`data/platform/pool-pref.json`），dsh 那边仍然只有
 *     「免费模式 / 稳定模式 / 深度思考」三项，一个字不动。
 *   · 存成"账号 → 通道 id"，每次请求现读（和钥匙文件一样，改完不用重启、不用重开工作台）。
 *
 * 语义（写死的，别放宽）：
 *   · 只影响**免费路线**（pool / auto / pool-free）；稳定路线一个字不受影响；
 *   · 选中的那家**排到链头**，仍然会换下一家（不像 ch:<id> 点名那样不换家）；
 *   · 换家了要在响应里说清楚（x-pool-degraded），否则学生以为自己一直在用 Agnes。
 *   · 值只接受"当前活着的免费通道 id"或 "auto"（空字符串 = auto），由 app.mjs 校验后写入。
 */
const prefCache = new Map();   // root → { mtimeMs, map }
const prefFile = (root) => path.join(root, "data", "platform", "pool-pref.json");

/** 这个账号选了哪条免费通道；没选/文件不在 → ""（= 自动） */
export function freePreferenceOf(root, user) {
  const f = prefFile(root);
  let st;
  try { st = fs.statSync(f); } catch { return ""; }
  let c = prefCache.get(f);
  if (!c || c.mtimeMs !== st.mtimeMs) {
    let map = {};
    try { map = JSON.parse(fs.readFileSync(f, "utf8")) || {}; } catch { map = {}; }
    c = { mtimeMs: st.mtimeMs, map };
    prefCache.set(f, c);
  }
  const v = c.map[user];
  return typeof v === "string" ? v : "";
}

/** 写偏好（空 = 恢复自动）。原子写，别让并发请求读到半个文件。 */
export function setFreePreference(root, user, id) {
  const f = prefFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let map = {};
  try { map = JSON.parse(fs.readFileSync(f, "utf8")) || {}; } catch { /* 坏文件就当空的 */ }
  if (!id) delete map[user]; else map[user] = String(id);
  const tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
  prefCache.delete(f);
  return id ? String(id) : "";
}

/**
 * 「上一轮实际由谁回答」——给工作台那条降级提示用（2026-10-23 加）。
 *
 * ⚠️ 只在内存里（重启清零）：它服务的是"刚发生的事"，不是账。真正的账在 data/usage/。
 * ⚠️ 只记**通道名与状态**，不记任何消息内容（和台账同一个隐私口径）。
 */
const lastAnswers = new Map();   // user → { at, asked, channel, channelLabel, chosen, chosenLabel, degraded, ... }
export function lastAnswerOf(user) {
  return lastAnswers.get(user) ?? null;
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
  // ── 通道方言：只对显式声明了的通道生效（2026-11-01 加，gpt-luna 第一个用）──────
  // ⚠️ 位置必须在 thinkingOff 之后：那一段会 `delete out.reasoning_effort`，
  //   放在前面会被它删掉，然后带工具的请求被上游 400。
  //
  // ① maxTokensField：OpenAI 新一代只认 `max_completion_tokens`，发 `max_tokens` → 400。
  //    上面"夹上限"那段先按旧名写回 max_tokens，这里再改一次名 —— 顺序不能反。
  if (ch.maxTokensField === "max_completion_tokens" && out.max_tokens != null) {
    out.max_completion_tokens = out.max_tokens;
    delete out.max_tokens;
  }
  // ② toolsNeedReasoningNone：带 function tools 时必须 `reasoning_effort:"none"`，
  //    否则 400「Function tools with reasoning_effort are not supported ... use /v1/responses」。
  //    只在**真的带了 tools** 时才加：不带工具的普通对话加上去会平白变蠢。
  if (ch.toolsNeedReasoningNone === true && Array.isArray(out.tools) && out.tools.length > 0) {
    out.reasoning_effort = "none";
  }
  // ③ stripParams：这条上游**不接受的参数**，直接从请求里删掉（2026-11-01 加）。
  //    gpt-6-luna 就是：`temperature: 0` 被拒（"Unsupported value: 'temperature' does not support 0
  //    with this model"）。删掉比改成 1 稳：某些模型只接受默认值，我不去猜它接受多少。
  //    删哪些由通道自己声明 —— 这是"上游脾气"，不该写死在通用逻辑里。
  for (const k of ch.stripParams ?? []) delete out[k];
  return { thinkingOff, body: out, thinkingSource };
}

/**
 * 通道自带的额外请求头（2026-11-01 加）。
 * 为什么值是**环境变量名**而不是值本身：这类头是门禁凭据，写进 pool 文件就会被
 * `git diff` / 日志 / 排查时贴出来。只允许从环境变量取，缺了就干脆不发（上游会回 403，能看见）。
 */
export function channelHeaders(ch, env = process.env) {
  const out = {};
  for (const [name, envName] of Object.entries(ch?.extraHeadersEnv || {})) {
    const v = env[envName];
    if (v) out[name] = v;
  }
  return out;
}

// CommandCode 的会话边界必须由客户端显式提供。缺失时每次请求生成新 ID：
// 这样旧客户端至少不再 400，也绝不会把两个未知会话错误合并；连续上下文由新版适配器的 sessionId 保证。
function commandCodeSessionId(req) {
  const incoming = String(req.headers["commandcode-session-id"] ?? "").trim();
  if (/^[\x20-\x7e]{1,256}$/.test(incoming)) return incoming;
  return randomUUID();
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
 *   而**声明是路线级的、通道是路线里的成员** —— `pool`（免费模式）里有多条通道，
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
        // 只有真花了钱（cost > 0）才占额度。免费池、API 池的通道 cost 都是 0 ——
        // 用 cost 判断而不是 kind，是因为 2026-11-01 起免费通道分了 free / api 两档。
        if (!(r.cost > 0)) continue;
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
 *
 * ⚠️ 2026-10-23 加 `allowPlatform`：长期 API 钥匙默认**只能记自己**，
 *    只有管理员在管理页给它开了"平台账"（见 api-keys.mjs / app.mjs 的 /api/keys/billto），
 *    才允许它要求平台买单。工作台钥匙（platform.token）保持老行为 ——
 *    平台自己的 askPlatformAi 还在用它给广场作品付账。
 *    为什么必须在**这里**挡：请求头是客户端说了算的；学生拿自己的 pk_ 钥匙加
 *    `X-Pool-Bill-To: platform` 就能让平台买单、还绕过自己每天的额度 ——
 *    这种越权要在校验凭据的那一层挡，不是在"被约束"的那一层。
 *
 * @param {string} caller  钥匙对应的账号（服务端解析出来的，不信客户端）
 * @param {string|undefined} want  客户端传来的 X-Pool-Bill-To（可能没有、可能是伪造的）
 * @param {{allowPlatform?:boolean}} [opts] 这把钥匙有没有"平台买单"的授权（默认 true = 老行为）
 * @returns {{user:string, ignored:string|null}}  ignored = 被拒的目标（要记日志）
 */
export function resolveBillTo(caller, want, { allowPlatform = true } = {}) {
  const w = String(want ?? "").trim();
  if (!w || w === "self") return { user: caller, ignored: null };          // 老行为：记自己
  if (w === "platform") {
    if (allowPlatform) return { user: PLATFORM_LEDGER_USER, ignored: null };  // 平台买单
    return { user: caller, ignored: "platform（这把钥匙没有平台账权限）" };
  }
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
 * ── 请求前缀指纹（2026-10-25，排查"付费通道偶发整段不命中"）──────────────
 *
 * 为什么单开这一段：线上出现同模型、同通道、间隔 2–4 秒、消息数正常递增，
 * 命中却从 ~10 万掉到 4–6k（只剩系统提示那一截）。网关**从不改 messages / tools**，
 * 所以只能是"客户端这次发来的前缀本身和上次不一样"。光看 hit/miss 分不出是哪一段变了，
 * 分别对 system / 第一条非 system 消息 / tools 做哈希，下一次再出现就能一眼指认。
 *
 * ⚠️ 只存哈希和长度，**绝不存消息内容**（和 cacheHintOf 同一个隐私口径）。
 * ⚠️ 哈希按原样（含顺序）算：tools 顺序变了也是变 —— 上游缓存就是这么认前缀的。
 */
const sha16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/**
 * 每个工具各自的指纹 `名字:哈希8位:字符数`，逗号分隔。
 *
 * 为什么光有 toolsHash 不够（2026-10-25 线上实据）：
 *   01:12:50 那次 tools 字符数只从 33,579 变成 33,580（**多一个字符**）、个数仍是 35 ——
 *   哈希变了、整段缓存作废（hit 4,480 / miss 18,684），可台账只知道"变了"，不知道**是哪个工具**。
 *   这里把每个工具单独算一份，变化时把差异写进台账，下次就能直接点名。
 *
 * ⚠️ 仍然只存**名字、哈希、长度**，不存描述正文（和整段指纹同一个隐私口径）。
 * ⚠️ 工具名都是标识符、不含逗号；长度取最后一个冒号后那段，所以名字里就算有冒号也不会错位。
 */
function toolSigOf(tools) {
  if (!Array.isArray(tools)) return "";
  return tools.map((t, i) => {
    const name = String(t?.name ?? t?.function?.name ?? ("#" + i));
    const text = JSON.stringify(t);
    return name + ":" + sha16(text).slice(0, 8) + ":" + text.length;
  }).join(",");
}

/** 把 `名字:哈希:长度` 拆回 Map */
function parseToolSig(sig) {
  const map = new Map();
  for (const entry of String(sig || "").split(",").filter(Boolean)) {
    const p2 = entry.lastIndexOf(":");
    const p1 = entry.lastIndexOf(":", p2 - 1);
    if (p1 < 0 || p2 < 0) continue;
    map.set(entry.slice(0, p1), { hash: entry.slice(p1 + 1, p2), len: Number(entry.slice(p2 + 1)) || 0 });
  }
  return map;
}

/** 两份 toolsSig 的差异 → 人话（只含名字与字符数，如 "bash 3290→3291(+1字符)、read 新增"） */
export function diffToolSig(before, after) {
  const a = parseToolSig(before), b = parseToolSig(after);
  const parts = [];
  for (const [name, v] of b) {
    const old = a.get(name);
    if (!old) parts.push(name + " 新增");
    else if (old.hash !== v.hash) {
      const d = v.len - old.len;
      parts.push(name + " " + old.len + "→" + v.len + "(" + (d >= 0 ? "+" : "") + d + "字符)");
    }
  }
  for (const name of a.keys()) if (!b.has(name)) parts.push(name + " 移除");
  return parts.join("、");
}

/**
 * @returns {{sysHash, sysChars, headHash, headChars, toolsHash, toolsCount, toolsChars}}
 *   `toolsSig` 是**不可枚举**属性：代码里拿得到（用来算差异），但不会被 spread / JSON.stringify
 *   写进台账 —— 35 个工具的签名每条请求都存太占地方，只在真的变了的那一行才写。
 */
export function requestFingerprint(body) {
  const ms = Array.isArray(body?.messages) ? body.messages : [];
  const sys = ms.filter((m) => m?.role === "system");
  const head = ms.find((m) => m?.role !== "system") ?? null;
  const sysText = JSON.stringify(sys);
  const headText = JSON.stringify(head);
  const toolsText = JSON.stringify(body?.tools ?? null);
  const fp = {
    sysHash: sha16(sysText), sysChars: sysText.length,
    headHash: sha16(headText), headChars: headText.length,
    toolsHash: sha16(toolsText), toolsChars: toolsText.length,
    toolsCount: Array.isArray(body?.tools) ? body.tools.length : null,
  };
  Object.defineProperty(fp, "toolsSig", { value: toolSigOf(body?.tools), enumerable: false });
  return fp;
}

const lastPrefix = new Map();   // user → fingerprint
/**
 * 这次和上一条比，前缀的哪一段变了。
 *
 * tools 变了的时候，额外带上 `toolsDiff`（是哪个工具变的、字符数怎么变）。
 * 只在变的那一行写：平时每条请求都塞 35 个工具的签名太占台账。
 *
 * @returns {{sysChanged:boolean|null, toolsChanged:boolean|null, headChanged:boolean|null,
 *            prevToolsCount:number|null, toolsDiff?:string, toolsSig?:string, toolsSigPrev?:string}}
 */
function fingerprintChangedOf(user, fp) {
  const prev = lastPrefix.get(user);
  lastPrefix.set(user, fp);
  if (!prev) return { sysChanged: null, toolsChanged: null, headChanged: null, prevToolsCount: null };
  const toolsChanged = prev.toolsHash !== fp.toolsHash;
  const delta = {
    sysChanged: prev.sysHash !== fp.sysHash,
    toolsChanged,
    headChanged: prev.headHash !== fp.headHash,
    prevToolsCount: prev.toolsCount ?? null,
  };
  if (toolsChanged) {
    delta.toolsDiff = diffToolSig(prev.toolsSig, fp.toolsSig);
    delta.toolsSig = fp.toolsSig;
    delta.toolsSigPrev = prev.toolsSig;
  }
  return delta;
}

/* ────────────────────────────────────────────────────────────────────────
 * 搜索 / 抓取：透传 DeepSeek 的 Search / Fetch API（2026-10-17）
 *
 * 为什么要有：dsh 自带的搜索 provider（deepseek-official）每搜一次都要发一次**完整的辅助模型
 * 请求**（实测 6.5s、输入 8.4k + 输出 1.1k token，折合约 1.3~2.5 分/次），而且它的 provider 读
 * `DEEPSEEK_API_KEY` —— 学生实例的白名单里**没有**这把钥匙（平台自己的 key，不能下发）。
 * 专用 API 一次 HTTP（0.5~0.9s），按次计费 5 元/1000 次，检索源和前者是同一种引擎。
 *
 * 这一层只做四件事：认人（复用网关 auth）、限次、透传、记账。
 * ⚠️ 记账**写主台账**（`<日期>.jsonl`），不写单独文件：额度是按主台账里的 cost 算的，
 *    搜索花的钱必须进同一张账，否则"每天 1000 万 token 额度"管不到它。
 *    但**不计入 token 额度**：额度口径是 token（他 2026-10-02 定的），搜索没有 token 可算；
 *    次数用每日闸兜住（`PLATFORM_SEARCH_PER_DAY`）。
 * ──────────────────────────────────────────────────────────────────────── */
const SEARCH_PER_DAY = Number(process.env.PLATFORM_SEARCH_PER_DAY ?? 120);
const FETCH_PER_DAY = Number(process.env.PLATFORM_FETCH_PER_DAY ?? 60);
// DeepSeek 官方价：5 元 / 1000 次成功请求（2026-10-17 定价页）。换算成美元口径与价格表一致。
const CREDIT_RMB = Number(process.env.PLATFORM_CREDIT_RMB ?? 7.1);
const WEB_CALL_RMB = 5 / 1000;
export const WEB_CALL_COST = Number((WEB_CALL_RMB / CREDIT_RMB).toFixed(7));   // 约 0.000704 $
// ⚠️ 2026-11-01 00:00（北京时间）起计费；之前 DSH / Claude Code / Codex 里的服务端搜索免收检索费。
//    所以我们这边**先按 0 记**，到 11-01 那天把这行改成 `true` 再发一版即可（不用改账单结构）。
const WEB_BILLING_START = new Date(process.env.PLATFORM_WEB_BILLING_START ?? "2026-10-31T16:00:00Z");
// 收费日按**加载那一刻的环境变量**定死（和 RATE_PER_MIN 同一个形状），不每次读 process.env ——
// 这样单测里改环境变量不会影响已经在跑的进程，也免得"运行中改环境"给人错觉。
export const webBillable = (now = Date.now()) => now >= WEB_BILLING_START.getTime();
export const webBillingStart = () => WEB_BILLING_START.getTime();

const WEB_KIND = { "web-search": "搜索", "web-fetch": "抓取" };

function ledgerFile(root, user, day) {
  return path.join(root, "data", "usage", user, day + ".jsonl");
}

/** 今天已经**成功的**搜索/抓取次数（官方口径：失败、无结果、超时不计费，我们也不数）*/
export function webCallsToday(root, user, kind, now = Date.now()) {
  const f = ledgerFile(root, user, new Date(now).toISOString().slice(0, 10));
  let text;
  try { text = fs.readFileSync(f, "utf8"); } catch { return 0; }
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r.kind === kind && r.status === 200) n++;
    } catch { /* 坏行跳过 */ }
  }
  return n;
}

async function handleWebTool(req, res, { root, user, pathname, log }) {
  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "application/json" }).end('{"error":"只支持 POST"}');
    return;
  }
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 1024 * 1024) { res.writeHead(413).end('{"error":"太大"}'); return; } }
  const isSearch = pathname.endsWith("/search");
  const kind = isSearch ? "web-search" : "web-fetch";
  const cap = isSearch ? SEARCH_PER_DAY : FETCH_PER_DAY;
  const used = webCallsToday(root, user, kind);
  if (cap > 0 && used >= cap) {
    log("[web] " + user + " " + kind + " 今日 " + used + "/" + cap + " → 429");
    res.writeHead(429, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({
        error: "今天的" + WEB_KIND[kind] + "次数用完了（每人每天 " + cap + " 次）。这是按次计费的功能，" +
          "防止程序循环把平台余额烧光；明天 0 点恢复。",
        kind, used, cap,
      }));
    return;
  }
  // ⚠️ JSON 解析**放在次数闸之后**（2026-10-17 自检踩到）：先解析的话，走到这里还没过闸，
  //    一个连发死循环会**先在本地把每次请求都解析一遍**，而次数闸本来就不该让它到那一步。
  //    顺序：上限 → 格式（只在会打上游的那几条上校验）→ 钥匙 → 透传。
  let body = null;
  try { body = JSON.parse(raw || "{}"); } catch {
    res.writeHead(400, { "content-type": "application/json" }).end('{"error":"请求体不是 JSON"}');
    return;
  }
  if (isSearch && (typeof body.query !== "string" || !body.query.trim())) {
    res.writeHead(400, { "content-type": "application/json" }).end('{"error":"query 不能为空"}');
    return;
  }
  if (!isSearch && (typeof body.url !== "string" || !/^https?:\/\//i.test(body.url))) {
    res.writeHead(400, { "content-type": "application/json" }).end('{"error":"url 必须是 http(s)"}');
    return;
  }

  // 用哪把钥匙：池子里那条 DeepSeek 付费通道的（和对话同一个来源，没钥匙就直说）
  // ⚠️ 必须是**加载后的**池子（`loadPool`）：`DEFAULT_POOL` 是代码里的底稿，池子配置文件里换了
  //   `apiKeyEnv` / `keyId` 时它以配置文件为准 —— 2026-10-17 自检踩过：只认底稿，一把就找不到。
  const ch = loadPool(root).channels.find((c) => c.id === "deepseek");
  const key = ch && keyOf(root, ch);
  if (!key) {
    res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
      .end('{"error":"平台还没配 DeepSeek 钥匙（DEEPSEEK_API_KEY），搜索暂时不可用"}');
    return;
  }

  const t0 = Date.now();
  let upstream, txt;
  try {
    upstream = await fetch("https://api.deepseek.com" + pathname, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    txt = await upstream.text();
  } catch (e) {
    const ms = Date.now() - t0;
    appendLedger(root, user, { at: Date.now(), user, kind, status: 0, ms, channel: kind, error: String(e?.message ?? e) });
    log("[web] " + user + " " + kind + " 上游失败 " + ms + "ms: " + String(e?.message ?? e));
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "搜索服务这会儿连不上，稍后再试（平台侧已记录）：" + String(e?.message ?? e) }));
    return;
  }

  const ms = Date.now() - t0;
  const billed = upstream.status === 200 && webBillable();     // 只有成功 + 已到收费日 才记钱
  const cost = billed ? WEB_CALL_COST : 0;
  appendLedger(root, user, {
    at: Date.now(), user, kind, status: upstream.status, ms, channel: "deepseek-" + (isSearch ? "search" : "fetch"),
    hit: 0, miss: 0, out: 0,                          // 搜索不消耗模型 token（额度按 token 算，这里恒为 0）
    cost, points: billed ? Number((WEB_CALL_COST / 0.15).toFixed(4)) : 0,   // 口径同 pointsOf：美元 ÷ 未命中单价 × 1e6
    webCall: { kind, counted: upstream.status === 200, billed },
  });
  log("[web] " + user + " " + kind + " " + upstream.status + " " + ms + "ms " + txt.length + "B" +
    (billed ? " 计费 $" + cost : "（未到计费日）"));
  res.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
  }).end(txt);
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
// Reuse only the credential for the same fixed upstream URL. Honor any existing account restriction.
export function existingOrbitUpstream(root, { id, base }, env, pool = loadPool(root)) {
  const ref = id === "goat" ? "commandcode" : id;
  const ch = pool.channels.find((c) => c.id === ref && c.baseURL?.replace(/\/+$/, "") === base);
  const key = ch && keyOf(root, ch, env);
  return key ? { key, users: ch.allowUsers, headers: channelHeaders(ch, env) } : undefined;
}

export function startLlmGateway({ root, port = Number(process.env.PLATFORM_LLM_PORT ?? 9002), host = "127.0.0.1", auth, log = console.log, orbitOptions }) {
  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    // ── CORS：让沙箱页面（origin 是 null）能直接调 /v1（2026-11-07 加）──
    // 学生作品的预览和广场都在 sandbox="allow-scripts" 的 iframe 里，**origin 是 null**。
    // 不带头的话浏览器连预检都过不去（OPTIONS 会落到下面的 auth 上直接 401），
    // 页面看到的就是"问AI 没反应 / 网络错误" —— 和"函数没实现"长得一模一样，很难查。
    // 放行的只是"带钥匙的请求"：钥匙本来就是平台注入进页面的，CORS 不多泄露什么；
    // 刻意**不设 allow-credentials**：这些请求靠 Authorization，不靠 cookie。
    res.setHeader("access-control-allow-origin", req.headers.origin || "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type, x-pool-bill-to, commandcode-session-id");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-max-age", "600");
    res.setHeader("vary", "origin");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    // auth 可以返回字符串（老写法：平台钥匙 = 工作台）或 {user, via, billTo}（2026-10-23 加的长期 API 钥匙）
    let ident = null;
    try { ident = auth ? auth(req) : null; } catch { ident = null; }
    const info = typeof ident === "string" ? { user: ident, via: "instance" } : ident;
    if (!info || !info.user) { res.writeHead(401, { "content-type": "application/json" }).end('{"error":"未登录"}'); return; }
    let user = String(info.user);

    const url = new URL(req.url, "http://x");
    const pool = loadPool(root);
    const orbitUpstream = orbitOptions?.upstream ?? ((c, env) => existingOrbitUpstream(root, c, env, pool));
    const caller = user;                                  // 钥匙对应的账号（真实身份，不可伪造）
    const accessUser = caller;                            // 模型授权只看调用者，不随 billTo 变化
    let effectivePolicy;
    try { effectivePolicy = policyFor(root, accessUser); }
    catch (e) {
      log("[account-policy] 策略配置无效，拒绝请求：" + String(e.message ?? e));
      res.writeHead(503, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: String(e.message ?? e) }));
      return;
    }

    // 降级、换通道和图片候选也只能使用同一组已授权通道。
    const live = liveChannels(pool, root, process.env, accessUser).filter(c => permits(effectivePolicy, "ch:" + c.id));
    const routeVisible = ([id, kinds]) => permits(effectivePolicy, id) && Array.isArray(kinds) &&
      live.some(c => kinds.includes(c.kind) && (!pool.freeOnlyRoutes?.includes(id) || c.kind === "free"));

    // ── 「这次花谁的额度」（2026-10-04 他要求）──────────────────────────────
    // caller = 钥匙对应的账号（**只信服务端解析出来的这个**）；
    // billTo = 实际记账到谁（可能被显式指定，但**只允许 self / platform**，见 resolveBillTo）。
    // 下面所有"算额度、写台账、限速"的地方一律用 billTo —— 身份仍是 caller，
    // 这样"谁能调"和"花谁的钱"是两件事，分开管。
    const via = info.via === "key" ? "key" : "instance";
    // 长期 API 钥匙只有被管理员开过"平台账"才允许 platform；工作台钥匙保持老行为（见 resolveBillTo 注释）
    const allowPlatform = via === "key" ? info.billTo === "platform" : true;
    const bill = resolveBillTo(caller, req.headers["x-pool-bill-to"], { allowPlatform });
    user = bill.user;                                     // 之后的"算额度/写台账/限速"都用它
    if (bill.ignored) {
      log("[pool] " + caller + " 想把账记到「" + bill.ignored + "」—— 不允许，已记回本人");
    }

    if (url.pathname === "/v1/pool" || url.pathname === "/pool") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({
        // ⚠️ 白名单通道（实验通道）**对名单外的人整条不列**：不然 `ready:false` + `why:"可用"`
        // 会同时出现，看着像"有钥匙却不能用"，白烧一轮排查（2026-11-01 加 gpt-luna 时定）。
         channels: pool.channels.filter((c) => (!c.allowUsers || c.allowUsers.includes(accessUser)) && permits(effectivePolicy, "ch:" + c.id)).map((c) => ({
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
        live: live.map(c => c.id), routes: effectivePolicy ? Object.fromEntries(Object.entries(pool.routes).filter(routeVisible)) : pool.routes, file: pool.file,
        // 点名某条通道时，model 就填 `ch:<这里的 id>`（2026-10-04 加）。
        // 要"就用魔搭试一次"时看这一行；只列**当前真的可用**的那些。
        namedChannels: live.filter((c) => permits(effectivePolicy, "ch:" + c.id)).map((c) => ({ id: c.id, model: "ch:" + c.id, kind: c.kind, label: c.label, channelModel: c.model })),
        // 现在"看得见图"的通道有哪些（学生发图时能不能用，看这一行）
        visionLive: live.filter((c) => c.vision === true && permits(effectivePolicy, "ch:" + c.id)).map((c) => c.id),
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
    // ── GET /v1/models：给学生自己的项目「自选模型」用（2026-11-01 加）──────────
    // 为什么要有：以前只有 /v1/pool 的 namedChannels（排障用的长 JSON），
    //   而学生用的 OpenAI SDK / 模板默认会找 /v1/models。返回 OpenAI 兼容列表，
    //   他们就能在代码/下拉里直接选：api-light（日常问答）、ch:groq、ch:zhipu、
    //   ch:agnes（开发池）、pool-luna（只有白名单账号看得到）。
    // ⚠️ 这里**不改变任何权限**：列出来 ≠ 调得到。allowUsers、额度、看图过滤
    //   仍然在 /v1/chat/completions 那一层把关（见 liveChannels 的 user 参数）。
    if (url.pathname === "/v1/models" || url.pathname === "/models") {
      const data = Object.entries(pool.routes || {}).filter(routeVisible)
        .map(([id]) => ({ id, object: "model", created: 0, owned_by: "platform" }));
      for (const c of live) {
        // luna 用 pool-luna 这个名字列（dsh 里也是它）；再列 ch:gpt-luna 会变成两个名字
        if (c.kind === "luna") continue;
        const id = "ch:" + c.id;
        if (!permits(effectivePolicy, id)) continue;
        data.push({
          id, object: "model", created: 0, owned_by: c.kind,
          name: c.label, context_window: c.model || null,
        });
      }
      try {
        for (const id of orbitVisibleModels(orbitConfig(root), caller, orbitOptions?.env, orbitUpstream))
          if (permits(effectivePolicy, id)) data.push({ id, object: "model", created: 0, owned_by: "orbit" });
      } catch {
        log("[orbit] 模型目录读取失败"); // 不影响旧目录
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ object: "list", data }, null, 2));
      return;
    }
    if (url.pathname === "/healthz") { res.writeHead(200).end("ok"); return; }

    // 搜索 / 抓取（2026-10-17）：学生实例的 dsh 把 baseURL 指到 /v1/tools，走这里透传。
    if (url.pathname === "/v1/tools/search" || url.pathname === "/v1/tools/fetch") {
      await handleWebTool(req, res, { root, user, pathname: url.pathname, log });
      return;
    }

    if (url.pathname !== "/v1/chat/completions" || req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"只有 POST /v1/chat/completions、GET /v1/models、GET /v1/pool、/v1/tools/search、/v1/tools/fetch"}');
      return;
    }

    // ── 读请求体 ──
    let raw = "";
    for await (const c of req) { raw += c; if (raw.length > 32 * 1024 * 1024) { res.writeHead(413).end('{"error":"太大"}'); return; } }
    let body = null;
    try { body = JSON.parse(raw || "{}"); } catch { res.writeHead(400, { "content-type": "application/json" }).end('{"error":"请求体不是 JSON"}'); return; }
    // 请求前缀指纹（只哈希、不存内容）—— 见 requestFingerprint 的注释。
    // 在**解析后立刻**算：之后网关只改 model/thinking/max_tokens，不会动 messages/tools，
    // 所以这里量到的就是客户端真正发来的前缀。
    const fp = requestFingerprint(body);
    const fpDelta = fingerprintChangedOf(user, fp);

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
    if (!permits(effectivePolicy, asked)) {
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 403, ms: Date.now() - t0, error: "account-policy-denied:" + asked });
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "此账号未获授权使用模型「" + asked + "」", model: asked }));
      return;
    }
    // Orbit ID 独占命名空间；拒绝后绝不回落到旧池，也不接受客户端代付来换身份。
    if (asked.startsWith(ORBIT_PREFIX)) {
      const output = body.max_completion_tokens ?? body.max_tokens ?? 1024;
      const input = Math.max(1, Buffer.byteLength(JSON.stringify({ messages: body.messages, tools: body.tools, response_format: body.response_format })) + 64);
      const sendJson = (status, value) => res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
      try {
        const result = await orbitDispatch(root, { user: caller, model: asked, input, output, sessionId: req.headers["commandcode-session-id"] }, body, {
          ...orbitOptions,
          upstream: orbitUpstream,
          onChunk: async (chunk) => {
            if (res.destroyed) throw Error("stream closed");
            if (!res.headersSent) res.writeHead(200, {
              "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no",
            });
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          },
        });
        if (res.destroyed) return;
        if (result.status === 200) {
          if (!body.stream) return sendJson(200, result.result);
          if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          return res.end("data: [DONE]\n\n");
        }
        const errors = { 403: "此账号未获授权", 429: "超过额度或上游限速", 503: "没有已就绪的模型通道" };
        const error = errors[result.status] || "Orbit 上游未成功返回结果";
        if (res.headersSent) return res.end(`data: ${JSON.stringify({ error: { message: error } })}\n\n`);
        return sendJson(result.status, { error: { message: error } });
      } catch (e) {
        if (res.destroyed) return;
        if (res.headersSent) return res.end();
        return sendJson(e.status === 400 ? 400 : 503, { error: { message: e.status === 400 ? e.message : "Orbit 暂不可用" } });
      }
    }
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
    // ── 「点菜」模型（picks，2026-11-07 补上实现）────────────────────────────
    // 配置在 data/platform/llm-pool.json：{ id:"agnes3", channel:"agnes-3", name:"…", users:[…] }
    // 为什么有：池子里同一家有好几把钥匙（agnes/agnes-2/agnes-3），他想让**指定账号**
    //   在工作台下拉里直接看到「1 号 / 2 号 / 3 号」，点名用哪一把。
    // 语义：model 写这个 id → **只走它点的那条通道**；不在 users 里的人 → 403（不悄悄换一条）。
    // ⚠️ 以前这份配置**没有任何代码读它**（只写在池子文件里），所以发版一重写 settings.yaml，
    //   工作台里那几项就消失了，老会话还指着它 → "provider pool has no configured model agnes3"。
    const pick = (Array.isArray(pool.picks) ? pool.picks : []).find((p) => p && p.id === asked) || null;
    if (pick && effectivePolicy && !permits(effectivePolicy, "ch:" + pick.channel)) {
      appendLedger(root, user, { at: Date.now(), user, asked, channel: pick.channel ?? null, status: 403, ms: Date.now() - t0, error: "policy-pick-channel-denied:" + asked });
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: "此账号的模型策略未授权该模型通道" }));
      return;
    }
     if (pick && !(Array.isArray(pick.users) && pick.users.includes(accessUser))) {
      appendLedger(root, user, { at: Date.now(), user, asked, channel: pick.channel ?? null,
        status: 403, ms: Date.now() - t0, error: "pick-not-allowed:" + asked });
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "「" + (pick.name || pick.id) + "」只对指定账号开放" }));
      return;
    }
    if (pick && !live.some((c) => c.id === pick.channel)) {
      res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "「" + (pick.name || pick.id) + "」现在不可用（那条通道没钥匙或被关掉了）" }));
      return;
    }
    const named = /^ch:([A-Za-z0-9_./:-]+)$/.exec(asked);
    let namedChannel = named ? live.find((c) => c.id === named[1]) ?? null : null;
    if (pick) namedChannel = live.find((c) => c.id === pick.channel);
    const kinds = !namedChannel && Object.hasOwn(pool.routes, asked) ? pool.routes[asked] : null;
    let chain = namedChannel
      ? [namedChannel]                                   // 点名：这条通道就是全部候选
      : (kinds
        ? live.filter((c) => kinds.includes(c.kind))
        : live.filter((c) => c.kind === "paid"));        // 不认识的模型名 → 走付费兜底（保持老行为）
    if ((effectivePolicy || pick || (named && pool.channels.some(c => c.catalog && c.id === named[1]))) && !kinds && !namedChannel) {
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 400, ms: Date.now() - t0, error: "unknown-model-policy-managed:" + asked });
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: "模型不可用，不会回落到付费通道", model: asked }));
      return;
    }
    const configuredFreeOnly = pool.freeOnlyRoutes?.includes(asked) === true;
    if (configuredFreeOnly) chain = chain.filter(c => c.kind === "free");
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
    // ── 点名一条有上限的通道、而这次又超了 → **不发，直接让他换**（2026-10-31）────────
    // 为什么单独拦：学生从下拉里点名叫 `ch:cloudflare` 时，是"我就用这家"，但它的
    // maxPromptTokens（8000）意味着这次必然接不住 —— 以前照样发出去，等上游回 400/超时，
    // 或者把当天的 neurons 一次吃光。现在提前说清楚，并把"能扛住的通道"一起给出来。
    // ⚠️ 只拦**点名**：自动路线仍是 2026-10-04 定的"免费通道不按大小剔除"（让它去试，失败换家）。
    if (namedChannel && namedChannel.maxPromptTokens && estPromptTokens > namedChannel.maxPromptTokens) {
      const fits = live
        .filter((c) => !c.maxPromptTokens || estPromptTokens <= c.maxPromptTokens)
        .sort((a, b) => (a.kind === "free" ? 0 : 1) - (b.kind === "free" ? 0 : 1))
        .slice(0, 6);
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 413, ms: Date.now() - t0,
        estPromptTokens, img: wantsImage || null, error: "named-channel-too-big:" + namedChannel.id });
      log("[pool] " + user + " 点名 " + namedChannel.id + "：这次约 " + estPromptTokens + " token，超过它上限 " +
        namedChannel.maxPromptTokens + " → 不发，提示换模型");
      res.writeHead(413, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({
          error: "「" + (namedChannel.label || namedChannel.id) + "」一次最多能读 " +
            namedChannel.maxPromptTokens.toLocaleString("en-US") + " token，这次大约 " +
            estPromptTokens.toLocaleString("en-US") + " token —— 发过去它也接不住。" +
            (fits.length ? "换成这些能扛住的：" + fits.map((c) => (c.label || c.id)).join("、") + "。" : "") +
            "或者开一个新对话（历史清零后多半就够了），也可以把模型改成「免费模式」让它自动挑。",
          tooBig: true, channel: namedChannel.id, limit: namedChannel.maxPromptTokens,
          estimated: estPromptTokens,
          alternatives: fits.map((c) => ({ id: c.id, model: "ch:" + c.id, label: c.label, kind: c.kind,
            maxPromptTokens: c.maxPromptTokens ?? null })),
        }, null, 2));
      return;
    }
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
    // ⚠️ 2026-11-01：只有"这条路线本来会用付费"时才谈额度降级。
    //   API 池（api / api-light）与免费路线（pool-free）**不该被这段借去免费池** ——
    //   否则一个学生付费额度用完之后，他的 api 请求会被甩到 Agnes/魔搭（开发池），
    //   既违背"两边互不兜底"，也让 API 池的限速/统计失真。
    const routeCanUsePaid = chain.some((c) => c.kind === "paid") ||
      (Array.isArray(kinds) && kinds.includes("paid"));
    if (budget.exhausted && routeCanUsePaid) {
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
    //     一次烧掉 218,686 token，而学生选的是「免费模式」、界面上一个字都没提示。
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
    const freeOnly = configuredFreeOnly;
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
      lastAnswers.set(user, {
        at: Date.now(), asked, chosen: null, chosenLabel: null, channel: null, channelLabel: null,
        free: true, degraded: false, fellBackFrom: freeLive.map((c) => c.id), status: 0, ms: Date.now() - t0,
        error: "免费通道现在都不可用",
      });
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
    // ── 学生自己选的免费模型：排到链头（2026-10-23）────────────────────────
    // 位置是刻意的：
    //   ① 在"摘付费"之后 —— 这时链里只剩免费通道，选择才有意义；
    //   ② 在"带图过滤"之前 —— 选的那家看不了图时，照样会被下一步剔掉（不能替他假装看得见）。
    // 只在免费路线上生效：稳定路线是"我就要 DeepSeek"，不该被这个偏好改。
    // ── 学生自选免费模型：**2026-11-01 停用**（他改主意）────────────────────
    // 原话：「日常开发只提供免费组，内部转发逻辑我们自己做，不让学生选了」。
    // 所以这里**不再读** data/platform/pool-pref.json：免费路线永远按 `free` 链自动排队
    // （Agnes 三把钥匙 → 魔搭），没有"选了谁就等谁"的挂起/询问。
    // ⚠️ 下面 `chosen` 相关的代码暂时保留（历史实现），但 chosen 恒为 null、走不到；
    //    等下一次清理再整段删。项目 API 的自选是另一条路：model 写 `ch:<通道id>`，
    //    由 /v1/models 列出（和这里无关）。
    const pref = "";
    const chosen = null;
    // ── 「一组」的概念（2026-11-01 加）────────────────────────────────────────
    // Agnes 的三把钥匙是三条通道（能单独禁用/换掉），但在学生眼里就是**同一个模型**。
    // 所以通道上可以写 `group`：选择器只列一次、选了整组都能用（三把钥匙照常轮换），
    // 不会出现"选了 Agnes 却只锁死其中一把钥匙"这种把容量砍掉三分之二的事。
    const chosenLive = chosen ? (live.find((c) => c.id === chosen) ?? null) : null;
    const chosenGroup = chosenLive?.group ?? "";
    const inChosenGroup = (c) => Boolean(chosenLive) &&
      (c.id === chosenLive.id || Boolean(chosenGroup) && c.group === chosenGroup);
    const chosenLabel = chosenLive ? (chosenLive.groupLabel || chosenLive.label || chosen) : chosen;
    // 为什么降级的（给提示条说人话用）：unavailable=这条现在没开/没钥匙；vision=它看不了图；failed=它这次挂了
    let degradeWhy = null;
    if (chosen) {
      const at = chain.findIndex(inChosenGroup);
      if (at >= 0) {
        const members = chain.filter(inChosenGroup);
        const rest = chain.filter((c) => !inChosenGroup(c));
        chain = [...members, ...rest];
        if (at > 0) log("[pool] " + user + " " + asked + "：把学生选的 " +
          (chosenGroup || chosen) + " 排到链头（原来第 " + (at + 1) + "）");
      } else {
        // 选的那家现在不可用（没钥匙/被关掉/改过 id）：不报错，照常走别的免费通道，
        // 但要让提示条能说清"你选的 X 不可用"，而不是默默换掉。
        degradeWhy = "unavailable";
        log("[pool] " + user + " " + asked + "：学生选的 " + chosen + " 现在不可用 → 仍走其它免费通道");
      }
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
      // 学生选的那家因为"看不了图"被剔掉 —— 降级原因要写对（别让他以为那家挂了）
      // 2026-11-01：按"整组"判断 —— Agnes 三把钥匙都能看图，剔掉其中一把不算降级。
      if (chosen && !picked.chain.some(inChosenGroup)) degradeWhy = "vision";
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
    // ── 学生选了具体某家：**只等你选的这家；要换先问**（2026-10-25 他定的）──────────
    // 语义变了，改之前先读：
    //   以前 = "把你选的排到链头，它不行就自动换下一家，答完提一句"。
    //   现在 = 你选了 Agnes，就只走 Agnes；它这一分钟满了/看不了图/没钥匙 → **先不发请求**，
    //          把选择权交回给学生（顶部那条变成"要不要换"），点了才换。
    //   "自动（推荐）"没有这个待遇 —— 选了自动就等于授权自动换，那条路一个字不变。
    // 为什么用"挂着等"而不是"直接报错"：报错会让 dsh 这一轮直接失败，学生得重发消息；
    //   而挂着他点一下按钮就接着答，不用重发（见下面每 250ms 重读一次偏好）。
    if (chosen && WAIT_CONSENT_MS > 0) {
      // 只留"你选的那一组"：Agnes 三把钥匙是一组，学生选 Agnes 时三把都该能用（轮换），
      // 而不是锁死他先点到的那一把（那会把可用容量砍到 1/3）。2026-11-01 加。
      chain = chain.filter(inChosenGroup);
      // 选的那家**整个没了**（被撤掉/改过 id/没钥匙）→ 立刻问，别挂 60 秒干等：
      // 等一个不存在的通道永远不会好，只会让学生对着转圈发呆。
      const gone = !chosenLive;
      // "看不了图"不是"暂时不可用"：等它一辈子也不会变会看图，别挂起（2026-10-25 抓到的自己的 bug ——
      //   第一版让它在循环里被误判成"已恢复"，然后又被视觉过滤清空，最后回了一句"池子里没有可用通道"）。
      // 2026-11-01：按整组判断 —— 组里只要有一条能看图，就不算"看不了图"。
      const groupVision = chosenLive ? live.some((c) => inChosenGroup(c) && c.vision === true) : false;
      const visionBlocked = wantsImage && chosenLive && !groupVision;
      // 组里任何一条还有余量就不用等（三把 Agnes 钥匙是分开限速的）
      const waitMs = () => (chain.length ? Math.min(...chain.map((c) => waitMsForChannel(c, root))) : 0);
      const needWait = !chain.length || waitMs() > 0;
      if (gone || visionBlocked) {
        const offer = live.filter((c) => c.kind === "free" && !inChosenGroup(c) && (!wantsImage || c.vision === true));
        const why = gone ? "gone" : "vision";
        const tip = gone
          ? "现在已经不存在了（可能被撤掉或改了名字）"
          : "看不了图片（带图的请求它答不了）";
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 429, ms: Date.now() - t0,
          estPromptTokens, img: wantsImage || null, error: "chosen-" + why + ":" + chosen });
        lastAnswers.set(user, {
          at: Date.now(), asked, chosen, chosenLabel: chosenLabel || chosen, channel: null, channelLabel: null, free: true,
          degraded: false, fellBackFrom: [], status: 429, ms: Date.now() - t0,
          needConsent: { chosen, chosenLabel: chosenLabel || chosen, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })), why },
        });
        res.writeHead(429, { "content-type": "application/json; charset=utf-8", "retry-after": "1" })
          .end(JSON.stringify({
            error: "你选的「" + (chosenLabel || chosen) + "」" + tip + "。换成哪一家？" +
              (offer.length ? "在上方那条里点一下，或者" : "") + "把「免费模式用」改成「自动（推荐）」。",
            needConsent: true, chosen, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })), why, asked,
          }, null, 2));
        return;
      }
      if (needWait) {
        const why = chain.length ? "rpm" : (degradeWhy || "unavailable");
        const offer = live.filter((c) => c.kind === "free" && !inChosenGroup(c) && (!wantsImage || c.vision === true));
        const until = Date.now() + WAIT_CONSENT_MS;
        pendingConsent.set(user, { chosen, chosenLabel, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })),
          why, at: Date.now(), until });
        log("[pool] " + user + " " + asked + "：选了 " + chosen + " 但它" +
          (why === "rpm" ? "这一分钟已满" : "现在不可用") + " → 挂着等学生点头（最多 " + Math.round(WAIT_CONSENT_MS / 1000) + "s）");
        let picked = null;
        while (Date.now() < until) {
          const now = freePreferenceOf(root, user);
          if (now !== chosen) { picked = now || "auto"; break; }            // 学生点了"改用 X"或改回自动
          if (chain.length && waitMs() === 0) { picked = chosen; break; }   // 自己缓过来了
          await new Promise((r) => setTimeout(r, 250));
        }
        pendingConsent.delete(user);
        if (!picked) {
          appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 429, ms: Date.now() - t0,
            estPromptTokens, error: "wait-consent-timeout:" + why });
          res.writeHead(429, { "content-type": "application/json; charset=utf-8", "retry-after": "30" })
            .end(JSON.stringify({
              error: "你选的「" + (chosenLabel || chosen) + "」现在" + (why === "rpm" ? "这一分钟已经用满" : "不可用") +
                "，我等了 " + Math.round(WAIT_CONSENT_MS / 1000) + " 秒也没等到。要不要换成别家？" +
                "在上方那条里点一下「改用」，或者把「免费模式用」改成「自动（推荐）」。",
              needConsent: true, chosen, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })), why, asked,
            }, null, 2));
          return;
        }
        const nextPick = live.find((c) => c.id === picked) ?? null;
        chain = picked === "auto"
          ? live.filter((c) => c.kind === "free")
          : (nextPick ? live.filter((c) => c.kind === "free" &&
              (c.id === nextPick.id || (nextPick.group && c.group === nextPick.group))) : []);
        if (wantsImage) chain = chain.filter((c) => c.vision === true);
        log("[pool] " + user + " " + asked + "：学生选了 " + picked + " → 用它接着发");
      } else {
        // 正常情况：只留他选的那一组（Agnes 三把钥匙 = 一组）
        chain = chain.filter(inChosenGroup);
      }
    }
    if (!chain.length) {
      // 整条链为空时有两种，话说得不一样（2026-10-18 加）：
      //   · 「测试路」在 2026-10-18 之后**本来就没有通道**（space-bunny 被 OpenRouter 下架、他让全撤）——
      //     这时候回「检查钥匙/配置」是错的方向：钥匙没坏，是这条路暂时没人。
      //     而且 dsh 那边下拉框还留着这一项，学生点了必须看到人话，不能看到一句管理员提示。
      //   · 其余情况才是真有问题（钥匙/配置），保持原话术。
      const askedKinds = Array.isArray(pool.routes?.[asked]) ? pool.routes[asked] : [];
      if (askedKinds.length && askedKinds.every((k) => k === "test") && !live.some((c) => c.kind === "test")) {
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
          estPromptTokens, error: "test-route-has-no-channel" });
        res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({
            error: "「" + asked + "」这条测试线路现在**没有挂任何模型**（原来那个测试模型已下架、被撤掉了），" +
              "所以这次发不出去。它不影响别的：把模型切回「免费模式」或「稳定模式」就能继续用。",
            testRouteEmpty: true, asked,
          }, null, 2));
        return;
      }
      // 实验通道（2026-11-01）：链空只可能是两种情况 —— 这个人不在白名单，或那条上游这次没配好。
      // 两种都要说人话，别回「池子里没有可用通道」让人去查钥匙。
      if (askedKinds.length && askedKinds.every((k) => k === "luna")) {
        // 注意这里要查 `pool.channels` 而不是 `live`：`live` 已经按本人过滤过，
        // 对名单外的人来说它**永远**是空的 —— 用它判断会把"没资格"说成"没配好"。
        const open = pool.channels.some((c) => c.kind === "luna" && c.enabled !== false && c.model);
        appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
          estPromptTokens, error: open ? "luna-route-not-for-this-user" : "luna-route-no-channel" });
        res.writeHead(403, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({
            error: open
              ? "这个「GPT-6 Luna」是实验通道，只对指定账号开放，你的账号不在名单里。把模型切回「免费模式」或「稳定模式」就能继续用。"
              : "这个「GPT-6 Luna」实验通道现在不可用（钥匙/配置没配好）。把模型切回「免费模式」或「稳定模式」就能继续用。",
            experimental: true, asked,
          }, null, 2));
        return;
      }
      res.writeHead(503, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "池子里没有可用通道（检查钥匙/配置）", asked, live: live.map((c) => c.id) }, null, 2));
      return;
    }

    // ── 依次尝试 ──
    // 每条通道内部再分两层（2026-10-25 加）：**同一家的钥匙先换完，才换下一家**。
    //   因为 429 是"这把钥匙这一刻的额度用完了"，不是"这家不行了" —— 手上还有另一把钥匙时，
    //   换钥匙能**接着用同一个模型**（学生看到的模型没变），比换家好得多。
    //   只有 429 **且**这家的钥匙都试过了，才真的换下一家（走原来的 failoverStatus 路径）。
    //   别的失败码（超时/500/400…）换钥匙没用，直接换下一家，行为与以前一致。
    let lastErr = "";
    for (let i = 0; i < chain.length; i++) {
      const ch = chain[i];
      const upstream = ch.baseURL.replace(/\/+$/, "") + "/chat/completions";
      const chanKeys = keysOf(root, ch);      // 这家的全部钥匙（>1 把时轮流用，见 nextKeyOf）
      const upRpm = upRpmOf(ch);              // 这家的上游每分钟上限（0 = 没配，不管）
      const triedKeys = new Set();
      let retriedKey = false;                 // 本次已经在"这家"换过一次钥匙了
      let skipChannel = "";                   // 非空 = 这家这一轮先别发，原因（见下面的 key 循环）
      let ac = new AbortController();         // ⚠️ 每次换钥匙重来一遍；变量要留着给下面的 catch 清定时器
      // 超时按**通道**可覆盖（2026-10-05 修的真 bug）：垫底那家原来也用全局 180 秒，
      //   而线上实据是 openrouter 每次卡满 200 秒**然后回 400**（上下文超它上限）——
      //   学生白等 3 分钟，最后还是一场空。排在越后面的通道，越不该给长超时：
      //   轮到它时前面已经失败过一轮，此刻"再等 3 分钟"几乎不可能变好。
      // ── 钥匙循环（2026-10-25）：平时只跑一次；**只有 429 且这家还有别的钥匙**时才跑第二次 ──
      let tKey = 0;
      const maxKeyTries = Math.max(1, chanKeys.length);
      for (; tKey < maxKeyTries; tKey++) {
        ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), Number(ch.timeoutMs) > 0 ? Number(ch.timeoutMs) : pool.timeoutMs);
        try {
          // 「思考」总开关 + model 改写都收在 buildUpstreamBody 里（测试按钮共用同一处，见那边注释）
          // 传 asked（学生选的路线）进去 —— 路线级思考覆盖（如 pool-paid-think）靠它生效
          const { thinkingOff, thinkingSource, body: upstreamBody } = buildUpstreamBody(ch, body, pool, asked);
          // 这次用哪把钥匙：第一次按轮转挑（且**跳过这一分钟已烧满的**）；重试时挑没试过、还有余量的。
          // ⚠️ 判"是不是第一次"必须用 `triedKeys.size`，**不能用 tKey**：轮到的钥匙本来就可能是
          //   下一把，那就会白白跳过一次；反过来也会。试过哪些钥匙才是真凭据。
          const useKey = triedKeys.size === 0
            ? nextKeyOf(root, ch)
            : (chanKeys.find((k) => !triedKeys.has(k) && keyHasRoom(ch, k, upRpm)) ?? "");
          if (!useKey) {
            // 这家这一分钟的额度已经发完了（或一把钥匙都没有）。**不往上打** ——
            // 打了也是 429，还白白占上游一个计数、慢 200~900ms。
            skipChannel = chanKeys.length ? "upstream-rpm-exhausted" : "no-key";
            break;
          }
          triedKeys.add(useKey);
          takeKeySlot(ch, useKey);          // 发之前记账：宁可多算一次，也别把上游惹毛
          const r = await fetch(upstream, {
            method: "POST", signal: ac.signal,
            headers: {
              "content-type": "application/json",
              authorization: "Bearer " + useKey,
              ...channelHeaders(ch),
              ...(ch.id === "commandcode" || ch.id === "goat"
                ? { "CommandCode-Session-Id": commandCodeSessionId(req) }
                : {}),
            },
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
            clearTimeout(timer);
            // 429 = "**这把钥匙**这一分钟的额度用完了"，不是"这家不行了"（2026-10-25）：
            // 这家还有没试过的钥匙 → 换钥匙再试**同一个通道、同一个模型**（学生看到的没变，
            // 所以**不算降级**，不写 degraded 标记）。每家最多换一次，别把两把 429 的时间叠起来。
            // 上游说 429 了：这把钥匙先**冷却**（有 Retry-After 就按它，没有就按一个窗口），
            // 免得接下来几十个请求挨个去撞同一把。冷却只记在这把钥匙上，不连坐另一把。
            if (r.status === 429) {
              const cooled = coolKey(ch, useKey, KEY_WINDOW_MS, r.headers.get("retry-after"));
              log("[pool] " + user + " " + asked + "：" + ch.id + " 这把钥匙冷却 " + Math.round(cooled / 1000) + "s");
            }
            if (r.status === 429 && !retriedKey && chanKeys.some((k) => !triedKeys.has(k) && keyHasRoom(ch, k, upRpm))) {
              retriedKey = true;
              log("[pool] " + user + " " + asked + "：" + ch.id + " 这把钥匙 429 → 换这家另一把接着试" +
                (why ? " —— " + why : ""));
              continue;                   // → 下一把钥匙（同一个通道）
            }
            log("[pool] " + user + " " + asked + "：" + ch.id + " 返回 " + r.status + "，换下一家" + (why ? " —— " + why : "（上游没给正文）"));
            break;                        // → 跳出钥匙循环，换下一家
          }

          // 成功（含流式）：原样转发，顺手把 usage 抓下来
          const headers = { "content-type": r.headers.get("content-type") ?? "application/json" };
          for (const h of ["cache-control", "x-request-id"]) { const v = r.headers.get(h); if (v) headers[h] = v; }
          headers["x-pool-channel"] = ch.id;
          // 这次花的是谁的额度（排查账单/"怎么我的额度少了"时一眼可见）
          headers["x-pool-billed-to"] = user;
          // 用哪种钥匙进来的：instance（工作台）/ key（长期 API 钥匙）—— 排查"这笔是谁花的"用
          headers["x-pool-via"] = via;
          // 这次思考是开是关、由哪一级决定的（排障用）。以前只在"关"时才写这个头，
          // 于是"深度思考"档到底有没有真的开、开在哪条路线，从响应上完全看不出来。
          headers["x-pool-thinking"] = thinkingOff ? "off" : "default";
          headers["x-pool-thinking-src"] = thinkingSource;   // channel | route | pool
          // 这次是带图的请求（排障用：学生说"我给 AI 看了张图，它答得驴头不对马嘴"时，
          // 有这一行就能立刻分清"没走到能看图的通道"还是"走到了但模型本身不行"）
          if (wantsImage) headers["x-pool-img"] = "1";
          if (i > 0) headers["x-pool-fallback"] = chain.slice(0, i).map((c) => c.id).join(",");
          // 学生自己选的那家没答成 → 明确标出来，工作台据此提醒"这一轮已经降级到谁"。
          // 为什么不用 x-pool-fallback 兼任：那个是"自动链路过了谁"，这次是"你选的那家没成"，
          // 语义不同（自动模式下第一家常挂很正常，不该每次都说"降级"）。
          const degraded = Boolean(chosen) && !inChosenGroup(ch);
          if (degraded) {
            headers["x-pool-degraded"] = "1";
            headers["x-pool-degraded-from"] = chosen;
            headers["x-pool-degraded-why"] = degradeWhy || "failed";
          }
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
            // 平台账也要能追到人：user 是"谁付钱"，caller 是"谁的钥匙花的"（两者不同时才有值）
            caller: caller !== user ? caller : null, via,
            status: r.status, ms: Date.now() - t0, stream: isStream, estPromptTokens,
            // 带图标记（记账里也留一笔：图片会明显推高输入 token，将来算账/排查都用得上）
            img: wantsImage || null,
            hit: u?.hit ?? null, miss: u?.miss ?? null, out: u?.out ?? null, reasoning: u?.reasoning ?? null,
            points: u ? pointsOf(ch.model, u, pool.prices) : null,
            cost: u ? costOf(ch.model, u, pool.prices) : null,
            fellBackFrom: i > 0 ? chain.slice(0, i).map((c) => c.id) : null,
            // 学生自己选的那家这轮有没有答成（免费模式才有值；稳定路线为 null）
            chosen: chosen || null, degraded: chosen ? degraded : null,
            degradedWhy: chosen && degraded ? (degradeWhy || "failed") : null,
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
            // 前缀三段各自的哈希 + 这次和上一条比哪段变了（2026-10-25；只哈希，不含内容）
            ...fp, ...fpDelta,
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
          // ── 工具清单变了就记一行（2026-10-25 追加）──────────────────────────
          // 为什么单独一条、且不看命中率：工具清单一变，**所有缓存整段作废**，这是唯一
          // 能把它变成 0 的客户端原因。变化很稀有（线上 4000 次请求只有 6 次），不会刷屏；
          // 而"变了但这次没掉多少"（比如上下文还短）照样值得记 —— 否则下一次它就会咬人。
          // 记的是**哪个工具**变了（名字 + 字符数差），这样才能去关掉那个动态工具。
          if (u && fpDelta.toolsChanged) {
            log("[pool][cache] " + user + " 工具清单变了：" +
              (fpDelta.toolsDiff || "（差异算不出来）") +
              "；" + (fpDelta.prevToolsCount ?? "?") + "→" + fp.toolsCount + "个/" + fp.toolsChars + "字符" +
              "；这次 hit=" + u.hit + " miss=" + u.miss + "（" +
              (u.hit + u.miss ? Math.round((100 * u.hit) / (u.hit + u.miss)) : 0) + "% 命中）");
          }
          // ── 整段不命中时，把"哪一段变了"当场写进日志（2026-10-25）──────────────
          // 只在异常时打（命中 <25% 且请求够大），正常请求一个字不刷。
          // 三种结论一眼可读：
          //   system/tools/首条消息 有"变了" → 客户端这次发的前缀真不一样（看是哪个字段）
          //   三处都"没变"                    → 前缀一模一样却整段 miss，那就是上游缓存侧
          if (u && (u.hit + u.miss) >= 20000 && u.hit < 0.25 * (u.hit + u.miss)) {
            const what = [
              fpDelta.sysChanged ? "system变了(" + fp.sysChars + "字符)" : "system没变",
              fpDelta.toolsChanged
                ? "tools变了(" + fpDelta.prevToolsCount + "→" + fp.toolsCount + "个/" + fp.toolsChars + "字符" +
                  (fpDelta.toolsDiff ? "：" + fpDelta.toolsDiff : "") + ")"
                : "tools没变",
              fpDelta.headChanged ? "首条消息变了(" + fp.headChars + "字符)" : "首条消息没变",
            ].join("，");
            log("[pool][cache] " + user + " 整段不命中：hit=" + u.hit + " miss=" + u.miss + "；" + what +
              "；指纹 sys=" + fp.sysHash + " tools=" + fp.toolsHash + " head=" + fp.headHash);
          }
          // 给工作台那条提示条用（只记通道/状态，不记内容）。放在回答**结束之后**：
          // 流式请求中途断开时不该被算成"上一轮正常回答"。
          lastAnswers.set(user, {
            at: Date.now(), asked, chosen: chosen || null, chosenLabel,
            channel: ch.id, channelLabel: ch.groupLabel || ch.label || ch.id,
            // 这次实际答的是不是免费通道：稳定路（含额度用完降级）也会进这里，界面只该拿它说免费的事
            // 台账里"是不是免费"要看**花没花钱**：API 池（kind:"api"）也是免费的。
            free: ch.kind === "free" || ch.kind === "api",
            degraded: Boolean(chosen) && !inChosenGroup(ch),
            degradedReason: chosen && !inChosenGroup(ch) ? (degradeWhy || "failed") : null,
            fellBackFrom: i > 0 ? chain.slice(0, i).map((c) => c.id) : null,
            status: r.status, ms: Date.now() - t0,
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
          break;                        // 异常（超时/网络）→ 不换钥匙（换钥匙治不了超时），换下一家
        }
      }   // ← 钥匙循环结束
      if (skipChannel) {
        // 这家这一轮压根没发（上游额度已满）。**说清楚原因再换下一家** ——
        // 以前这里会真发一次拿到 429、再 failover，学生多等一秒还看不出所以然。
        lastErr = ch.id + " → " + (skipChannel === "upstream-rpm-exhausted"
          ? "这一分钟的上游额度（" + upRpm + " RPM）已经用满"
          : "没有可用钥匙");
        log("[pool] " + user + " " + asked + "：" + lastErr + " → 跳过它，换下一家");
      }
    }
    appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 0, ms: Date.now() - t0,
      caller: caller !== user ? caller : null, via,
      estPromptTokens, img: wantsImage || null, error: lastErr });
    // 全挂也要记一笔"上一轮"：工作台的提示条靠它说"这轮免费通道都没连上"，
    // 而不是让界面停在上一轮的正常状态里（看起来像什么事都没发生）。
    lastAnswers.set(user, {
      at: Date.now(), asked, chosen: chosen || null, chosenLabel,
      channel: null, channelLabel: null,
      free: chain.some((c) => c.kind === "free" || c.kind === "api"),
      degraded: Boolean(chosen),
      fellBackFrom: chain.map((c) => c.id), status: 0, ms: Date.now() - t0, error: String(lastErr).slice(0, 160),
    });
    // 走到这里说明**一次头都没发过**（上面 headersSent 的分支会先 return）——
    // 但为了不再犯同一个错，还是判一下：头若已发就只能 end，不能再 writeHead。
    if (res.headersSent) { try { res.end(); } catch {} return; }
    // ── 整条链都没发出去、而且原因是"上游额度满了" → 回 **429 + Retry-After**，不是 502 ──
    // 为什么区分（2026-10-25）：502 的意思是"上游坏了，换个模型试试"；而这里上游好好的，
    // 只是这一分钟的次数用完了。给 502 会让工作台提示"服务故障"，学生白等一圈还重试。
    // 429 + Retry-After 才是准确的话：等几秒再来，模型不用换。
    const exhausted = chain.filter((c) => upRpmOf(c) > 0)
      .map((c) => ({ ch: c, wait: waitMsForChannel(c, root) }))
      .filter((x) => x.wait > 0)
      .sort((a, b) => a.wait - b.wait);
    if (exhausted.length && /RPM|没有可用钥匙/.test(lastErr)) {
      const wait = Math.max(1, Math.ceil(exhausted[0].wait / 1000));
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 429, ms: Date.now() - t0,
        estPromptTokens, img: wantsImage || null, error: "upstream-rpm-exhausted" });
      log("[pool] " + user + " " + asked + "：所有免费通道这一分钟都满了 → 429，等 " + wait + "s");
      res.writeHead(429, { "content-type": "application/json; charset=utf-8", "retry-after": String(wait) })
        .end(JSON.stringify({
          error: "这一分钟的免费次数刚被用完了（免费模型有限速），请等 " + wait + " 秒再发一次。" +
            "想马上继续的话，把模型切到「稳定模式」（那条走付费 DeepSeek，速度更稳）。",
          rateLimited: true, retryAfterSec: wait, asked, lastError: lastErr,
        }, null, 2));
      return;
    }
    // ── 学生选了具体某家、而这轮它自己挂了（比如运行时 429）→ 同样**问过才换** ──────
    // 为什么放在这里：上面的"挂起等"只能在**事前就知道它不可用**时生效（配额满了/看不了图）。
    // 而"没配 rpm 的那几家"只有发出去才知道不行 —— 那种情况以前直接 502，
    // 学生看到"池子里所有通道都失败了"，既不知道是"你选的那家满了"，也没机会换。
    // 这里补上：回 429 + needConsent + 可换的候选，工作台据此把顶部那条变成"要不要换"。
    if (chosen) {
      // 同一组里的其它钥匙不算"另一家"：选 Agnes 挂了，不该建议他换成 "Agnes · 2 号"
      const offer = live.filter((c) => c.kind === "free" && !inChosenGroup(c) && (!wantsImage || c.vision === true));
      appendLedger(root, user, { at: Date.now(), user, asked, channel: null, status: 429, ms: Date.now() - t0,
        estPromptTokens, img: wantsImage || null, error: "chosen-failed-need-consent:" + chosen });
      lastAnswers.set(user, {
        at: Date.now(), asked, chosen, chosenLabel, channel: null, channelLabel: null, free: true,
        degraded: false, fellBackFrom: [], status: 429, ms: Date.now() - t0,
        needConsent: { chosen, chosenLabel, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })), why: "failed" },
      });
      log("[pool] " + user + " " + asked + "：学生选的 " + chosen + " 这轮失败了 → 问他换不换（不自动换）");
      res.writeHead(429, { "content-type": "application/json; charset=utf-8", "retry-after": "10" })
        .end(JSON.stringify({
          error: "你选的「" + (chosenLabel || chosen) + "」这次没能回答（" + lastErr + "）。" +
            "要在上方那条里点一下「改用」，或者把「免费模式用」改成「自动（推荐）」吗？",
          needConsent: true, chosen, offer: offer.map((c) => ({ id: c.id, label: c.groupLabel || c.label })), asked, lastError: lastErr,
        }, null, 2));
      return;
    }
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: "池子里所有通道都失败了：" + lastErr }, null, 2));
  });

  server.listen(port, host, () => log("[pool] 模型网关已就绪 http://" + host + ":" + port + "（免费优先 → 付费兜底）"));
  return server;
}
