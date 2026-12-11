// 用量统计（给 /usage.html 画图用）—— 2026-09-27 他：「给所有人加一个用量统计，看看能怎么精简 token」
//
// 数据源就一个：网关台账 data/usage/<账号>/<日期>.jsonl（网关每发一次请求写一行）。
//   **为什么不复用 app.mjs 的 usageOf()**：那个读的是 dsh 的会话文件，
//   只统计「真的开过工作台」的账号（线上实测 7 个账号里只有 5 个有会话目录）；
//   而台账是**平台自己记的**，谁走过模型网关就有 —— 覆盖面更全、口径也和账单一致。
//
// 为什么要单独一个模块：这是**统计口径**，页面上的数字错了比没页面更糟，所以纯函数 + 单测。
// 钱怎么算（DeepSeek 官方价，每 1M token，闲时价）：
//   缓存命中 $0.003 · 未命中 $0.15 · 输出 $0.60 —— **三者差 200 倍**，
//   所以「一共用了多少 token」这个数没用，必须**拆成三段**才看得出该省哪一块。
import fs from 'node:fs';
import path from 'node:path';

// 单价（美元 / 1M token）。改价只改这里。
export const PRICE = { hit: 0.003, miss: 0.15, out: 0.6 };

/** 一条台账记录 → 三段 token 与花费。缺字段按 0 算（老记录、字段不全的都不该炸）。 */
export function splitCost(row) {
  const hit = Number(row.hit) || 0;
  const miss = Number(row.miss) || 0;
  const out = Number(row.out) || 0;
  // reasoning 是 out 的**子集**（思考 token 也算输出）——不能另加一遍，只单独展示。
  const hitCost = (hit / 1e6) * PRICE.hit;
  const missCost = (miss / 1e6) * PRICE.miss;
  const outCost = (out / 1e6) * PRICE.out;
  return { hit, miss, out, reasoning: Number(row.reasoning) || 0,
    hitCost, missCost, outCost, cost: hitCost + missCost + outCost };
}

/** 台账行落在哪一天：优先用行里的 date 字段，没有就用 at 的本地日期。 */
export function rowDay(row) {
  if (typeof row.date === 'string' && row.date) return row.date;
  const d = new Date(Number(row.at) || 0);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// 搜索 / 抓取（2026-10-17）：网关把这两样也写进同一份台账，但没有 token，只有**按次**的钱
// （`cost` 是网关按次算好的美元；`webCall.billed=false` 表示还在官方免费期、这次没记钱）。
// 它们**不进** hit/miss/out（那三个是 token 三段），单独计 `webCalls` 与 `webCost`，
// 只把 `webCost` 并进 `cost` —— 这样"估算花费"是**真花了多少**，"额度按 token"仍是原来那个口径。
const isWeb = (r) => r.kind === "web-search" || r.kind === "web-fetch";

const EMPTY = () => ({ requests: 0, ok: 0, failed: 0, hit: 0, miss: 0, out: 0, reasoning: 0, cost: 0,
  webCalls: 0, webCost: 0, webSearch: 0, webFetch: 0, webFree: 0 });
function add(t, r) {
  const s = splitCost(r);
  t.requests++;
  if (r.status === 200) t.ok++; else t.failed++;
  if (isWeb(r)) {
    if (r.status === 200) {
      t.webCalls++;
      if (r.kind === "web-search") t.webSearch++; else t.webFetch++;
      if (r.webCall?.billed === false) t.webFree++;
    }
    t.webCost += (Number(r.cost) || 0);
    t.cost += (Number(r.cost) || 0);
    return t;
  }
  t.hit += s.hit; t.miss += s.miss; t.out += s.out; t.reasoning += s.reasoning;
  t.cost += s.cost;
  return t;
}

/**
 * 把一堆台账记录聚合成一份统计（纯函数：rows 必须已经是「这个人能看的那些」）。
 * 返回 total / byDay / byChannel / byUser —— 每个都是「三段 token + 花费 + 占比」。
 */
export function summarize(rows, { topChannels = 8, topUsers = 30 } = {}) {
  const total = EMPTY();
  const byDay = new Map();
  const byChannel = new Map();
  const byUser = new Map();
  /* 「每人 × 每个模型」：管理员要看出谁在烧哪个模型的钱（2026-11-08 加）。
     隐私口径和 byUser 一致 —— 这个字段只在服务端判断 isAdmin 之后才下发。 */
  const byPair = new Map();
  for (const r of rows) {
    add(total, r);
    const d = rowDay(r);
    if (!byDay.has(d)) byDay.set(d, EMPTY());
    add(byDay.get(d), r);
    const c = r.channel || '(没成功)';
    if (!byChannel.has(c)) byChannel.set(c, { ...EMPTY(), kind: r.kind || null });
    add(byChannel.get(c), r);
    const u = r.user || '(未知)';
    if (!byUser.has(u)) byUser.set(u, EMPTY());
    add(byUser.get(u), r);
    const pk = u + '\u0000' + c;
    if (!byPair.has(pk)) byPair.set(pk, { user: u, channel: c, ...EMPTY() });
    add(byPair.get(pk), r);
  }

  // 「钱花在哪」—— 这就是「该省哪一块」的答案
  const shareOf = (t) => {
    const s = splitCost({ hit: t.hit, miss: t.miss, out: t.out });   // 只算 token 三段；搜索费用单独列，不搅这一张饼
    const sum = s.hitCost + s.missCost + s.outCost;
    if (!(sum > 0)) return { hit: 0, miss: 0, out: 0 };
    const pct = (x) => Math.round((x / sum) * 100);
    return { hit: pct(s.hitCost), miss: pct(s.missCost), out: pct(s.outCost) };
  };
  const fin = (t) => ({
    ...t,
    webCost: Number(t.webCost.toFixed(6)),
    cost: Number(t.cost.toFixed(6)),
    hitCost: Number(((t.hit / 1e6) * PRICE.hit).toFixed(6)),
    missCost: Number(((t.miss / 1e6) * PRICE.miss).toFixed(6)),
    outCost: Number(((t.out / 1e6) * PRICE.out).toFixed(6)),
    share: shareOf(t),
  });

  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, t]) => ({ day, ...fin(t) }));
  const channels = [...byChannel.entries()].map(([id, t]) => ({ id, ...fin(t) }))
    .sort((a, b) => b.cost - a.cost || b.requests - a.requests).slice(0, topChannels);
  const users = [...byUser.entries()].map(([user, t]) => ({ user, ...fin(t) }))
    .sort((a, b) => b.requests - a.requests).slice(0, topUsers);
  const matrix = [...byPair.values()].map((t) => ({ user: t.user, channel: t.channel, ...fin(t) }))
    .sort((a, b) => b.cost - a.cost || b.requests - a.requests)
    .slice(0, 500);
  return { total: fin(total), byDay: days, byChannel: channels, byUser: users, matrix };
}

/** 读某账号的台账：不给 days 就读该账号全部天。 */
export function readUserLedger(root, user, days = []) {
  const dir = path.join(root, 'data', 'usage', user);
  const files = days.length
    ? days.map((d) => path.join(dir, d + '.jsonl'))
    : fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)) : [];
  // ⚠️ 一天里可能还有 `*.web.jsonl`（2026-10-17 试过单独的搜索台账，后来并回主台账了）。
  //    这里**故意不读**：那一版已经回退，线上没产生过这类文件；留着过滤是为了哪天有人再走这条路时不重复计数。
  const rows = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* 坏行跳过，别让一行坏数据毁掉整页 */ }
    }
  }
  return rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/**
 * 搜索 / 抓取的**按天汇总**（给用量页单独一块用；不进 token 那张饼）。
 * 只数成功的（官方口径：失败、无结果、超时不计费），失败只给个次数。
 */
export function summarizeWeb(rows) {
  const byDay = new Map();
  const blank = () => ({ search: 0, fetch: 0, failed: 0, cost: 0, freePeriod: 0 });
  for (const r of rows) {
    if (!isWeb(r)) continue;
    const d = rowDay(r);
    if (!byDay.has(d)) byDay.set(d, blank());
    const t = byDay.get(d);
    if (r.status !== 200) { t.failed++; continue; }
    if (r.kind === "web-search") t.search++; else t.fetch++;
    if (r.webCall?.billed === false) t.freePeriod++; else t.cost += Number(r.cost) || 0;
  }
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, t]) => ({ day, ...t, cost: Number(t.cost.toFixed(6)) }));
  const total = days.reduce((a, d) => ({
    search: a.search + d.search, fetch: a.fetch + d.fetch, failed: a.failed + d.failed,
    cost: a.cost + d.cost, freePeriod: a.freePeriod + d.freePeriod,
  }), blank());
  total.cost = Number(total.cost.toFixed(6));
  return { total, byDay: days };
}

/** 台账里有记录的账号（有台账就说明走过模型网关） */
export function allUsersWithUsage(root) {
  const base = path.join(root, 'data', 'usage');
  try {
    return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch { return []; }
}
