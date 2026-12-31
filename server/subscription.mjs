import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { allUsersWithUsage, readUserLedger } from "./usage-stats.mjs";

const goat = "https://api.commandcode.ai/provider/v1";
const slots = {
  goat: ["Command Code · GOAT", goat, "POOL_GOAT_KEY"],
  relay: ["Ideastead · 中转站 API", "", "POOL_RELAY_KEY"],
  agnes: ["Agnes", "https://api.agnes-ai.cn/v1"],
  modelscope: ["ModelScope", "https://api-inference.modelscope.cn/v1"],
  zhipu: ["智谱", "https://open.bigmodel.cn/api/paas/v4"],
  openrouter: ["OpenRouter", "https://openrouter.ai/api/v1"],
  nvidia: ["NVIDIA", "https://integrate.api.nvidia.com/v1"],
  deepseek: ["DeepSeek", "https://api.deepseek.com"],
  gemini: ["Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"],
  groq: ["Groq", "https://api.groq.com/openai/v1"],
  cerebras: ["Cerebras", "https://api.cerebras.ai/v1"],
  siliconflow: ["SiliconFlow", "https://api.siliconflow.cn/v1"],
  "gpt-luna": ["OpenAI · 现有中转", "https://groq-gemini-relay.val.run/openai/v1"],
};
const file = (root, name) => path.join(root, "data", "subscriptions", name);
const initial = () => ({
  revision: 0,
  channels: Object.entries(slots).map(([id, [name, base]], i) => ({
    id,
    name,
    base,
    enabled: false,
    priority: i + 1,
    weight: 1,
    fee: null,
  })),
  maps: [],
  limits: [],
});
function check(ok, msg = "配置格式错误") {
  if (!ok) throw Object.assign(new Error(msg), { status: 400 });
}
function number(n, max = 1e9, int = false) {
  check(Number.isFinite(n) && n >= 0 && n <= max && (!int || Number.isInteger(n)), "请输入范围内的非负数");
  return n;
}
const cap = (n, int = false) => (n === null ? null : number(n, int ? 1e12 : 1e7, int));
export const ORBIT_PREFIX = "orbit:";
const orbitId = (s) => typeof s === "string" && s.startsWith(ORBIT_PREFIX);
function model(s) {
  check(typeof s === "string" && /^[\w./:~-]{1,160}$/.test(s), "模型 ID 只接受英文、数字及 _ . / : ~ -");
  return s;
}
function unique(items, key) {
  check(new Set(items.map(key)).size === items.length, "存在重复映射或同范围、同周期的重复额度");
}
export function validate(input, users) {
  const { channels, maps, limits } = input || {};
  check(
    [channels, maps, limits].every((a) => Array.isArray(a) && a.length <= 1000) && channels.length === Object.keys(slots).length,
  );
  const cfg = initial();
  cfg.channels = cfg.channels.map((old) => {
    const c = channels.find((x) => x.id === old.id);
    check(c && typeof c.enabled === "boolean" && typeof c.base === "string");
    const base = c.base.trim().replace(/\/+$/, "");
    check(
      old.id !== "relay"
        ? base === old.base
        : (!base && !c.enabled) || /^https:\/\/[a-z\d.-]+(?::\d{1,5})?(?:\/[a-z\d_.-]+)*$/i.test(base),
      "请填写 HTTPS 接口根地址，不含密钥、参数或尾部 chat/completions",
    );
    check(c.weight > 0, "权重必须大于 0");
    return {
      ...old,
      base,
      enabled: c.enabled,
      priority: number(c.priority, 999, true),
      weight: number(c.weight, 1000, true),
      fee: cap(c.fee),
    };
  });
  cfg.maps = maps.map((m) => {
    check(Object.hasOwn(slots, m.channel));
    const id = model(m.model), upstream = model(m.upstream);
    const allowUsers = m.allowUsers ?? [];
    check(orbitId(id) && id.length > ORBIT_PREFIX.length, "平台模型 ID 必须以 orbit: 开头");
    check(Array.isArray(allowUsers) && allowUsers.length <= users.length && allowUsers.every((u) => users.includes(u)), "授权成员不存在");
    check([undefined, "max_tokens", "max_completion_tokens"].includes(m.maxField), "输出上限参数不支持");
    return {
      channel: m.channel,
      model: id,
      upstream,
      allowUsers: [...new Set(allowUsers)],
      input: m.input === null ? null : number(m.input, 1e5),
      cache: m.cache === null ? null : number(m.cache, 1e5),
      output: m.output === null ? null : number(m.output, 1e5),
      maxField: m.maxField ?? "max_tokens",
    };
  });
  unique(cfg.maps, (m) => [m.channel, m.model].join("|"));
  for (const m of cfg.maps)
    check(
      !cfg.maps.some((x) => x.channel === m.channel && x.upstream === m.upstream && x.model !== m.model),
      "同一上游模型请使用唯一的平台 ID，避免拆分额度",
    );
  cfg.limits = limits.map((l) => {
    check(l.user === "*" || users.includes(l.user), "成员不存在");
    check(["day", "week", "month", "5h"].includes(l.period));
    check(l.user !== "*" || l.tokens !== null || l.usd !== null, "全员规则至少配置一项额度；双空仅用于明确指定的账号");
    return {
      user: l.user,
      model: l.model === "*" ? "*" : model(l.model),
      period: l.period,
      tokens: cap(l.tokens, true),
      usd: cap(l.usd),
    };
  });
  unique(cfg.limits, (l) => JSON.stringify([l.user, l.model, l.period]));
  return cfg;
}
const flash = "orbit:deepseek/deepseek-v4.1-flash";
const trialStart = Symbol("flashTrialStart");
const trialActive = (cfg, now = Date.now()) => Number.isSafeInteger(cfg[trialStart]) &&
  now >= cfg[trialStart] && now < cfg[trialStart] + 7 * 86400000;
const trialMap = (cfg, m) => trialActive(cfg) && m.channel === "goat" && m.model === flash && m.upstream === flash.slice(6);
const granted = (cfg, m, user) => m.allowUsers?.includes(user) || trialMap(cfg, m);

export function config(root) {
  const p = file(root, "config.json");
  const old = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : initial();
  const channels = initial().channels.map((c) => old.channels.find((x) => x.id === c.id) ?? c);
  const base = process.env.POOL_RELAY_BASE;
  const relay = channels.find((x) => x.id === "relay");
  if (!relay.base && base && /^https:\/\/[a-z\d.-]+(?::\d{1,5})?(?:\/[a-z\d_.-]+)*$/i.test(base)) relay.base = base;
  const cfg = { ...old, channels };
  // 临时授权独立于管理员的长期配置，保存设置不会把试用名单固化。
  try {
    const { startMs } = JSON.parse(fs.readFileSync(file(root, "flash-trial.json"), "utf8"));
    if (Number.isSafeInteger(startMs)) Object.defineProperty(cfg, trialStart, { value: startMs });
  } catch (e) { if (e.code !== "ENOENT") console.warn("Flash 试用配置无效，未开启试用"); }
  return cfg;
}
export function save(root, input, users, actor) {
  const old = config(root),
    next = validate(input, users);
  if (input.revision !== old.revision)
    throw Object.assign(new Error("配置已被更新，请刷新后重试"), { status: 409 });
  Object.assign(next, { revision: old.revision + 1, actor, updated: Date.now() });
  const p = file(root, "config.json"),
    tmp = p + "." + randomUUID();
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}
const H = 3600000,
  D = 24 * H;
export const date = (t) => new Date(t + 8 * H).toISOString().slice(0, 10);
export function start(t, period) {
  const d = new Date(t + 8 * H),
    mid = Date.parse(date(t) + "T00:00:00+08:00");
  return period === "5h"
    ? t - 5 * H
    : period === "month"
      ? mid - (d.getUTCDate() - 1) * D
      : period === "week"
        ? mid - ((d.getUTCDay() + 6) % 7) * D
        : mid;
}
// 每个成员独立计数。个人同周期、同模型的规则替换默认值，其他周期和总额继续叠加。
export function budgets(cfg, user, rows, now = Date.now()) {
  const rules = new Map();
  for (const who of ["*", user])
    for (const r of cfg.limits) if (r.user === who) rules.set(r.period + "|" + r.model, r);
  if (trialActive(cfg, now)) {
    for (const [period, tokens] of [["day", 200000000], ["week", 300000000]]) {
      const k = period + "|" + flash;
      const prior = rules.get(k);
      rules.set(k, { user, model: flash, period, tokens: Math.min(prior?.tokens ?? tokens, tokens), usd: prior?.usd ?? null });
    }
  }
  return [...rules.values()].map((r) => {
    const from = start(now, r.period),
      used = rows.filter(
        (x) =>
          x.user === user &&
          (r.model === "*" || x.model === r.model) &&
          ((x.pending && now - x.at < 120000) || x.at >= from) &&
          x.at <= now,
      );
    const reset =
      r.period === "5h"
        ? used.length
          ? Math.min(...used.map((x) => x.at)) + 5 * H
          : null
        : r.period === "month"
          ? start(from + 32 * D, "month")
          : from + (r.period === "week" ? 7 : 1) * D;
    return {
      ...r,
      user,
      reset,
      spent: used.reduce((s, x) => s + x.units, 0) / 1e9,
      used: used.reduce((s, x) => s + x.tokens, 0),
    };
  });
}
function ledger(root) {
  const p = file(root, "events.jsonl"),
    rows = new Map();
  if (fs.existsSync(p))
    for (const line of fs.readFileSync(p, "utf8").split("\n"))
      if (line) {
        const x = JSON.parse(line);
        rows.set(x.id, x);
      }
  return [...rows.values()];
}
function record(root, row) {
  fs.appendFileSync(file(root, "events.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
}
const cost = (m, input, cache, out) =>
  Math.ceil(1000 * ((input - cache) * m.input + cache * m.cache + out * m.output));
const priced = (m) => [m.input, m.cache, m.output].every(Number.isFinite);
function accessFor(c, env, upstream) {
  if (!c || !Object.hasOwn(slots, c.id)) return;
  if (c.id === "relay") return c.base && env.POOL_RELAY_BASE === c.base && env.POOL_RELAY_KEY ? { key: env.POOL_RELAY_KEY } : undefined;
  if (c.base !== slots[c.id][1]) return;
  if (c.id === "goat" && env.POOL_GOAT_KEY) return { key: env.POOL_GOAT_KEY };
  return upstream?.(c, env);
}
const canUse = (access, user) => access && (!access.users || access.users.includes(user));
const modelRules = (cfg, user, alias) => (alias === flash && trialActive(cfg)) || cfg.limits.some((r) =>
  (r.user === "*" || r.user === user) && (r.model === "*" || r.model === alias));
export function visibleModels(cfg, user, env = process.env, upstream) {
  const channels = new Map(cfg.channels.filter((c) => c.enabled).map((c) => [c.id, accessFor(c, env, upstream)]));
  return [...new Set(cfg.maps.filter((m) =>
    granted(cfg, m, user) && priced(m) && channels.get(m.channel) && (canUse(channels.get(m.channel), user) || trialMap(cfg, m)) && modelRules(cfg, user, m.model),
  ).map((m) => m.model))].sort();
}
export async function discoverModels(cfg, env = process.env, send = fetch, upstream) {
  return Promise.all(cfg.channels.map(async (c) => {
    const access = accessFor(c, env, upstream);
    if (!access) return { channel: c.id, status: "not-configured", models: [] };
    try {
      const r = await send(c.base + "/models", {
        redirect: "error", signal: AbortSignal.timeout(12000), headers: { ...access.headers, Authorization: "Bearer " + access.key },
      });
      if (!r.ok) return { channel: c.id, status: r.status, models: [] };
      const payload = await r.json();
      check(Array.isArray(payload.data));
      const models = [...new Set(payload.data.map((x) => x?.id).filter((id) =>
        typeof id === "string" && /^[\w./:~-]{1,140}$/.test(id)))].sort();
      return { channel: c.id, status: 200, models, omitted: payload.data.length - models.length };
    } catch {
      return { channel: c.id, status: "unavailable", models: [] };
    }
  }));
}
const over = (b, t, u) =>
  (b.tokens !== null && (b.used >= b.tokens || b.used + t > b.tokens)) ||
  (b.usd !== null && (b.spent >= b.usd || Math.round(b.spent * 1e9) + u > Math.round(b.usd * 1e9)));
export function plan(
  cfg,
  rows,
  { user, model: alias, input, output },
  now = Date.now(),
  random = Math.random,
) {
  model(alias);
  number(input, 1e7, true);
  number(output, 1e7, true);
  check(input > 0 && output > 0, "请提供输入上界与最大输出");
  if (!cfg.maps.some((m) => m.model === alias && granted(cfg, m, user))) return { allowed: [], status: 403 };
  if (!modelRules(cfg, user, alias)) return { allowed: [], status: 503 };
  const rules = budgets(cfg, user, rows, now).filter((r) => r.model === "*" || r.model === alias);
  const choices = cfg.maps
    .filter((m) => m.model === alias && granted(cfg, m, user) && priced(m))
    .map((m) => ({ m, c: cfg.channels.find((c) => c.id === m.channel) }))
    .filter((x) => x.c?.enabled);
  const allowed = choices
    .map(({ m, c }) => ({
      m,
      c,
      units: cost(m, input, m.cache > m.input ? input : 0, output),
      rank: -Math.log(1 - random()) / c.weight,
    }))
    .filter((x) => !rules.some((r) => over(r, input + output, x.units)))
    .sort((a, b) => a.c.priority - b.c.priority || a.rank - b.rank);
  return { allowed, status: allowed.length ? 200 : choices.length ? 429 : 503 };
}
// input 必须是服务端估计值，不信任客户端自报。
// 单进程同步预占后才 await；中断或 usage 缺失时保留预占，不把未知费用当零。
async function readEvents(response, model, onChunk) {
  let rest = "",
    usage,
    done = false;
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    rest += text;
    check(rest.length < 4 * 1024 * 1024);
    const lines = rest.split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        done = true;
        break;
      }
      const event = JSON.parse(data);
      check(!event.error);
      if (event.usage) usage = event.usage;
      await onChunk({ ...event, model });
    }
    if (done) break;
  }
  check(done && usage);
  return { usage };
}
export async function dispatch(root, request, body, { send = fetch, env = process.env, onChunk, upstream } = {}) {
  const cfg = config(root),
    { user, model, input, output } = request;
  check(
    Array.isArray(body.messages) && (!body.stream || typeof onChunk === "function"),
    "流式对话需要分片接收器",
  );
  const { allowed, status } = plan(cfg, ledger(root), request);
  if (status !== 200) return { status };
  for (const { m, c, units } of allowed) {
    const access = accessFor(c, env, upstream);
    // 中转地址必须与运维侧独立绑定的地址完全匹配，避免编辑地址时把旧钥匙送到别处。
    if (!access || !granted(cfg, m, user) || (!canUse(access, user) && !trialMap(cfg, m))) continue;
    const sessionHeaders = {};
    if (c.id === "goat" && (m.model === flash || m.upstream.endsWith(":free"))) {
      const first = body.messages.find(x => x.role === "user");
      const conversation = request.sessionId || body.conversation_id || first || randomUUID();
      sessionHeaders["CommandCode-Session-Id"] = createHash("sha256").update(JSON.stringify([user, conversation])).digest("hex");
    }
    const at = Date.now(),
      row = {
        id: randomUUID(),
        at,
        user,
        model,
        channel: c.id,
        units,
        tokens: input + output,
        pending: true,
      };
    record(root, row);
    try {
      const res = await send(c.base + "/chat/completions", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(90000),
        headers: { ...access.headers, ...sessionHeaders, Authorization: "Bearer " + access.key, "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: body.messages,
          model: m.upstream,
          [m.maxField ?? "max_tokens"]: output,
          tools: body.tools,
          tool_choice: body.tool_choice,
          reasoning_effort: body.reasoning_effort,
          temperature: body.temperature,
          response_format: body.response_format,
          n: 1,
          stream: !!body.stream,
          stream_options: body.stream ? { include_usage: true } : undefined,
        }),
      });
      const end = { ...row, ms: Date.now() - at, status: res.status, pending: false };
      if (!res.ok) {
        record(root, { ...end, tokens: 0, units: 0 });
        if (res.status === 429 || res.status >= 500) continue;
        return { status: res.status };
      }
      const result = body.stream ? await readEvents(res, model, onChunk) : await res.json();
      end.ms = Date.now() - at;
      const u = result.usage,
        missHit = u.prompt_tokens,
        hit = u.prompt_tokens_details?.cached_tokens ?? 0,
        out = u.completion_tokens;
      for (const v of [missHit, hit, out]) number(v, 1e8, true);
      check(hit <= missHit);
      record(root, {
        ...end,
        hit,
        miss: missHit - hit,
        out,
        tokens: missHit + out,
        units: cost(m, missHit, hit, out),
      });
      return { status: 200, result: { ...result, model } };
    } catch {
      // 不重复发送可能已计费的请求。按上界暂记，沿用本周期的正常重置边界。
      record(root, { ...row, status: 502, ms: Date.now() - at, pending: false, estimated: true });
      return { status: 502, estimated: true };
    }
  }
  return { status: 503 };
}
export function report(root, me, days, users, now = Date.now(), upstream) {
  const admin = me.role === "admin",
    cfg = config(root),
    from = start(now, "day") - (days - 1) * D;
  const dates = Array.from({ length: days + 2 }, (_, i) => date(from + (i - 1) * D));
  const entries = ledger(root).filter((r) => admin || r.user === me.username);
  const rows = [];
  function push(r, who, fresh = false) {
    if (!r || !Number.isFinite(r.at) || r.at < from || r.at > now || (!admin && who !== me.username))
      return;
    const { at, hit = 0, miss = 0, out = 0, status, ms } = r;
    rows.push({
      at,
      day: date(at),
      user: who,
      model: r.model || r.asked || r.kind || "未标注",
      channel: admin ? r.channel || "未标注" : undefined,
      hit,
      miss,
      out,
      status,
      ms,
      tokens: r.tokens ?? +hit + +miss + +out,
      usd: fresh ? r.units / 1e9 : Number.isFinite(r.cost) ? r.cost : null,
      pending: !!r.pending,
      source: fresh ? (r.estimated ? "上界暂计" : "聚合") : "历史",
    });
  }
  for (const u of admin ? allUsersWithUsage(root) : new Set([me.username, "__platform__"]))
    for (const r of readUserLedger(root, u, dates)) push(r, r?.caller || u);
  for (const r of entries) push(r, r.user, true);
  const members = admin ? users : [me.username];
  return {
    admin,
    me: me.username,
    now,
    days,
    rows: rows.sort((a, b) => b.at - a.at),
    members,
    budgets: members.flatMap((u) => budgets(cfg, u, entries, now)),
    config: admin ? cfg : undefined,
    ready: admin
      ? cfg.channels.map(
          (c) =>
            !!accessFor(c, process.env, upstream),
        )
      : undefined,
  };
}
export async function subscriptionApi(root, req, res, url, me, { json, readBody, users, upstream }) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      const days = Number(url.searchParams.get("days") || 14);
      check([7, 14, 30, 90].includes(days));
      return json(res, 200, report(root, me, days, me.role === "admin" ? users() : [], Date.now(), upstream));
    }
    if (me.role !== "admin") return json(res, 403, { error: "仅管理员可配置" });
    check(
      req.method === "POST" &&
        req.headers["content-type"]?.split(";")[0] === "application/json" &&
        (!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin"),
      "请从本站提交",
    );
    const data = JSON.parse(await readBody(req));
    if (url.searchParams.has("discover")) {
      const { channels } = validate({ channels: data.channels, maps: [], limits: [] }, []);
      return json(res, 200, { upstreams: await discoverModels({ channels }, process.env, fetch, upstream) });
    }
    if (url.searchParams.has("simulate")) {
      check(users().includes(data.user));
      const cfg = validate(data.config, users());
      const p = plan(cfg, ledger(root), data);
      return json(res, 200, {
        status: p.status,
        route: p.allowed.map((x) => ({ channel: x.c.name, usd: x.units / 1e9 })),
      });
    }
    return json(res, 200, save(root, data, users(), me.username));
  } catch (e) {
    return json(res, e.status || 500, {
      error: e.status ? e.message : "无法读写聚合数据，请检查配置和账本",
    });
  }
}
