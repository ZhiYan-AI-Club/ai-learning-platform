/**
 * 「额度管理」—— 管理员在管理页给**别人**调额度的那一份数据。
 *
 * 为什么要有这个模块（2026-09-27 他要的）：
 *   他自己的原话：「在管理页里加一个我可以调整别人的额度的一个地方，在线查看免费额度使用情况和
 *   付费额度使用情况，所有人的」。也就是管理页上要能：
 *     ① 看见每个人今天免费额度用了多少、付费额度用了多少（**在线**，刷新就有）；
 *     ② 直接改某个人的付费（强模型）额度，不用登服务器改环境变量。
 *
 * 数据放哪、为什么不放环境变量：
 *   额度原本只有 `PLATFORM_STRONG_DAILY_TOKENS` 一个**全平台**的环境变量（见 llm-gateway.mjs）。
 *   改它要 SSH 上服务器改 `/etc/ai-platform.env` 再 restart —— 而 restart 会把正在用的人的
 *   工作台网关断几秒。而"给某个同学临时加点额度"是**日常小操作**（他在做项目、要跑个大活），
 *   不该每次都发版。所以：**按账号的覆盖值落在 data/platform/quotas.json**，网关每次请求现读
 *   （读文件是毫秒级，且带 mtime 缓存），改完**立刻生效、不用重启、不影响任何人**。
 *
 * 优先级与算法（2026-09-27 晚按他的要求改成"叠加"，这是关键，别再退回旧版）：
 *   生效额度 = **基础额度** + **今天临时加的额度**
 *   基础额度 = 免限名单（`PLATFORM_STRONG_NO_LIMIT`）里的人 → 不限；否则 → 环境变量默认
 *   临时加量 = quotas.json 里该账号的 `bonusTokens`（管理员在管理页加的，**只能为正**）
 *
 *   ⚠️ **基础额度永远不能被管理页改低**。他的原话：
 *   「没有额度不变，只是每次给他加多少额度，而不是改成他的额度是多少…… 就是改成上限的，
 *    然后再加一个每天给他临时批多少额度，然后不能改低，改低了直接弹不行」。
 *   旧版那个输入框是**重设**：想给同学加 2000 万、手一抖填成 200 万，就把他的额度改低了，
 *   而管理页上毫无提示、学生那边突然被降级。现在**不存在降额这条路** ——
 *   要收回只能"清掉今天的临时额度"（降的是**加量**，基础额度不动）。
 *
 * 几条例外值：
 *   · `bonusTokens: 0`  —— 没加量，等于只有基础额度
 *   · `unlimited: true` —— 不限（管理页「改成不限」按钮，写 `bonusTokens: 0` + `unlimited: true`）
 *   · 整个条目不存在   —— 只有基础额度（默认状态）
 *
 * 规矩（平台一贯）：学生**只看自己的**数（`/api/quota`）；按账号摆开的那张表**只有管理员**能拿，
 * 而且这张表是给管理员**调额度**用的**运维视图**，不是给学生看的排行榜 —— 所以它不进学生端任何页面。
 */
import fs from "node:fs";
import path from "node:path";

/** 额度覆盖文件的位置（和 users.json / invites.json 同一层）*/
export function quotasFile(root) {
  return path.join(root, "data", "platform", "quotas.json");
}

/**
 * 读全部覆盖值。文件不存在/坏掉都返回空表 —— **绝不因为读不到配置就让所有人变成不能用**。
 * 返回：{ [账号]: { dailyTokens, dailyUSD, note, updatedAt, updatedBy } }
 */
export function loadQuotas(root) {
  try {
    const j = JSON.parse(fs.readFileSync(quotasFile(root), "utf8"));
    const q = j?.quotas;
    if (q && typeof q === "object") return { ...q };
  } catch { /* 没有文件 / 坏行 → 空表（用默认额度）*/ }
  return {};
}

/** 写全部覆盖值（原子写：先写临时文件再 rename，半截文件不会把额度读坏）*/
export function saveQuotas(root, quotas) {
  const f = quotasFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ note: "管理员在管理页设的按账号额度覆盖（data/platform/quotas.json）", quotas }, null, 2) + "\n");
  fs.renameSync(tmp, f);
}

/** 单个账号的覆盖值（没有就 null）*/
export function quotaOf(root, user) {
  const all = loadQuotas(root);
  return all[String(user)] ?? null;
}

/**
 * 给某个账号**临时加**额度（他今天在原额度之上多得多少 token）。
 *
 * ⚠️ 语义（2026-09-27 晚他改的，务必别再退回旧版）：
 *   这里存的是**加量**，不是**额度本身**。基础额度永远是全平台默认（或免限名单），
 *   管理员只能**往上加**，**不能通过这里把某个人的额度改低**。
 *   他的原话：「没有额度不变，只是每次给他加多少额度，而不是改成他的额度是多少……
 *   就是改成上限的，然后再加一个每天给他临时批多少额度，然后不能改低，改低了直接弹不行」。
 *
 * 为什么改成"加"而不是"设"：原来那个输入框是**重设**，有人想给同学加 2000 万，
 * 手一抖填成 200 万，就把他的额度**改低**了 —— 而管理页上没有任何提示，学生那边突然被降级。
 * 现在基础额度不可改，加量只能为正数，**降额这条路根本不存在**（要想收回就"清掉临时额度"）。
 *
 * @param {object} o
 * @param {string} o.user          账号
 * @param {number} o.bonusTokens   要加的 token 数（**必须 ≥ 0**；负数直接抛错）
 * @param {string} [o.note]        备注（"在做项目，今天多给 2000 万"）
 * @param {string} [o.by]          谁加的（管理员账号）
 */
export function addBonus(root, { user, bonusTokens, note = "", by = "" }) {
  const u = String(user ?? "").trim();
  if (!u) throw new Error("没给账号");
  const n = Number(bonusTokens);
  if (!Number.isFinite(n)) throw new Error("额度要给一个数字");
  // 这条就是他要的「改低了直接弹不行」—— 在服务端也拦一道（前端拦只是体验，服务端才是规矩）
  if (n < 0) throw new Error("只能往上加，不能改低（要收回就点「清掉今天的临时额度」）");
  const all = loadQuotas(root);
  const prev = all[u] ?? {};
  // 不限的人不涉及"加量"，先让他回到有额度状态再加（否则加了也不生效，容易误解）
  all[u] = {
    bonusTokens: n,
    unlimited: false,
    note: String(note ?? "").slice(0, 200),
    updatedAt: new Date().toISOString(),
    updatedBy: by || null,
    ...(n === 0 && !prev.note ? {} : {}),
  };
  saveQuotas(root, all);
  return all[u];
}

/**
 * 把某个账号的额度覆盖整个删掉 —— 回到"只有基础额度"的干净状态。
 * 这是**唯一**能"降低某人额度"的途径，而且降的是**加量**，基础额度不受影响（他也这么说：
 * "想收回就把临时额度删掉，而不是把底改低"）。
 */
export function clearQuota(root, user) {
  const u = String(user ?? "").trim();
  if (!u) throw new Error("没给账号");
  const all = loadQuotas(root);
  delete all[u];
  saveQuotas(root, all);
  return null;
}

/** 设某个账号为**不限**（不设具体加量）。 */
export function setUnlimited(root, { user, note = "", by = "" }) {
  const u = String(user ?? "").trim();
  if (!u) throw new Error("没给账号");
  const all = loadQuotas(root);
  all[u] = { bonusTokens: 0, unlimited: true,
    note: String(note ?? "").slice(0, 200), updatedAt: new Date().toISOString(), updatedBy: by || null };
  saveQuotas(root, all);
  return all[u];
}

/** 归一化一个额度值：''/undefined → null（不设）；数字照收；其它 → null */
function normCap(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n;
}

/**
 * 把「全平台默认 + 免限名单 + 按账号的临时加量」合成一个人**实际生效**的额度。
 * 这是管理页那一列"当前额度"的算法，也是网关真正用的算法（两处必须一致，故放在这里一份）。
 * 纯函数：不读文件，方便单测逐字验。
 *
 * ── 算法（2026-09-27 晚改成"叠加"，这是这次改动的核心）──
 *   生效额度 = **基础额度** + **今天临时加的额度**
 *   基础额度 = 免限名单里的人 → 不限；否则 → 全平台默认（PLATFORM_STRONG_DAILY_TOKENS）
 *
 *   关键点：**基础额度永远不会被管理页改低**。管理员能做的是"往上加"，或者"清掉加量"。
 *   所以一个人的额度只会是 默认 / 默认+加量 / 不限 三种，不存在"被改成比默认还低"。
 *
 * @param {object} o
 * @param {string} o.user
 * @param {object|null} o.override   quotas.json 里的那条覆盖（{bonusTokens, unlimited}）
 * @param {object} o.env             环境变量（PLATFORM_STRONG_*）
 * @returns {{capTokens:number, capUSD:number, unlimited:boolean, source:string,
 *            baseTokens:number, bonusTokens:number}}
 */
export function effectiveCap({ user, override = null, env = process.env } = {}) {
  const envTokens = Number(env.PLATFORM_STRONG_DAILY_TOKENS ?? 10000000);
  const envUSD = Number(env.PLATFORM_STRONG_DAILY_USD ?? 0);
  const noLimit = String(env.PLATFORM_STRONG_NO_LIMIT ?? "")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const inNoLimit = noLimit.includes(String(user).toLowerCase());

  const bonus = Math.max(0, normCap(override?.bonusTokens) ?? 0);   // 加量只认非负（服务端再加一道）

  // 不限：① 管理页点了「改成不限」 ② 在免限名单里
  if (override?.unlimited === true || (bonus === 0 && !override && inNoLimit)) {
    return { capTokens: -1, capUSD: -1, unlimited: true,
      source: override?.unlimited === true ? "override-unlimited" : "no-limit-list",
      baseTokens: envTokens, bonusTokens: 0 };
  }
  // 正常：基础 + 加量（基础来自全平台默认，**不可通过管理页降低**）
  return {
    capTokens: envTokens + bonus, capUSD: envUSD, unlimited: false,
    source: bonus > 0 ? "bonus" : "env",
    baseTokens: envTokens, bonusTokens: bonus,
  };
}

/** 给人看的额度说明（管理页那一列）*/
export function describeCap(cap) {
  if (cap.unlimited) return "不限";
  const t = cap.capTokens > 0 ? (cap.capTokens / 1e6).toFixed(cap.capTokens % 1e6 ? 1 : 0) + "M token/天" : "token 不卡";
  const u = cap.capUSD > 0 ? " · $" + cap.capUSD + "/天" : "";
  return t + u;
}

/**
 * ── 全平台额度视图（管理页那张表）──
 * 一个人一行，把这几个数摆出来：
 *   · 今天**免费通道**的用量：请求次数 + token（免费的不占额度，但要看"免费池还剩多少"）
 *   · 今天**付费通道**的用量：token（就是占额度的那部分）、花了多少钱
 *   · 当前生效额度（含来源：覆盖 / 环境变量 / 免限）
 *   · 还剩多少
 *
 * 口径必须和网关一致（llm-gateway.mjs 的 paidSpend）：付费 = `cost > 0`（真花了钱）；
 * 免费 = `kind === "free"`（开发池）或 `kind === "api"`（API 池）。这两个数学生端和管理端必须是同一个尺子 ——
 * 否则管理员看到的"还剩多少"和网关真正拦的线对不上，那就白做了。
 */
export function quotaBoard(root, users, { env = process.env, day = new Date().toISOString().slice(0, 10) } = {}) {
  const overrides = loadQuotas(root);
  const rows = [];
  for (const u of users) {
    const name = typeof u === "string" ? u : u.username;
    const led = readLedgerDay(root, name, day);
    const cap = effectiveCap({ user: name, override: overrides[name] ?? null, env });
    const paidTokens = led.paidTokens;
    const leftTokens = cap.unlimited ? null : (cap.capTokens > 0 ? Math.max(0, cap.capTokens - paidTokens) : null);
    rows.push({
      user: name,
      displayName: typeof u === "string" ? name : (u.displayName || name),
      role: typeof u === "string" ? null : u.role,
      day,
      free: { requests: led.freeRequests, tokens: led.freeTokens },
      paid: { requests: led.paidRequests, tokens: paidTokens, cost: Number(led.paidCost.toFixed(6)) },
      // cap 里**基础额度和临时加量分开给** —— 页面上是两个不同的格子，不能混成一个数
      // （他明确要"一个是默认额度，一个是今天临时加的额度"）
      cap: {
        tokens: cap.capTokens, usd: cap.capUSD, unlimited: cap.unlimited, source: cap.source, text: describeCap(cap),
        baseTokens: cap.baseTokens, bonusTokens: cap.bonusTokens,
      },
      override: overrides[name] ?? null,
      leftTokens,
      usedPct: cap.unlimited || !(cap.capTokens > 0) ? null : Math.min(100, Math.round((paidTokens / cap.capTokens) * 100)),
      exhausted: !cap.unlimited && ((cap.capTokens > 0 && paidTokens >= cap.capTokens) || (cap.capUSD > 0 && led.paidCost >= cap.capUSD)),
    });
  }
  rows.sort((a, b) => b.paid.tokens - a.paid.tokens || b.free.tokens - a.free.tokens);
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  return {
    day,
    users: rows,
    totals: {
      users: rows.length,
      freeRequests: sum((r) => r.free.requests),
      freeTokens: sum((r) => r.free.tokens),
      paidRequests: sum((r) => r.paid.requests),
      paidTokens: sum((r) => r.paid.tokens),
      paidCost: Number(sum((r) => r.paid.cost).toFixed(6)),
      exhausted: rows.filter((r) => r.exhausted).length,
      // 「被他加过额度」的人数（加量为 0 且不是不限的，等于没加，不算）
      overridden: rows.filter((r) => r.cap.bonusTokens > 0 || r.cap.unlimited).length,
      unlimited: rows.filter((r) => r.cap.unlimited).length,
      bonusTokens: sum((r) => r.cap.bonusTokens),
    },
  };
}

/**
 * 读某账号某天的台账，按免费/付费分开累计。
 *
 * 口径（必须和 pool-view.mjs 一致，否则管理页的数和模型池页的数对不上）：
 *   · **只有成功的请求（status === 200）才算"用了通道"** —— 一次失败的尝试（status 0/4xx/5xx）
 *     根本没在这条通道上跑出结果，把它算成"免费额度用了 1 次"会让"免费池还剩多少"虚高。
 *   · 免费 = `kind === "free"` 或 `kind === "api"`（开发池 / API 池都不花钱）；
 *     付费 = **真的算出了钱**（`cost > 0`）。
 *     付费这条要 cost > 0 是跟网关一致：没有 usage / 价目表里没有的模型 cost 是 null，
 *     那不代表花了钱；算进去的话额度就凭空虚报了。
 *   · `failed` 数的是**所有没成功的记录**（含换家前失败的），和 pool-view 的「失败」同一个意思。
 */
export function readLedgerDay(root, user, day) {
  const out = { freeRequests: 0, freeTokens: 0, paidRequests: 0, paidTokens: 0, paidCost: 0, total: 0, failed: 0 };
  let text = "";
  try { text = fs.readFileSync(path.join(root, "data", "usage", user, day + ".jsonl"), "utf8"); }
  catch { return out; }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    out.total++;
    if (r.status !== 200) { out.failed++; continue; }   // 没成功的不算"用了通道"
    const tok = (r.hit ?? 0) + (r.miss ?? 0) + (r.out ?? 0);
    // 2026-11-01：免费通道分成了「开发池 free」和「API 池 api」两档，两者都不花钱。
    // 这里按"不花钱"统计，否则学生在 API 池里的请求会从管理页凭空消失。
    if (r.kind === "free" || r.kind === "api") { out.freeRequests++; out.freeTokens += tok; }
    else if (r.cost > 0) { out.paidRequests++; out.paidTokens += tok; out.paidCost += r.cost; }
  }
  return out;
}
