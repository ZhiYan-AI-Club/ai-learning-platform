// Run as the platform service account under its normal EnvironmentFile. No credential is written or printed.
import { loadPool, existingOrbitUpstream } from './llm-gateway.mjs';
import { config, discoverModels, save } from './subscription.mjs';
import { loadUsers } from './auth.mjs';
import path from 'node:path';

const [root, ...args] = process.argv.slice(2);
if (!root || !path.isAbsolute(root) || args.some((x) => x !== '--apply')) throw Error('Usage: node server/orbit-import.mjs /absolute/platform/root [--apply]');
const cfg = config(root), pool = loadPool(root);
const results = await discoverModels(cfg, process.env, fetch, (c, env) => existingOrbitUpstream(root, c, env, pool));
let added = 0;
for (const r of results) {
  let count = 0;
  for (const upstream of r.models) {
    if (cfg.maps.some((m) => m.channel === r.channel && (m.upstream === upstream || m.model === 'orbit:' + upstream))) continue;
    if (cfg.maps.length >= 1000) throw Error('Orbit directory exceeds supported mapping count; no changes saved');
    cfg.maps.push({ channel: r.channel, model: 'orbit:' + upstream, upstream, input: null, cache: null, output: null, allowUsers: [] });
    count++;
  }
  if (count && cfg.revision === 0) cfg.channels.find((c) => c.id === r.channel).enabled = true;
  added += count;
  console.log(`${r.channel}: ${r.status}; discovered=${r.models.length}; new=${count}; omitted=${r.omitted ?? 0}`);
}
if (args.includes('--apply') && added) {
  const users = loadUsers(path.join(root, 'data', 'platform', 'users.json')).users.map((u) => u.username);
  save(root, cfg, users, 'orbit-discovery');
}
console.log(`${args.includes('--apply') ? 'registered' : 'would register'}=${added}`);
