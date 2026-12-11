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
 * 写 settings.yaml **一律走原子写**：先写同目录的临时文件，再 rename 覆盖。
 *
 * 为什么（2026-11-01 晚线上真出事）：工作台 dsh 常驻，它会在 settings.yaml 变化时重新读一遍。
 * 而 `fs.writeFileSync` 是"先清空、再写入"——文件在那几毫秒里是**半截的**。
 * 那次正好撞上：dsh 读到半截 YAML → 整份 `llm-pi-ai` 被丢弃 → 学生看到的是
 * 「请选择模型」、下拉里一个模型都没有（文件本身是好的，重开一次工作台就正常）。
 * rename 是原子替换：读的人要么看到旧的、要么看到新的，永远看不到写了一半的。
 */
function writeSettings(settingsPath, text) {
  const tmp = settingsPath + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, text);
  try { fs.chmodSync(tmp, fs.statSync(settingsPath).mode & 0o777); } catch { /* 新文件/无权限：用默认 644 */ }
  fs.renameSync(tmp, settingsPath);
}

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
      // 2026-10-17：官方模型名已统一成 `deepseek-flash`（= V4.1-Flash-1017）；
      // 旧名 `deepseek-v4-flash` 仍可调用、会被路由到新版，但新填 key 的人应该看到正式名。
      { id: "deepseek-flash", name: "DeepSeek V4.1 Flash（最新）", contextWindow: 1000000, maxTokens: 384000, input: "[text]" },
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
  writeSettings(settingsPath, settings);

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
      writeSettings(settingsPath, t);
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
 * 主模型路线（llm-deepseek）的那份在 seed settings 里同步改（见 doc/工程经验-全文-20261002.md §51）。
 */
export const POOL_CONTEXT_WINDOW = Number(process.env.PLATFORM_AGENT_CONTEXT_WINDOW ?? 300000);

/**
 * 池子那几条路线该声明成什么「输入模态」—— `applyPoolModel` 和每分钟的巡检**共用这一个常量**。
 * 为什么要共用：这两处要是各写一份，改了一处忘了另一处，症状就是
 * "新开的看得了图、老工作台看不了"（而且没人会觉得这是配置不一致，只会说功能没做）。
 */
export const POOL_MODEL_INPUT = "[text, image]";

/** 把模型池写进这台工作台；网关的钥匙就复用这台实例的平台钥匙（同一身份体系，关台即失效）
 * @param opts.setDefault - 只有明确要"把默认模型也换成模型池"时才给 true；默认**不碰**用户的默认模型。
 * @param {Array<{id:string,name:string,contextWindow?:number,maxTokens?:number,input?:string}>} [opts.extraModels]
 *   额外写进下拉的模型项（2026-11-01 加的实验通道用，**只给白名单账号传**）。 */
export function applyPoolModel(dshHome, { baseURL, apiKey, model = "pool", setDefault = false, extraModels = [] }) {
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
    // 学生看到的两条路之一。2026-09-27 他定的「只给学生两条路」。
    //
    // ── 名字第三次改（2026-10-04）：因为**行为又变了**，名字必须跟着走 ──
    // 沿革（三次都写在这里，免得下次又不知道为什么叫这个）：
    //   ① 最初叫「免费模式（优先不花钱，实在扛不住才用付费）」—— 那时链路是 free → paid；
    //   ② 2026-10-02 改成「混合模式（免费垫底 · 撑不住自动升到稳定模型）」——
    //      他拍板"稳定通道只留 DeepSeek 一个"，免费降级成兜底，名字要说得清"会升到付费"；
    //   ③ 2026-10-04 改成现在这个 —— 他要求「免费通道不用加上下文限制了，反正是免费的」，
    //      并且**免费路线不许落到付费**（freeOnlyRoutes）。于是：
    //        · 不再有"撑不住自动升到稳定模型"这回事了 —— **那个承诺已经作废**；
    //        · 免费通道会一直试到成功或全部失败，失败就报错（**不花钱**）。
    //      ⚠️ 留着"混合模式/自动升到稳定模型"这几个字就是**骗人**：学生以为会兜底，
    //        实际会直接失败 —— 而被骗的代价是他排查半天"为什么用不了了"。
    // 叫「免费模式」的依据（和 ② 的顾虑不冲突）：② 当时担心"叫免费会让人以为不花钱、
    // 实际跑在免费模型上"——可那个担忧的前提是"可能自动升到付费"。现在**不会了**：
    // 这条路线物理上够不着付费通道（见 llm-gateway 的 freeOnlyRoutes），
    // 所以"免费"这个名字**终于是真的**了。
    // 名字统一从 POOL_MODEL_NAMES 取（和每分钟巡检 ensurePoolModelNames 共用一份，
    // 免得"改了一处、另一处还是旧名"——这种不一致学生一眼就能看到）。
    '    name: ' + JSON.stringify(POOL_MODEL_NAMES.pool),
    // ⚠️ 这里**不要**写 reasoning: true —— dsh 的模型条目根本没有这个字段（2026-09-26 踩过）。
    //    能写进模板块的只有 id/name/contextWindow/maxTokens/input/reasoningEfforts/compat
    //    （见 dsh-llm-pi-ai/lib/index.js 的 modelFields）。写了也不报错、也不生效 ——
    //    schemastery 会把未知键原样留着，但 resolveModelReasoning() 只认 reasoningEfforts，
    //    没有它就去查内置目录、查不到就当"不会思考"。我上一轮就是写了这个字段，白高兴一场。
    //    真要让它"会思考"，得写 reasoningEfforts（级别→各家的线上取值）；但那会让 dsh 每次请求
    //    都带上思考参数发给免费通道（智谱/魔搭可能 400 → 网关当"这家不行"换下一家），
    //    而**思考链本来就能显示**：上游返回的 reasoning_content 会被 pi-ai 原样映射成思考块。
    //    真正让界面看不见思考链的原因在显示层，见 packages/platform-skin/plugins/skin.mjs。
    // ⚠️⚠️ 2026-09-30 修：**必须显式写 `reasoningEfforts: false`**，否则界面一改成非 off 就整轮报错：
    //      provider "pool" model "pool" does not support reasoning effort "off"
    //   根因（在 dsh 源码里读实的，不是猜）：dsh 有两条路处理档位，行为完全不同 ——
    //     · `describableReasoningLevel()`（界面用）：不支持就把档位**悄悄降级**，不报错；
    //     · `resolveReasoningLevel()`（真正发请求用，dsh-llm / dsh-tmux-context 的 1148 行）：
    //       只要 `agent-default-model.reasoningEffort` 有值、而模型没声明这个档位 → **直接抛 LlmError**。
    //   而「没声明」的模型在 pi-ai 眼里是"支持 off 一档"，于是：
    //     ① 界面切模式时 dsh 的 saveSelection() 把 reasoningEffort 写成 high（见 §16 那个坑）；
    //     ② 平台巡检 ensureReasoningEffort() 改回 off —— **但改的是文件，dsh 进程内存里还是 high**；
    //     ③ dsh 拿 high 去问"pool 支持吗" → 没声明 → 抛错。
    //   为什么不能"只声明 off 一档"：dsh 会直接判非法 ——
    //      model "pool" reasoningEfforts offers no level beyond "off";
    //      declare a thinking level, or set reasoningEfforts to false for a non-reasoning model
    //   所以正解是 `false`：语义是"这个模型不由我提供档位选择"，dsh 就不再校验档位、也不会报错。
    //   为什么仍不影响"关思考"：网关那一层**硬关**（thinking:{type:"disabled"}），
    //     与这里声明什么无关 —— 见 server/llm-gateway.mjs 的池子级 thinking 开关（§16）。
    "    reasoningEfforts: false",
    // contextWindow 决定"什么时候压缩历史"：dsh-compaction-basic 的水位线 = 窗口 × 0.8。
    // 原来写 100 万 → 水位线 80 万 → 一条会话涨到 30-54 万也**从不压缩**，
    // 于是每一步都把整段历史重发一遍（实测学生一条会话 301 次请求 × 平均 30 万 token = 9140 万）。
    // 2026-09-26 定：30 万（水位线 24 万），省一半以上，代价只是"很早的细节变摘要"。
    "    contextWindow: " + POOL_CONTEXT_WINDOW,   // 见 POOL_CONTEXT_WINDOW 的注释
    "    maxTokens: 384000",          // 网关那边会自动换到付费通道，不用学生操心
    // ── 看图（2026-10-03 加）──────────────────────────────────────────
    // 这一行不写（或写 [text]），dsh 会在**图片贴上去之前就拒绝**，并指名模型 ——
    // 学生看到的就是「当前模型不支持图片，请切换支持图片的模型」。为什么 dsh 这么严：
    // 它的注释把两种错摆得很清楚（dsh-llm-pi-ai/lib/index.js 的 DEFAULT_INPUT）——
    //   · 少声明（under-claim）→ 图直接被拒，学生莫名其妙；
    //   · 多声明（over-claim）→ 图贴上去了、上游当场拒，**消息已落盘，会话会反复重试一个不可能成功的请求**。
    // 所以声明出去就**必须兑现**，这不是一句装饰：兑现的那一半在 server/llm-gateway.mjs 的
    // `vision` 标记 + `pickChain`（带图的请求只发给实测能看图的通道：modelscope / deepseek）。
    // 两个文件是一对，改一个必须看另一个。
    //
    // 三条路线**都能声明 image**，因为三条路的候选链里都至少有一条能看图的通道：
    //   pool（混合）          = 免费 modelscope ✅ → 付费 deepseek ✅   （zhipu/openrouter 会被网关剔掉）
    //   pool-paid / -think    = 付费 deepseek ✅（它就是学生说的「稳定通道」）
    //   （2026-10-18 起没有 pool-test 了：它唯一挂的 space-bunny 已下架，见下面 ④ 那段）
    // ⚠️ 将来换掉 deepseek 或 modelscope 里的任何一条，**先跑 tools/vision-probe.mjs 实测**，
    //    再决定这里的 input 要不要退回 [text] —— 上游会变（openrouter 那条 :free 就这么死过一次）。
    "    input: " + POOL_MODEL_INPUT,
    "  - id: pool-paid",
    // 另一条：**稳定**。走全付费、更快更稳，但**有每日额度**（网关按账号记账，
    // 用完自动降到免费通道，不会把活掐断 —— 见 llm-gateway 的 strong-quota）。
    // 2026-10-02 他拍板：「稳定通道只要一个模型就可以了，就是 DeepSeek V4.1」——
    // 这条路的候选链已收紧到只留 DeepSeek 家那一条通道（见 llm-gateway.mjs 的 routes/routeFallbackTo）。
    '    name: ' + JSON.stringify(POOL_MODEL_NAMES["pool-paid"]),
    "    contextWindow: " + POOL_CONTEXT_WINDOW,
    "    maxTokens: 384000",
    "    input: " + POOL_MODEL_INPUT,      // 稳定通道 = DeepSeek V4.1，实测能看图（见上面「看图」那段）
    "    reasoningEfforts: false",   // 同上：不声明就会被 dsh 判"不支持该档位"而整轮报错
    "  - id: pool-paid-think",
    // 第四条（2026-09-30 他定的"三档"）：**稳定模式 · 深度思考**。
    // 与 pool-paid 同链路（只走付费），差别只在**开思考** —— 网关的 routeThinking 把这条路线
    // 标成 "default"（原样透传，由上游决定）。实测上游 `deepseek-flash` 就是 DeepSeek-V4.1-Flash，
    // 其 /models 自报 `default_level: "high"`（supported: low/high/max）→ **不带参数即等于开思考**。
    // 为什么不让学生用 dsh 的档位菜单选：dsh 只知道"在用 pool"，**它不知道网关最终落到哪家上游**
    // （免费/付费、甚至中途换家）。让不知情的一侧决定思考档位是错的 —— 所以选择做成"选哪条路"。
    '    name: ' + JSON.stringify(POOL_MODEL_NAMES["pool-paid-think"]),
    "    contextWindow: " + POOL_CONTEXT_WINDOW,
    "    maxTokens: 384000",
    "    input: " + POOL_MODEL_INPUT,      // 同 pool-paid（同一条上游，只是开思考）
    // 同样必须写 false：dsh 的档位校验只认"模板块声明的档位"，
    // 开/关思考完全由网关按路线决定（见上面的注释与 llm-gateway 的 routeThinking）。
    "    reasoningEfforts: false",
    // ④ 第三条：**测试路 pool-test** —— 2026-10-18 起**不再写进学生端**（他拍板「全部撤掉」）：
    //    它唯一挂的模型 space-bunny 已被 OpenRouter 下架（endpoints 为空），撤掉通道后这条路就是空的，
    //    留在下拉框里 = 学生选了它、每次都收到一句"这条测试线路没有挂模型"。
    //    ⚠️ 只撤**学生端这一项**，网关那边的 `routes["pool-test"]/["test"]` 原样保留：
    //       哪天有新模型，在 llm-gateway 的 channels 里加一条 kind:"test" 即可，
    //       路线表和 `ensurePoolModelInput` 都不用再改。万一还有谁的 settings.yaml 里停在这一项，
    //       网关会回 503 + 人话（见 llm-gateway 的「整条链为空」那段），不会报 500。
    //    当初为什么要单开这一条（留着当历史）：space-bunny 是匿名 stealth 模型、**关不掉思考**、
    //    内容**可能被上游用于测试/模型改进** —— 所以它从来不许进默认路。
    // ⑤ 实验通道（2026-11-01 加）：**只给白名单账号**写进下拉。
    //    为什么写成"模型项"而不是"路由"：dsh 只认"选哪个模型"，而网关的 `ch:<id>` 点名就是模型名。
    //    id 里的冒号是网关的约定（见 llm-gateway 的 /^ch:([A-Za-z0-9_-]+)$/），dsh 只是原样转发。
    //    ⚠️ 权限在网关那边把关（allowUsers）：这里没列的人，即使手填 ch:gpt-luna 也调不到。
    ...extraModels.flatMap((m) => [
      "  - id: " + JSON.stringify(String(m.id)),
      '    name: ' + JSON.stringify(String(m.name ?? m.id)),
      "    contextWindow: " + (m.contextWindow ?? POOL_CONTEXT_WINDOW),
      "    maxTokens: " + (m.maxTokens ?? 384000),
      "    input: " + (m.input ?? "[text]"),
      "    reasoningEfforts: false",
    ]),
  ];
  let settings = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, "utf8") : "";
  settings = setUserProvider(settings, POOL_ROUTE, body);
  // ⚠️ ⚠️ 除非调用方明确要（setDefault: true），**绝不动 agent-default-model**。
  //    这是 2026-09-26 我踩的坑：给工作台"加一个免费池"的同时顺手把 agent-default-model 改成
  //    pool/pool —— 等于把人家正在用的默认模型换掉了。他的原话："加完免费模型之后，
  //    我的主模型跟免费模型都不能思考了"。主模型其实还能思考（会话记录里切回去那轮有 6527 字思考），
  //    真正发生的是两件事：① 他一打开工作台就落在"省钱模式"上，不再是主模型；
  //    ② 免费那几家多数**根本不返回思考过程**（智谱 glm-4-flash 就没有），落到谁身上是自动的。
  //    → 规矩："加通道"和"换默认模型"是两件事，后者必须由人要。
  //    ⚠️ 2026-10-02 他定的新口径**就是要这个默认模型**（"所有模型使用全部走平台自带的模型池"），
  //       所以现在平台起实例时默认 setDefault=true —— 这是他要的，不是又犯了一次上面那个错。
  //       自带钥匙的人（body.model.apiKey）仍然完全不接管；豁免名单里的人走 PLATFORM_LLM_POOL_EXEMPT。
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
    // ⚠️⚠️ 2026-10-04：这里**不再写 `reasoningEffort: off`**（原来写了，是 bug）。
    //    线上报错：provider "pool" model "pool" does not support reasoning effort "off"
    //    原因见 ensureReasoningEffort() 上方那段长注释：四条路线的模板块声明的是
    //    `reasoningEfforts: false`，而 dsh 的 reasoningInfo() 把 false 当成"没有 reasoning 信息"
    //    （`if (!model.reasoning) return {}`）→ info.reasoning=undefined，
    //    再撞上"我们指定了 off" → 直接抛 UNSUPPORTED_REASONING_EFFORT。
    //    **"不提供档位"和"指定一个档位"不能同时存在**，所以这里只写 provider/model 两行。
    //    关思考仍然有效：网关那层硬发 `thinking:{type:"disabled"}`（见 llm-gateway.mjs 的池子级开关），
    //    与 dsh 这个档位字段无关 —— 2026-09-27 那个"思考被打开"的问题由网关兜住，不靠这一行。
    settings = settings.replace(/\n*$/, "\n") + "agent-default-model:\n  provider: " + POOL_ROUTE + "\n  model: " + model + "\n";
  }
  writeSettings(settingsPath, settings);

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

/**
 * ── 让「不开思考」这件事**跟模式走、且不会被界面冲掉**（2026-09-27 晚，他报的）──
 *
 * 他的原话：「我自己使用省钱模式还是遇到了思考 off 那个问题，怎么回事」。
 * 查下来**方向是反的**：不是思考被关掉，是**思考被打开了** —— 他台账里付费请求 83% 都带思考
 * （158/660/1152 个 reasoning token）。
 *
 * 根因（在 dsh 源码里确认，不是猜）：平台只在**开工作台那一刻**写 `reasoningEffort: off`；
 * 而他在界面上把模式从「免费」切成「稳定」时，dsh 的 `dsh-agent-default-model` 插件用
 * `saveSelection()` 重写这一块，实现是：
 *
 *     { provider, model, ...next.reasoningEffort === undefined ? {} : { reasoningEffort } }
 *                                             ↑ 界面这次没带这个字段 → **整行被丢掉**
 *
 * 丢了这一行，dsh 就按默认档位走 → **思考全开**，而他完全看不出来。
 *
 * 修法（他选的「方案 A」）：**每次巡检都补一次**。只要这台工作台在用池子，
 * 就把 `agent-default-model` 的 `reasoningEffort` 重新写回 `off` ——
 * 这样无论他在界面里怎么切模式、怎么点模型，最多 60 秒就回到"不开思考"。
 *
 * 为什么不写在模板块的 `reasoningEfforts` 里：那是"这个模型支持哪些档位"的声明，
 * 会让 dsh 每次请求都带上思考参数发给免费通道（智谱/魔搭可能 400 → 网关当"这家不行"换一家）。
 * 而 `agent-default-model.reasoningEffort` 才是"这一次用什么档位"，且 `off` 会被 pi-ai 夹成
 * `undefined`（`clampedReasoning === "off" ? undefined : ...`）→ **上游一个多余参数都收不到**。
 *
 * @param {string} dshHome
 * @param {string} [effort] 要补的档位，默认 off
 * @returns {{changed:boolean, model:string|null, from:string|null}}
 *   changed=true 表示这次真的改了文件（日志/自检据此判断有没有"被界面冲掉又补回来"）
 */
export function ensureReasoningEffort(dshHome, effort = "off") {
  const settingsPath = path.join(dshHome, SETTINGS);
  let t;
  try { t = fs.readFileSync(settingsPath, "utf8"); } catch { return { changed: false, model: null, from: null }; }
  // 只认池子这条路：学生自带的模型/别家的路线一律不碰（那是他自己选的档位，我们不该覆盖）
  const m = t.match(/^(agent-default-model:\n)(\s+provider:\s*(\S+)\n)(\s+model:\s*(\S+)\n)(\s+reasoningEffort:\s*(\S+)\n)?/m);
  if (!m) return { changed: false, model: null, from: null };
  const [, head, provLine, provider, modelLine, model, effLine, cur] = m;
  if (provider !== POOL_ROUTE) return { changed: false, model, from: cur ?? null };
  // ⚠️⚠️ 2026-10-04 改：这一行**必须不存在**，不能写 "off"。
  //   线上报错：provider "pool" model "pool" does not support reasoning effort "off"
  //   完整链条（每一环都在 dsh 源码里核对过）：
  //     ① 我们写 `agent-default-model.reasoningEffort: off`；
  //     ② 而四条路线的模板块声明的是 `reasoningEfforts: false`（"不由我提供档位选择"）；
  //     ③ dsh 内部 resolveModelReasoning：`efforts === false → { reasoning: false }`；
  //     ④ 但 reasoningInfo() 的写法是 `if (!model.reasoning) return {}` ——
  //        **false 被当成"没有 reasoning 信息"**，于是 info.reasoning 成了 undefined；
  //     ⑤ resolveCallWithInfo：`reasoning === undefined && requested(=off) !== undefined`
  //        → **直接抛 UNSUPPORTED_REASONING_EFFORT**。
  //   也就是说：**"不提供档位"和"指定一个档位"是自相矛盾的**，两行放在一起必炸。
  //   删掉这一行之后 `requested === undefined` → 第 ⑤ 步的第一个条件不成立 → 不报错；
  //   而"真正关思考"本来就不靠它 —— 网关那层硬发 `thinking:{type:"disabled"}`（见 llm-gateway.mjs）。
  //
  //   为什么不再写 off（原来那个思路错在哪）：
  //     原注释说"off 会被 pi-ai 夹成 undefined → 上游收不到多余参数"—— 那是**在没有这个 bug 的前提下**
  //     成立；实际上它正是把这个请求送进 ⑤ 的那一脚。既然网关已经硬关思考，这里就不该再表态。
  //
  //   为什么仍然要"每次巡检都跑"（而不是删完就撤）：
  //     界面切模式时 dsh 的 saveSelection() 会把界面当前的档位**写回来**（实现是
  //     `...next.reasoningEffort === undefined ? {} : { reasoningEffort }`），
  //     学生一点"深度思考"之类的档位，这行就又出现了 → 又炸。所以巡检改的是**方向**：
  //     以前"确保它是 off"，现在"确保它不存在"。
  if (!effLine) return { changed: false, model, from: cur ?? null };   // 已经没有这一行，正是我们要的
  // 删掉整行（连同它前面的缩进/换行一起吃掉，别留下空行让 YAML 解析出问题）
  const next = head + provLine + modelLine;
  writeSettings(settingsPath, t.replace(m[0], next));
  return { changed: true, model, from: cur ?? null };
}


/** 池子写进 settings.yaml 的四条路线（`ensurePoolModelInput` 只认这几个 id）*/
export const POOL_MODEL_IDS = ["pool", "pool-paid", "pool-paid-think", "pool-test"];

/**
 * 工作台下拉里这三条路线**显示什么名字**（2026-11-01 他要求「展示具体模型名」）。
 * 为什么要有这个常量 + 下面的 ensurePoolModelNames：
 *   `applyPoolModel` 只在**开工作台那一刻**写名字，早就开着的工作台文件里还是旧名字。
 *   以前下拉只写「免费模式」「稳定模式」，学生看不出实际是哪个模型在答；
 *   现在把模型名写进路线的 name 里，并让每分钟巡检补一次 —— 下次重开就是新的。
 * ⚠️ 名字必须和**实际行为**一致：pool 先用 Agnes、扛不住落魔搭，所以两个名字都要出现；
 *    只写「Agnes」就是骗人（魔搭答的时候他以为在用 Agnes）。
 */
export const POOL_MODEL_NAMES = {
  pool: "免费模式 · Agnes 3.0 Flash（魔搭兜底）",
  "pool-paid": "稳定模式 · DeepSeek V4.1 Flash（每天有额度）",
  "pool-paid-think": "稳定模式 · 深度思考（DeepSeek V4.1 Flash）",
};

/**
 * 把已经开着的工作台的路线名补成 POOL_MODEL_NAMES（和 ensurePoolModelInput 同一个套路）。
 * 只改 `   pool:` 块里那三条路线的 `name:` 行，学生自带的模型一律不碰。
 * @returns {{changed:boolean, fixed:string[]}}
 */
export function ensurePoolModelNames(dshHome, names = POOL_MODEL_NAMES) {
  const settingsPath = path.join(dshHome, SETTINGS);
  let t;
  try { t = fs.readFileSync(settingsPath, "utf8"); } catch { return { changed: false, fixed: [] }; }
  const lines = t.split("\n");
  const poolIdx = lines.findIndex((l) => /^ {4}pool:\s*(#.*)?$/.test(l));
  if (poolIdx < 0) return { changed: false, fixed: [] };
  let end = poolIdx + 1;
  while (end < lines.length && /^ {5,}\S/.test(lines[end])) end++;

  const fixed = [];
  let cur = null;
  for (let i = poolIdx + 1; i < end; i++) {
    const idm = /^\s*-\s*id:\s*"?([A-Za-z0-9_-]+)"?\s*$/.exec(lines[i]);
    if (idm) { cur = idm[1]; continue; }
    if (!cur || !names[cur]) continue;
    const nm = /^(\s+)name:\s*(.+?)\s*$/.exec(lines[i]);
    if (!nm) continue;
    const want = "name: " + JSON.stringify(names[cur]);
    if (nm[1] + want === lines[i]) continue;
    lines[i] = nm[1] + want;
    fixed.push(cur);
  }
  if (!fixed.length) return { changed: false, fixed: [] };
  writeSettings(settingsPath, lines.join("\n"));
  return { changed: true, fixed };
}

/**
 * ── 让「池子路线能看图」这件事**对已经在跑的工作台也生效**（2026-10-03 加）──
 *
 * 为什么光改 `applyPoolModel` 不够：那个函数**只在开工作台那一刻**跑一次，`input:` 是
 * 那一刻写进 `settings.yaml` 的。而 dsh **在启动时把配置读进内存** —— 之后再改文件，
 * 正在跑的那个进程不认。于是：
 *   · 新开的工作台  → 看得见图（文件里是新值，启动时读到了）；
 *   · 早就开着的工作台 → 还是旧的 `[text]`，学生会看到「当前模型不支持图片，请切换支持图片的模型」。
 * 而**他不会想到"要重启一下工作台"** —— 他只会觉得"这功能没做"。
 * 所以：每分钟的巡检补一次，最多 60 秒自愈。这和 `ensureReasoningEffort` 是同一个套路，
 * 同一个理由（"界面/进程手里的旧值 vs 文件里的新值"），只是这次被冲掉的不是档位而是输入模态。
 *
 * ⚠️ 光有它还不够：**dsh 进程内存里还是旧值**，所以文件补了、进程仍然可能拒图。
 *    真正让"已经开着的工作台"当场生效，靠的是重启工作台 —— 那时 `applyPoolModel` 会写新文件、
 *    dsh 启动时读到。这个函数的意义是**让文件不至于一直停在旧值**（不补的话，学生下次重开
 *    还是旧的，因为重开走的是已有的 settings.yaml，seedConfig 不覆盖它）。
 *    换句话说：它保证"下一次重开一定对"，顺便让"文件内容"和"代码认知"不再互相打架。
 *
 * 只认 `   pool:` 这个 provider 块里、id 是池子四条路线的那几个模型 —— 学生自带的模型
 * （`modelLines()` 写的那种）一律不碰，那是他自己的声明。
 *
 * @param {string} dshHome
 * @param {string} [want] 要补成的值，默认与 applyPoolModel 共用 POOL_MODEL_INPUT
 * @returns {{changed:boolean, fixed:string[], found:string[]}}
 *   changed=true 表示这次真改了文件（日志据此判断"有老工作台被补上"）
 */
export function ensurePoolModelInput(dshHome, want = POOL_MODEL_INPUT) {
  const settingsPath = path.join(dshHome, SETTINGS);
  let t;
  try { t = fs.readFileSync(settingsPath, "utf8"); } catch { return { changed: false, fixed: [], found: [] }; }
  const lines = t.split("\n");
  // `    pool:` —— providers 下面、缩进 4 空格的那个块（applyPoolModel 就是这么写的）
  const poolIdx = lines.findIndex((l) => /^ {4}pool:\s*(#.*)?$/.test(l));
  if (poolIdx < 0) return { changed: false, fixed: [], found: [] };
  // 块的结束：第一行不再缩进 5+ 空格（模板块内最浅是 8 空格，字段是 10）
  let end = poolIdx + 1;
  while (end < lines.length && /^ {5,}\S/.test(lines[end])) end++;

  const fixed = [];
  const found = [];
  let cur = null;
  for (let i = poolIdx + 1; i < end; i++) {
    const idm = /^\s*-\s*id:\s*"?([A-Za-z0-9_-]+)"?\s*$/.exec(lines[i]);
    if (idm) { cur = idm[1]; continue; }
    if (!cur || !POOL_MODEL_IDS.includes(cur)) continue;
    const inm = /^(\s+)input:\s*(.+?)\s*(#.*)?$/.exec(lines[i]);
    if (!inm) continue;
    const [, indent, val, trail] = inm;
    found.push(cur);
    if (val.trim() === want) continue;
    lines[i] = indent + "input: " + want + (trail ? "  " + trail : "");
    fixed.push(cur);
  }
  if (!fixed.length) return { changed: false, fixed: [], found };
  writeSettings(settingsPath, lines.join("\n"));
  return { changed: true, fixed, found };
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
