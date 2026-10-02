/**
 * 「模型池」全平台视图：把**配置**（有哪些线路、现在能不能用）和**账本**
 * （今天每条线路 / 每个人用了多少）合成一份 JSON，给 web/pool.html 画图用。
 *
 * 为什么要单独一个模块：这段是"统计口径"，必须有单测（.runtime/test-pool-view.mjs）——
 * 页面上的数字错了比没页面更糟。口径：
 *   · 一次请求 = 账本里一行；points/cost 都是那次请求的（免费线路显式记 0）
 *   · 平均延迟只统计成功（status 200）的那些
 *   · 「失败」= status 不是 200（含换家前的失败）
 *   · 隐私：学生只看到**自己的**明细；按账号汇总和全平台明细只有管理员能看
 *     （平台一贯规矩：不打分、不排名）
 */
import fs from "node:fs";
import path from "node:path";
import { loadPool, keyOf, liveChannels } from "./llm-gateway.mjs";
// 「测试线路」的最近一次实测结果（管理员点按钮产生的）—— 见 pool-test.mjs 顶部说明
import { readTestResults } from "./pool-test.mjs";

/** 所有账号某一天的账本（按时间排序）。读不到就当没有。 */
export function readLedger(root, date) {
  const base = path.join(root, "data", "usage");
  const rows = [];
  let users = [];
  try {
    users = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return rows; }
  for (const u of users) {
    let text = "";
    try { text = fs.readFileSync(path.join(base, u, date + ".jsonl"), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* 坏行跳过，不影响整体 */ }
    }
  }
  return rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/** 把一堆请求记录压成"每条线路一行"的统计 */
export function statByChannel(rows) {
  const out = new Map();
  for (const r of rows) {
    const key = r.channel ?? "(没成功)";
    const s = out.get(key) ?? { channel: key, requests: 0, ok: 0, failed: 0, msSum: 0, msN: 0, points: 0, cost: 0, lastAt: 0, fellBack: 0 };
    s.requests++;
    if (r.status === 200) { s.ok++; if (typeof r.ms === "number") { s.msSum += r.ms; s.msN++; } }
    else s.failed++;
    if (Array.isArray(r.fellBackFrom) && r.fellBackFrom.length) s.fellBack++;
    s.points += r.points ?? 0;
    s.cost += r.cost ?? 0;
    if ((r.at ?? 0) > s.lastAt) s.lastAt = r.at ?? 0;
    out.set(key, s);
  }
  for (const s of out.values()) s.msAvg = s.msN ? Math.round(s.msSum / s.msN) : null;
  return out;
}

/** 每个账号今日汇总（只给管理员看） */
export function statByUser(rows) {
  const out = new Map();
  for (const r of rows) {
    const u = r.user ?? "(未知)";
    const s = out.get(u) ?? { user: u, requests: 0, points: 0, cost: 0, lastAt: 0, channels: {} };
    s.requests++;
    s.points += r.points ?? 0;
    s.cost += r.cost ?? 0;
    if ((r.at ?? 0) > s.lastAt) s.lastAt = r.at ?? 0;
    if (r.channel) s.channels[r.channel] = (s.channels[r.channel] ?? 0) + 1;
    out.set(u, s);
  }
  return [...out.values()].sort((a, b) => b.requests - a.requests);
}

/**
 * @param {object} me  当前登录者 {username, role}
 * @param {object} o   {root, date, recentLimit}
 */
export function poolView(me, { root, date = new Date().toISOString().slice(0, 10), recentLimit = 30 } = {}) {
  const pool = loadPool(root);
  const live = liveChannels(pool, root);
  const rows = readLedger(root, date);
  const tests = readTestResults(root);            // 「测试线路」最近一次实测（管理员点按钮产生的）
  const byCh = statByChannel(rows);
  const admin = me?.role === "admin";

  const channels = pool.channels.map((c) => {
    const s = byCh.get(c.id) ?? null;
    const used = s?.requests ?? 0;
    // 每日额度（只有知道的线路才填，见 llm-gateway.mjs 的 dailyQuota 注释）。
    // 免费线路的额度是**按账号/Key** 的，而全班共用一把 key → 这就是"全平台今天还剩多少"。
    const quota = Number.isFinite(c.dailyQuota) && c.dailyQuota > 0 ? c.dailyQuota : null;
    return {
      id: c.id, label: c.label, kind: c.kind, model: c.model || null,
      thinking: c.thinking ?? pool.thinking ?? "off",   // "off" = 网关强制关思考；"default" = 原样透传
      usageNote: c.usageNote ?? null,                  // 数据用途提醒（测试通道：内容可能被上游采用）
      ready: live.includes(c),
      why: c.enabled === false ? "配置里关着" : (!c.model ? "还没填模型名" : (!keyOf(root, c) ? "没有钥匙" : "可用")),
      // 最近一次「测试」的结果（只有管理员点过才有）：配置就绪 ≠ 上游真的通，两个分开显示
      lastTest: tests[c.id] ?? null,
      applyUrl: c.applyUrl ?? null,
      requests: used, ok: s?.ok ?? 0, failed: s?.failed ?? 0,
      msAvg: s?.msAvg ?? null, points: s?.points ?? 0, cost: s?.cost ?? 0,
      lastAt: s?.lastAt || null, fellBack: s?.fellBack ?? 0,
      dailyQuota: quota,
      quotaLeft: quota == null ? null : Math.max(0, quota - used),
      quotaUsedPct: quota == null ? null : Math.min(100, Math.round((used / quota) * 100)),
    };
  });

  const ok = rows.filter((r) => r.status === 200);
  const freeOk = ok.filter((r) => r.kind === "free");
  const mine = rows.filter((r) => r.user === me?.username);
  const summary = {
    requests: rows.length,
    ok: ok.length,
    failed: rows.length - ok.length,
    okRate: rows.length ? Math.round((ok.length / rows.length) * 100) : null,
    freeShare: ok.length ? Math.round((freeOk.length / ok.length) * 100) : null,
    points: rows.reduce((a, r) => a + (r.points ?? 0), 0),
    cost: Number(rows.reduce((a, r) => a + (r.cost ?? 0), 0).toFixed(6)),
    users: new Set(rows.map((r) => r.user)).size,
    readyChannels: live.length,
  };

  const brief = (r) => ({
    at: r.at ?? 0, user: r.user ?? null, channel: r.channel ?? null, kind: r.kind ?? null,
    model: r.model ?? null, ms: r.ms ?? null, status: r.status ?? 0,
    points: r.points ?? null, cost: r.cost ?? null,
    fellBackFrom: r.fellBackFrom ?? null, error: r.error ?? null,
  });

  return {
    asOf: Date.now(), date,
    file: pool.file,
    routes: pool.routes,
    channels,
    summary,
    me: { user: me?.username ?? null, requests: mine.length,
      points: mine.reduce((a, r) => a + (r.points ?? 0), 0),
      cost: Number(mine.reduce((a, r) => a + (r.cost ?? 0), 0).toFixed(6)) },
    // 明细：学生只看自己；管理员看全平台（但按账号汇总也一起给，页面才好画）
    recent: (admin ? rows : mine).slice(-recentLimit).reverse().map(brief),
    users: admin ? statByUser(rows) : null,
    admin,
  };
}
