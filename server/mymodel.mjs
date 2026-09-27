/**
 * 学生自带模型（用他自己的 API key）—— 平台只做"搬运"，不做"保管"。
 *
 * 钥匙的家在哪：
 *   · 长期只在 **学生自己的浏览器**（localStorage）里；
 *   · 他打开工作台时，浏览器把钥匙交给平台 → 平台写进 **他自己那台工作台** 的目录：
 *       <instances>/<账号>/dsh-home/settings.yaml     llm-pi-ai.providers.my-xxx（用哪家、哪个模型）
 *       <instances>/<账号>/dsh-home/.credentials.yaml refs.PLATFORM_USER_MODEL_KEY = 钥匙
 *   · 他的工作台一关（手动关 / 闲置回收），平台立刻把这两处删掉。
 *
 * 平台自己的数据里**没有**钥匙：不写 data/platform/*、不进日志、管理页看不到。
 * 必须说清的一句：工作台是跑在服务器上的，"AI 说话"是服务器替他在说 ——
 * 所以在他**正在用**的那一刻，钥匙必须在服务器上（就在他自己那台工作台的文件夹里）。
 * 能保证的是：不集中保存、不共享、关掉就删。
 *
 * 两条设计上的硬规矩（都踩过）：
 *   1. 学生用的路线一律 `my-<id>`，**不占用平台自己的路线名**。
 *      平台 settings.yaml 里本来就有 `zai` / `kimi-coding`（用平台自己的钥匙），
 *      学生要是也选 `zai`，清场时会连平台那一条一起删掉（真踩过）。
 *   2. 地址 / 协议 / 模型元数据全部从**装好的 dsh 目录**里抄（脚本抄的，见 doc），
 *      不自己编。—— 目录里的 pi-ai 是 dsh 自带的，抄下来就不会随对方改 API 而失效到离谱。
 */
import fs from "node:fs";
import path from "node:path";

export const USER_MODEL_ENV = "PLATFORM_USER_MODEL_KEY";
/** 学生路线前缀：清场时按这个前缀找，绝不碰平台自己的路线 */
export const USER_ROUTE_PREFIX = "my-";

/**
 * 可选平台（地址/协议/模型元数据取自装好的 pi-ai 目录：
 * node_modules/@earendil-works/pi-ai/dist/models.generated.js）
 */
export const MODEL_PROVIDERS = [
  {
    id: "deepseek", route: "my-deepseek", label: "DeepSeek 官方",
    hint: "和平台默认同一家，充值方便、便宜",
    applyUrl: "https://platform.deepseek.com/api_keys",
    steps: ["打开 platform.deepseek.com 注册登录", "左边「API Keys」→ 新建", "把那串 sk-… 复制下来（只显示一次）"],
    api: "openai-completions", baseURL: "https://api.deepseek.com",
    models: [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", contextWindow: 1000000, maxTokens: 384000, input: "[text]" },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1000000, maxTokens: 384000, input: "[text]" },
    ],
  },
  {
    id: "kimi", route: "my-kimi", label: "月之暗面 Kimi",
    hint: "国内直连，擅长长文档",
    applyUrl: "https://platform.moonshot.cn/console/api-keys",
    steps: ["打开 platform.moonshot.cn 注册登录", "「API Key 管理」→ 新建", "复制 sk-…（只显示一次，先存好）"],
    api: "openai-completions", baseURL: "https://api.moonshot.cn/v1",
    models: [
      { id: "kimi-k2-0711-preview", name: "Kimi K2", contextWindow: 131072, maxTokens: 16384, input: "[text]" },
    ],
  },
  {
    id: "glm", route: "my-glm", label: "智谱 GLM",
    hint: "国内直连，有便宜的小模型",
    applyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    steps: ["打开 open.bigmodel.cn 注册并实名", "「API Keys」→ 新建", "复制那串（形如 xxxx.xxxx）"],
    api: "openai-completions", baseURL: "https://open.bigmodel.cn/api/paas/v4",
    models: [
      { id: "glm-4.7", name: "GLM-4.7", contextWindow: 204800, maxTokens: 131072, input: "[text]" },
      { id: "glm-4-flash", name: "GLM-4-Flash", contextWindow: 131072, maxTokens: 4096, input: "[text]" },
    ],
  },
  {
    id: "openai", route: "my-openai", label: "OpenAI",
    hint: "需要海外支付方式",
    applyUrl: "https://platform.openai.com/api-keys",
    steps: ["打开 platform.openai.com 登录", "「API keys」→ Create new secret key", "复制 sk-…（只显示一次）"],
    api: "openai-responses", baseURL: "https://api.openai.com/v1",
    models: [
      { id: "gpt-4o-mini", name: "GPT-4o mini", contextWindow: 128000, maxTokens: 16384, input: "[text, image]" },
    ],
  },
  {
    id: "anthropic", route: "my-claude", label: "Claude（Anthropic）",
    hint: "需要海外支付方式",
    applyUrl: "https://console.anthropic.com/settings/keys",
    steps: ["打开 console.anthropic.com 登录", "「API Keys」→ Create Key", "复制 sk-ant-…"],
    api: "anthropic-messages", baseURL: "https://api.anthropic.com",
    models: [
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", contextWindow: 200000, maxTokens: 64000, input: "[text, image]" },
    ],
  },
  {
    id: "openrouter", route: "my-openrouter", label: "OpenRouter",
    hint: "一个钥匙用很多家模型",
    applyUrl: "https://openrouter.ai/keys",
    steps: ["打开 openrouter.ai 登录", "「Keys」→ Create Key", "复制 sk-or-…"],
    api: "openai-completions", baseURL: "https://openrouter.ai/api/v1",
    models: [
      { id: "deepseek/deepseek-chat", name: "DeepSeek V3（经 OpenRouter）", contextWindow: 163840, maxTokens: 16384, input: "[text]" },
    ],
  },
  {
    id: "custom", route: "my-gateway", label: "自定义（其它平台）",
    hint: "硅基流动、阿里百炼、学校自建网关……都能填",
    applyUrl: "", custom: true,
    steps: ["在你那家平台的「API Keys」页面新建一个钥匙", "把它的「API 地址」和「模型名」照文档填进来", "保存后回工作台试一句"],
    api: "openai-completions", baseURL: "",
    models: [],
  },
];

export function providerById(id) {
  return MODEL_PROVIDERS.find((p) => p.id === id) ?? null;
}
/** 前端要用的一份（不带任何钥匙相关的东西） */
export function publicProviders() {
  return MODEL_PROVIDERS.map((p) => ({
    id: p.id, label: p.label, hint: p.hint, applyUrl: p.applyUrl, steps: p.steps,
    custom: Boolean(p.custom), defaultModel: p.models[0]?.id ?? "",
    models: p.models.map((m) => ({ id: m.id, name: m.name })),
  }));
}

// ── 定点改 YAML（只用行操作；用例见 .runtime/test-mymodel.mjs）──────────

/** 把一个顶层块（`key:` 及其缩进内容）整段删掉；不存在就原样返回 */
export function removeTopLevelBlock(text, key) {
  const lines = text.split("\n");
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (!skipping && new RegExp("^" + key + ":\\s*(#.*)?$").test(line)) { skipping = true; continue; }
    if (skipping) {
      if (/^\s/.test(line) || line.trim() === "") continue;   // 块内
      skipping = false;                                        // 下一个顶层键
    }
    out.push(line);
  }
  return out.join("\n");
}

/** 把 `llm-pi-ai.providers.<route>` 设成给定内容（body 每行会缩进 6 空格）；同 route 先删后插 */
export function setUserProvider(text, route, bodyLines) {
  let lines = removeUserRouteLines(text.split("\n"), route);
  const block = ["    " + route + ":"].concat(bodyLines.map((l) => (l ? "      " + l : l)));

  const llmIdx = lines.findIndex((l) => /^llm-pi-ai:\s*(#.*)?$/.test(l));
  if (llmIdx < 0) {
    if (lines[lines.length - 1] !== "") lines.push("");
    return lines.concat(["llm-pi-ai:", "  providers:"], block, [""]).join("\n");
  }
  let llmEnd = llmIdx + 1;
  while (llmEnd < lines.length && (/^\s/.test(lines[llmEnd]) || lines[llmEnd].trim() === "")) llmEnd++;

  const provIdx = lines.findIndex((l, i) => i > llmIdx && i < llmEnd && /^  providers:\s*(#.*)?$/.test(l));
  if (provIdx < 0) {
    let at = llmEnd;
    while (at > llmIdx + 1 && lines[at - 1].trim() === "") at--;
    return lines.slice(0, at).concat(["  providers:"], block, lines.slice(at)).join("\n");
  }
  return lines.slice(0, provIdx + 1).concat(block, lines.slice(provIdx + 1)).join("\n");
}

/** 删掉某个 `    <route>:` 条目（含它的缩进行） */
function removeUserRouteLines(lines, route) {
  const re = new RegExp("^    " + route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":\\s*(#.*)?$");
  const idx = lines.findIndex((l) => re.test(l));
  if (idx < 0) return lines;
  let end = idx + 1;
  while (end < lines.length && (/^\s{6,}/.test(lines[end]) || lines[end].trim() === "")) end++;
  return lines.slice(0, idx).concat(lines.slice(end));
}

/** 抹掉所有 `my-` 前缀的学生路线（平台自己的路线一律不碰） */
export function removeAllUserRoutes(text) {
  let lines = text.split("\n");
  let guard = 0;
  for (;;) {
    const idx = lines.findIndex((l) => /^    my-[A-Za-z0-9_-]+:\s*(#.*)?$/.test(l));
    if (idx < 0 || guard++ > 20) break;
    let end = idx + 1;
    while (end < lines.length && (/^\s{6,}/.test(lines[end]) || lines[end].trim() === "")) end++;
    lines = lines.slice(0, idx).concat(lines.slice(end));
  }
  return lines.join("\n");
}

/**
 * 把 `llm-pi-ai.providers` 下**不是平台给的**路线删掉。
 *
 * 为什么要有它（2026-09-27，他问「为什么我平台内的 dsh 变成了我平台外的模型配置」）：
 *   `seedConfig()` 会把**平台宿主**的 ~/.dsh/settings.yaml 整份拷进每台工作台，而那份宿主配置
 *   是装平台时从**他自己的电脑**传上去的（install.sh 的 SETTINGS_SRC）—— 于是"牛来"(zai)、
 *   "kimi-coding" 这些**个人路线**就出现在每个学生的工作台里。更糟的是实例里**没有这些家的钥匙**
 *   （只有 DEEPSEEK + 池子钥匙），学生一选就报错。
 *   所以：平台给的工作台只留平台自己的路线，个人路线一律剥掉。
 * @param keep 要保留的路线名（默认只保留模型池）
 */
export function stripForeignProviders(text, keep = [POOL_ROUTE]) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^llm-pi-ai:\s*(#.*)?$/.test(l));
  if (start < 0) return text;
  let end = start + 1;
  while (end < lines.length && !/^\S/.test(lines[end])) end++;
  const provIdx = lines.findIndex((l, i) => i > start && i < end && /^  providers:\s*(#.*)?$/.test(l));
  if (provIdx < 0) return text;
  const out = lines.slice(0, provIdx + 1);
  let i = provIdx + 1;
  let dropped = 0;
  while (i < end) {
    const mm = /^    ([A-Za-z0-9_-]+):\s*(#.*)?$/.exec(lines[i]);
    if (mm) {
      let j = i + 1;
      while (j < end && (/^\s{6,}/.test(lines[j]) || lines[j].trim() === "")) j++;
      if (keep.includes(mm[1])) out.push(...lines.slice(i, j));
      else dropped++;
      i = j;
      continue;
    }
    out.push(lines[i]);
    i++;
  }
  out.push(...lines.slice(end));
  const joined = out.join("\n");
  return joined;
}

/** 在 .credentials.yaml 的 refs: 下写/换一条 */
export function setCredentialRef(text, envName, value) {
  let lines = text.split("\n");
  if (!lines.some((l) => /^version:/.test(l))) lines = ["version: 1"].concat(lines);
  const line = "  " + envName + ": " + value;
  const dup = lines.findIndex((l) => new RegExp("^  " + envName + ":\\s").test(l));
  if (dup >= 0) { lines[dup] = line; return lines.join("\n"); }
  const refsIdx = lines.findIndex((l) => /^refs:\s*(#.*)?$/.test(l));
  if (refsIdx < 0) {
    const recIdx = lines.findIndex((l) => /^records:\s*(#.*)?$/.test(l));
    const at = recIdx < 0 ? lines.length : recIdx;
    return lines.slice(0, at).concat(["refs:", line], lines.slice(at)).join("\n");
  }
  return lines.slice(0, refsIdx + 1).concat([line], lines.slice(refsIdx + 1)).join("\n");
}

/** 从 .credentials.yaml 删掉一条 ref（refs 空了就把 refs: 也删掉） */
export function removeCredentialRef(text, envName) {
  let lines = text.split("\n").filter((l) => !new RegExp("^  " + envName + ":\\s").test(l));
  const refsIdx = lines.findIndex((l) => /^refs:\s*(#.*)?$/.test(l));
  if (refsIdx >= 0) {
    const next = lines[refsIdx + 1];
    if (next === undefined || !/^\s/.test(next)) lines.splice(refsIdx, 1);
  }
  return lines.join("\n");
}

// ── 落到某个学生的实例目录 ─────────────────────────────────────────

const SETTINGS = "settings.yaml";
const CREDS = ".credentials.yaml";
/** 学生没填模型名时，给个能跑起来的兜底容量 */
const FALLBACK_CAPS = { contextWindow: 131072, maxTokens: 8192 };

function modelLines(provider, modelId) {
  const known = provider.models.find((m) => m.id === modelId);
  const m = known ?? { id: modelId, name: modelId, ...FALLBACK_CAPS, input: "[text]" };
  return [
    "models:",
    "  - id: " + m.id,
    '    name: "' + String(m.name).replace(/"/g, "") + '"',
    "    contextWindow: " + m.contextWindow,
    "    maxTokens: " + m.maxTokens,
    "    input: " + m.input,
  ];
}

/** 把学生自带的模型写进他的工作台目录；返回写进去了什么（不含钥匙本身） */
export function applyUserModel(dshHome, { providerId, apiKey, model, baseURL }) {
  const p = providerById(providerId);
  if (!p) throw new Error("不认识的平台：" + providerId);
  if (!apiKey || String(apiKey).trim().length < 8) throw new Error("钥匙看起来不对（太短了）");
  const url = String(baseURL || p.baseURL || "").trim();
  if (!url) throw new Error("这个平台要填 API 地址");
  const useModel = String(model || p.models[0]?.id || "").trim();
  if (!useModel) throw new Error("要填模型名（在你那家平台的文档里）");

  const settingsPath = path.join(dshHome, SETTINGS);
  const credsPath = path.join(dshHome, CREDS);
  fs.mkdirSync(dshHome, { recursive: true });

  // 先抹掉上一次的学生路线，再写这次的 —— 换家不留残余
  let settings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, "utf8") : "";
  settings = removeAllUserRoutes(settings);
  settings = removeTopLevelBlock(settings, "agent-default-model");
  const body = [
    "apiKeyEnv: " + USER_MODEL_ENV,
    'displayName: "' + p.label.replace(/"/g, "") + '"',
    "api: " + p.api,
    "baseURL: " + url,
  ].concat(modelLines(p, useModel).map((l) => (l === undefined ? "" : l)));
  settings = setUserProvider(settings, p.route, body);
  settings = settings.replace(/\n*$/, "\n") +
    "agent-default-model:\n  provider: " + p.route + "\n  model: " + useModel + "\n";
  fs.writeFileSync(settingsPath, settings);

  let creds = fs.existsSync(credsPath) ? fs.readFileSync(credsPath, "utf8") : "version: 1\n";
  creds = setCredentialRef(creds, USER_MODEL_ENV, String(apiKey).trim());
  fs.writeFileSync(credsPath, creds, { mode: 0o600 });

  return { providerId, route: p.route, model: useModel, baseURL: url };
}

/** 把这个学生实例里的自带模型痕迹清干净（关工作台时调用） */
export function clearUserModel(dshHome) {
  const settingsPath = path.join(dshHome, SETTINGS);
  const credsPath = path.join(dshHome, CREDS);
  try {
    if (fs.existsSync(settingsPath)) {
      let t = fs.readFileSync(settingsPath, "utf8");
      t = removeAllUserRoutes(t);
      t = removeTopLevelBlock(t, "agent-default-model");
      fs.writeFileSync(settingsPath, t);
    }
  } catch { /* 清不掉不该拦住停止 */ }
  try {
    if (fs.existsSync(credsPath)) {
      const t = removeCredentialRef(fs.readFileSync(credsPath, "utf8"), USER_MODEL_ENV);
      fs.writeFileSync(credsPath, t, { mode: 0o600 });
    }
  } catch {}
}

// ── 平台自己的「模型池」路线：走平台网关（免费优先 → 付费兜底）──
//    和学生自带钥匙并存，优先级**更低**：学生填了自己的钥匙，就用他自己的（applyUserModel
//    会覆盖 agent-default-model）。
export const POOL_ROUTE = "pool";
export const POOL_KEY_ENV = "PLATFORM_POOL_KEY";
/**
 * 池子模型声明给 dsh 的"上下文窗口"（= 什么时候开始压缩历史：窗口 × 0.8 是水位线）。
 * 2026-09-26 定 30 万：原来写 100 万 → 水位线 80 万 → 长会话从不压缩，
 * 每一步都重发整段历史（实测一条会话 9140 万 token）。30 万把水位线压到 24 万，
 * 用量能降一半以上；代价是"很早的细节被摘要替代"。
 * 主模型路线（llm-deepseek）的那份在 seed settings 里同步改（见 doc/工程经验.md §51）。
 */
export const POOL_CONTEXT_WINDOW = Number(process.env.PLATFORM_AGENT_CONTEXT_WINDOW ?? 300000);

/** 把模型池写进这台工作台；网关的钥匙就复用这台实例的平台钥匙（同一身份体系，关台即失效）
 * @param opts.setDefault - 只有明确要"把默认模型也换成模型池"时才给 true；默认**不碰**用户的默认模型。 */
export function applyPoolModel(dshHome, { baseURL, apiKey, model = "pool", setDefault = false }) {
  if (!baseURL) throw new Error("要给出网关地址");
  if (!apiKey) throw new Error("要给出网关钥匙");
  const settingsPath = path.join(dshHome, SETTINGS);
  const credsPath = path.join(dshHome, CREDS);
  fs.mkdirSync(dshHome, { recursive: true });

  const body = [
    "apiKeyEnv: " + POOL_KEY_ENV,
    'displayName: "模型池"',
    "api: openai-completions",
    "baseURL: " + String(baseURL).replace(/\/+$/, ""),
    "models:",
    "  - id: pool",
    // 学生看到的两条路之一：**免费**。2026-09-27 他定的「只给学生两条路」。
    // 它其实是"免费优先、实在撑不住（比如提示词超过免费能扛的上限）才借付费"——
    // 名字得诚实，但别写成"撑不住才花钱"那么长。
    '    name: "免费模式（优先不花钱，实在扛不住才用付费）"',
    // ⚠️ 这里**不要**写 reasoning: true —— dsh 的模型条目根本没有这个字段（2026-09-26 踩过）。
    //    能写进模板块的只有 id/name/contextWindow/maxTokens/input/reasoningEfforts/compat
    //    （见 dsh-llm-pi-ai/lib/index.js 的 modelFields）。写了也不报错、也不生效 ——
    //    schemastery 会把未知键原样留着，但 resolveModelReasoning() 只认 reasoningEfforts，
    //    没有它就去查内置目录、查不到就当"不会思考"。我上一轮就是写了这个字段，白高兴一场。
    //    真要让它"会思考"，得写 reasoningEfforts（级别→各家的线上取值）；但那会让 dsh 每次请求
    //    都带上思考参数发给免费通道（智谱/魔搭可能 400 → 网关当"这家不行"换下一家），
    //    而**思考链本来就能显示**：上游返回的 reasoning_content 会被 pi-ai 原样映射成思考块。
    //    真正让界面看不见思考链的原因在显示层，见 packages/platform-skin/plugins/skin.mjs。
    // contextWindow 决定"什么时候压缩历史"：dsh-compaction-basic 的水位线 = 窗口 × 0.8。
    // 原来写 100 万 → 水位线 80 万 → 一条会话涨到 30-54 万也**从不压缩**，
    // 于是每一步都把整段历史重发一遍（实测学生一条会话 301 次请求 × 平均 30 万 token = 9140 万）。
    // 2026-09-26 定：30 万（水位线 24 万），省一半以上，代价只是"很早的细节变摘要"。
    "    contextWindow: " + POOL_CONTEXT_WINDOW,   // 见 POOL_CONTEXT_WINDOW 的注释
    "    maxTokens: 384000",          // 网关那边会自动换到付费通道，不用学生操心
    "    input: [text]",
    "  - id: pool-paid",
    // 另一条：**付费稳定**。走全付费、更快更稳，但**有每日额度**（网关按账号记账，
    // 用完自动降到免费通道，不会把活掐断 —— 见 llm-gateway 的 strong-quota）。
    '    name: "稳定模式（更快更稳 · 每天有额度）"',
    "    contextWindow: " + POOL_CONTEXT_WINDOW,
    "    maxTokens: 384000",
    "    input: [text]",
  ];
  let settings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, "utf8") : "";
  settings = setUserProvider(settings, POOL_ROUTE, body);
  // ⚠️ ⚠️ 除非调用方明确要（setDefault: true），**绝不动 agent-default-model**。
  //    这是 2026-09-26 我踩的坑：给工作台"加一个免费池"的同时顺手把 agent-default-model 改成
  //    pool/pool —— 等于把人家正在用的默认模型换掉了。他的原话："加完免费模型之后，
  //    我的主模型跟免费模型都不能思考了"。主模型其实还能思考（会话记录里切回去那轮有 6527 字思考），
  //    真正发生的是两件事：① 他一打开工作台就落在"省钱模式"上，不再是主模型；
  //    ② 免费那几家多数**根本不返回思考过程**（智谱 glm-4-flash 就没有），落到谁身上是自动的。
  //    → 规矩："加通道"和"换默认模型"是两件事，后者必须由人要（或在 POOL_DEFAULT_USERS 名单里）。
  if (setDefault) {
    // ⚠️ 顺手把「直连付费模型」收起来（2026-09-27 加，配合"强模型限额"）：
    //    dsh 内置的 llm-deepseek 路线**不走平台网关**，花的钱不受额度管 ——
    //    学生只要在模型框里选一下 deepseek-v4-pro 就绕开了限额。所以把这条路的模型清空，
    //    让学生所有模型请求都走带额度控制的池子（免费不限、付费有每日额度）。
    //    管理员自己别加进 PLATFORM_LLM_POOL_DEFAULT_USERS，就不会被这条影响。
    settings = removeTopLevelBlock(settings, "llm-deepseek");
    settings = settings.replace(/\n*$/, "\n") + "llm-deepseek:\n  models: []      # 学生直连付费模型已收起（见 server/mymodel.mjs 的注释）\n";
    // 平台接手这台工作台的配置时，**只留平台自己的路线**：个人路线（"牛来"/kimi）和直连付费路线
    // 一律剥掉 —— 它们在实例里连钥匙都没有，学生选了只会报错（详见 stripForeignProviders）。
    // ⚠️ 只在 setDefault 里剥是有原因的：剥掉别人指着的路线会留下"默认模型指向不存在的 provider"的
    //    悬空配置。这里紧接着就会把 agent-default-model 重写成池子，所以剥完不会悬空。
    //    （"加通道 ≠ 换默认模型"那条老规矩在 setDefault=false 那条路上仍然成立。）
    settings = stripForeignProviders(settings, [POOL_ROUTE]);
    settings = removeTopLevelBlock(settings, "agent-default-model");
    // reasoningEffort: off —— **默认不开思考**（2026-09-27 他拍板，全部学生）。
    //    依据：他实测把 DeepSeek-V4.1-Flash 的思考关掉之后"又快、做的也还可以、效果没低多少"。
    //    机制：dsh 的 pi-ai 里 `clampedReasoning === "off" ? undefined` —— off 会被夹成"不请求思考"，
    //    所以不会给上游多发参数（不是"发个 off 让上游自己理解"），走网关那几家不会因此 400。
    settings = settings.replace(/\n*$/, "\n") + "agent-default-model:\n  provider: " + POOL_ROUTE + "\n  model: " + model + "\n  reasoningEffort: off\n";
  }
  fs.writeFileSync(settingsPath, settings);

  let creds = fs.existsSync(credsPath) ? fs.readFileSync(credsPath, "utf8") : "version: 1\n";
  creds = setCredentialRef(creds, POOL_KEY_ENV, String(apiKey).trim());
  fs.writeFileSync(credsPath, creds, { mode: 0o600 });
  return { route: POOL_ROUTE, model, baseURL };
}

/** 这台工作台现在是不是在用模型池（给界面/排障看）*/
export function readPoolModel(dshHome) {
  try {
    const t = fs.readFileSync(path.join(dshHome, SETTINGS), "utf8");
    const m = t.match(/^agent-default-model:\n\s+provider:\s*(\S+)\n\s+model:\s*(\S+)/m);
    return m && m[1] === POOL_ROUTE ? { route: POOL_ROUTE, model: m[2] } : null;
  } catch { return null; }
}

/** 只看"用了哪家、哪个模型"，绝不回钥匙 */
export function readUserModel(dshHome) {
  try {
    const t = fs.readFileSync(path.join(dshHome, SETTINGS), "utf8");
    const m = t.match(/^agent-default-model:\n\s+provider:\s*(\S+)\n\s+model:\s*(\S+)/m);
    if (!m || !m[1].startsWith(USER_ROUTE_PREFIX)) return null;
    const known = MODEL_PROVIDERS.find((p) => p.route === m[1]);
    return { id: known ? known.id : "custom", label: known ? known.label : "自定义", route: m[1], model: m[2] };
  } catch { return null; }
}
