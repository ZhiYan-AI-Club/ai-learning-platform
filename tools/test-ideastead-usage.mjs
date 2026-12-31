import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIdeasteadMonitor, summarize } from '../server/ideastead-usage.mjs';

const step = 300000, now = 2016 * step;
const history = Array.from({length: 2017}, (_, i) => ({at:i*step, used:i/500, balance:5-i/1000}));
test('rolling windows account for wallet debit separately', () => {
  const [short, long] = summarize(history, now).windows;
  assert.equal(short.wallet, 0.06);
  assert.equal(short.remaining, 1.94);
  assert.equal(long.remaining, 3.984);
  assert.equal(summarize(history.slice(-61), now).windows[1].remaining, null);
});
test('no estimate across missing samples, counter rollback, top-up or stale data', () => {
  for (const patch of [{used:0}, {balance:10}, {at:now+3*step}, {used:20}]) {
    const last = {...history.at(-1), ...patch};
    const result = summarize([...history.slice(0,-1),last],last.at);
    assert(result.windows.every(w=>w.remaining===null));
  }
  assert(summarize(history,now+3*step).windows.every(w=>w.remaining===null));
  assert(summarize([],now).stale);
});
test('restricted provider, deduplication, restart and safe failure', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ideastead-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const env = {POOL_RELAY_KEY:'mock-secret', POOL_RELAY_BASE:'https://api.ideastead.com/v1'};
  let calls=0, time=now;
  const request = async (url,options) => {
    assert.equal(url,'https://api.ideastead.com/v1/usage');
    assert.equal(options.redirect,'error');
    if (++calls>1) throw Error(env.POOL_RELAY_KEY);
    return Response.json({currency:'USD',balance:1.4,total_used:17,token:{unlimited_quota:true,name:env.POOL_RELAY_KEY}});
  };
  const create = (params=env)=>createIdeasteadMonitor(dir,params,request,()=>time);
  assert.equal((await create({...env,POOL_RELAY_BASE:'https://example.org'}).refresh()).enabled,false);
  const m=create();
  await Promise.all([m.refresh(),m.refresh()]);
  await m.refresh();
  assert.equal(calls,1);
  assert.equal(create().view().latest.balance,1.4);
  time+=step;
  const failed=await m.refresh();
  assert(failed.failure);
  assert.equal(failed.latest.at,now);
  assert(!JSON.stringify(failed).includes(env.POOL_RELAY_KEY));
  const file=path.join(dir,'data/platform/ideastead-usage.json');
  assert(!fs.readFileSync(file,'utf8').includes(env.POOL_RELAY_KEY));
  fs.writeFileSync(file,'{');
  assert((await create().refresh()).failure);
  assert.equal(fs.readFileSync(file,'utf8'),'{');
});
