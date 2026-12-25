import fs from "node:fs";
import path from "node:path";

const FILE = "provider-catalog.json";
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,199}$/;
const KINDS = new Set(["free", "paid", "api", "luna", "test"]);

export function providerCatalogFile(root) {
  return path.join(root, "data", "platform", FILE);
}

function cleanText(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function normalizeModel(model) {
  if (!model || typeof model !== "object" || Array.isArray(model)) throw new Error("model 必须是对象");
  const id = cleanText(model.id);
  if (!MODEL.test(id)) throw new Error("model.id 不合法");
  const out = {
    id,
    name: cleanText(model.name, id),
    free: model.free === undefined ? false : bool(model.free, "model.free"),
    vision: model.vision === undefined ? false : bool(model.vision, "model.vision"),
    tools: model.tools === undefined ? false : bool(model.tools, "model.tools"),
    thinking: model.thinking === undefined ? false : bool(model.thinking, "model.thinking"),
    contextWindow: Number.isFinite(Number(model.contextWindow)) ? Number(model.contextWindow) : undefined,
    maxOutputTokens: Number.isFinite(Number(model.maxOutputTokens)) ? Number(model.maxOutputTokens) : undefined,
    enabled: model.enabled === undefined ? true : bool(model.enabled, "model.enabled"),
  };
  if (model.contextWindow !== undefined) { const n = Number(model.contextWindow); if (!Number.isSafeInteger(n) || n < 1) throw new Error("contextWindow 不合法"); out.contextWindow = n; }
  if (model.maxOutputTokens !== undefined) { const n = Number(model.maxOutputTokens); if (!Number.isSafeInteger(n) || n < 1) throw new Error("maxOutputTokens 不合法"); out.maxOutputTokens = n; }
  if (model.price !== undefined) { if (!model.price || typeof model.price !== "object" || Array.isArray(model.price)) throw new Error("price 不合法"); const input = Number(model.price.input); const output = Number(model.price.output); if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) throw new Error("price 不合法"); out.price = { input, output }; }
  if (model.route !== undefined) { out.route = cleanText(model.route); if (!ID.test(out.route)) throw new Error("model.route 不合法"); }
  if (model.routeKinds !== undefined) { if (!Array.isArray(model.routeKinds)) throw new Error("routeKinds 必须是数组"); out.routeKinds = [...new Set(model.routeKinds.map((x) => cleanText(x)))]; if (!out.routeKinds.length || out.routeKinds.some(x => !KINDS.has(x))) throw new Error("routeKinds 不合法"); }
  return out;
}

function bool(value, field) { if (typeof value !== "boolean") throw new Error(field + " 必须是布尔值"); return value; }

export function normalizeCatalog(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || input.version !== 1 || !Array.isArray(input.providers)) throw new Error("目录必须是 {version:1,providers,routes}");
  const providers = input.providers;
  if (providers.length > 300) throw new Error("provider 数量不能超过 300");
  const seen = new Set();
  const channelIds = new Set();
  const out = { version: 1, providers: [], routes: {} };
  for (const provider of providers) {
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) throw new Error("provider 必须是对象");
    const id = cleanText(provider.id);
    if (!ID.test(id) || seen.has(id)) throw new Error("provider.id 重复或不合法：" + id);
    seen.add(id);
    if (!Array.isArray(provider.models)) throw new Error("provider.models 必须是数组");
    const models = provider.models.map(normalizeModel);
    if (models.length > 500) throw new Error("单个 provider 的模型不能超过 500 个");
    for (const model of models) {
      const channelId = id + "-" + model.id;
      if (channelId.length > 321 || channelIds.has(channelId)) throw new Error("channel id 过长或重复：" + channelId);
      channelIds.add(channelId);
    }
    const url = new URL(cleanText(provider.baseURL));
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw Error("baseURL 必须是无凭据的 HTTPS 地址");
    if (provider.apiKeyEnv && !/^[A-Z][A-Z0-9_]*_KEY$/.test(provider.apiKeyEnv)) throw Error("请填写密钥环境变量名，不要填写密钥");
    if (provider.keyId && !ID.test(provider.keyId)) throw Error("keyId 不合法");
    out.providers.push({
      id,
      name: cleanText(provider.name, id),
      baseURL: cleanText(provider.baseURL),
      apiKeyEnv: cleanText(provider.apiKeyEnv),
      keyId: cleanText(provider.keyId),
      models,
    });
  }
  if (input.routes !== undefined && (!input.routes || typeof input.routes !== "object" || Array.isArray(input.routes))) throw new Error("routes 必须是对象");
  if (input.routes) {
    for (const [name, value] of Object.entries(input.routes)) {
      if (!ID.test(name) || /^(ch|orbit):/.test(name) || !Array.isArray(value?.kinds) || !value.kinds.length) throw new Error("route 配置不合法：" + name);
      const kinds = [...new Set(value.kinds.map((x) => cleanText(x)))];
      if (!kinds.length || kinds.some(x => !KINDS.has(x))) throw new Error("route kind 不合法：" + name);
      out.routes[name] = { kinds, freeOnly: value.freeOnly === undefined ? false : bool(value.freeOnly, "freeOnly"), thinking: value.thinking || undefined,
        fallbackTo: Array.isArray(value.fallbackTo) ? value.fallbackTo.map((x) => cleanText(x)).filter(Boolean) : undefined };
    }
  }
  for (const provider of out.providers) for (const model of provider.models) if (model.route && !Object.hasOwn(out.routes, model.route)) throw new Error("model.route 未声明：" + model.route);
  return out;
}

export function loadCatalog(root) {
  const file = providerCatalogFile(root);
  try { return normalizeCatalog(JSON.parse(fs.readFileSync(file, "utf8"))); }
  catch (e) { if (e?.code === "ENOENT") return { version: 1, providers: [], routes: {} }; console.warn("[provider-catalog] 目录读取失败：" + String(e.message ?? e)); throw Error("提供商目录配置无效，请管理员检查"); }
}

export function saveCatalog(root, input) {
  const catalog = normalizeCatalog(input);
  const file = providerCatalogFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return catalog;
}

export function catalogChannels(catalog) {
  const out = [];
  for (const provider of catalog.providers) for (const model of provider.models) {
    const id = provider.id + "-" + model.id;
    out.push({ id, providerId: provider.id, model: model.id, label: provider.name + " · " + model.name,
      baseURL: provider.baseURL || undefined, apiKeyEnv: provider.apiKeyEnv || undefined, keyId: provider.keyId || undefined,
      enabled: model.enabled !== false, kind: model.free ? "free" : "paid", vision: model.vision === true,
      tools: model.tools === true, thinking: model.thinking ? "default" : "off", maxPromptTokens: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens, price: model.price, freeOnly: model.free === true, catalog: true,
      freeOnlyRoute: model.enabled && model.route && model.free ? model.route : undefined });
  }
  return out;
}

export function catalogRoutes(catalog) {
  const routes = {}, freeOnlyRoutes = [], routeThinking = {}, routeFallbackTo = {};
  for (const [name, value] of Object.entries(catalog.routes || {})) {
    routes[name] = value.kinds.slice();
    if (value.freeOnly) freeOnlyRoutes.push(name);
    if (value.thinking) routeThinking[name] = value.thinking;
    if (value.fallbackTo) routeFallbackTo[name] = value.fallbackTo.slice();
  }
  for (const provider of catalog.providers || []) for (const model of provider.models || []) if (model.route && model.enabled) {
    const declared = catalog.routes[model.route];
    const kinds = model.routeKinds?.length ? model.routeKinds.slice() : declared.kinds.slice();
    routes[model.route] = [...new Set([...(routes[model.route] || []), ...kinds])];
    if (model.free || declared.freeOnly) freeOnlyRoutes.push(model.route);
  }
  return { routes, freeOnlyRoutes, routeThinking, routeFallbackTo };
}

export function publicCatalog(root) {
  const catalog = loadCatalog(root);
  return { version: 1, providers: catalog.providers.map((p) => ({ ...p, apiKeyEnv: p.apiKeyEnv || null, keyId: p.keyId || null })), routes: catalog.routes };
}
