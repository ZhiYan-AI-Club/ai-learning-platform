import fs from 'node:fs';
import path from 'node:path';

const origin = 'https://api.ideastead.com';
const interval = 5 * 60_000, hour = 3600_000, week = 168 * hour;
const round = n => Math.round(n * 1e6) / 1e6;
const valid = n => Number.isFinite(n) && n >= 0;

// 官方累计值可能下降。跨回退、充值或长时间断采的区间不参与订阅推算。
export function summarize(samples, now) {
  const latest = samples.at(-1);
  const stale = !latest || now - latest.at > 2 * interval;
  const windows = [[5, 2], [168, 6]].map(([hours, limit]) => {
    const start = (latest?.at ?? now) - hours * hour;
    let wallet = 0, inferred = 0, gaps = 0, covered = 0;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i];
      if (b.at <= start) continue;
      const spent = round(b.used - a.used), drop = round(a.balance - b.balance);
      if (a.at >= start && drop > 0) wallet += drop;
      if (b.at - a.at > 2 * interval || spent < 0 || drop < 0 || drop > spent) { gaps++; continue; }
      if (a.at < start) continue;
      covered += b.at - a.at;
      inferred += spent - drop;
    }
    const complete = !stale && samples[0].at <= start && !gaps && covered >= hours * hour - 2 * interval;
    return { hours, limit, wallet: round(wallet), inferred: round(inferred), gaps, coveredMinutes: Math.floor(covered / 60000),
      remaining: complete && round(inferred) <= limit ? round(limit - inferred) : null };
  });
  return { latest, stale, windows };
}

export function createIdeasteadMonitor(root, env = process.env, request = fetch, clock = Date.now) {
  const file = path.join(root, 'data', 'platform', 'ideastead-usage.json');
  const enabled = !!env.POOL_RELAY_KEY && /^https:\/\/api\.ideastead\.com(?:\/v1)?\/?$/.test(env.POOL_RELAY_BASE);
  let pending, failure, lastAttempt = -Infinity, samples = [];
  if (enabled) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(saved) || !saved.every((s,i) => valid(s.at) && valid(s.balance) && valid(s.used) && (!i || s.at > saved[i-1].at))) throw Error();
      samples = saved.map(({at,balance,used}) => ({at,balance,used}));
    } catch (e) { if (e.code !== 'ENOENT') failure = '历史文件异常，已暂停写入'; }
  }
  const blocked = !!failure;
  const view = () => ({ enabled, failure, ...summarize(samples, clock()) });
  async function collect() {
    try {
      const res = await request(origin + '/v1/usage', { headers: { Authorization: 'Bearer ' + env.POOL_RELAY_KEY },
        redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!res.ok) { failure = '查询失败：HTTP ' + res.status; return; }
      const data = await res.json();
      if (data.currency !== 'USD' || data.token?.unlimited_quota !== true || data.isValid === false ||
          !valid(data.balance) || !valid(data.total_used)) { failure = '账户状态或计费单位异常'; return; }
      const at = clock();
      if (samples.length && at <= samples.at(-1).at) { failure = '采样时间异常'; return; }
      const next = samples.filter(s => s.at >= at - week - 2 * interval);
      next.push({at, balance: data.balance, used: data.total_used});
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next), {mode: 0o600});
      fs.renameSync(tmp, file);
      samples = next;
      failure = undefined;
    } catch { failure = '采样或保存失败，保留上次记录'; }
  }
  async function refresh() {
    if (enabled && !blocked && !pending && clock() - lastAttempt >= 60000) {
      lastAttempt = clock();
      pending = collect().finally(() => { pending = undefined; });
    }
    await pending;
    return view();
  }
  function start() {
    if (!enabled || blocked) return;
    void refresh();
    return setInterval(refresh, interval).unref();
  }
  return { start, view, refresh };
}
