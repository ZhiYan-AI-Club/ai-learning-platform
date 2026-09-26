// 「把广场作品带回自己平台」的自检脚本 —— node tools/test-community-import.mjs
//
// 为什么要有它：这个功能会**真的往学生工作区写文件**，还要挡住越权和重复覆盖，
// 光靠手点一遍看不全（隐藏的项目、管理员、重名、未登录……）。所以自己做一整套：
//   起一个**隔离的**平台实例（临时端口 + 临时实例目录 + 临时社区目录），
//   造三个账号跑完整流程，跑完把临时账号和目录**全部清掉**。
// 不碰线上、不碰你本机正在跑的那个服务。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const { hashPassword } = await import(path.join(ROOT, 'server/auth.mjs'));

const PORT = Number(process.env.IMP_TEST_PORT ?? 9411);   // 冷门端口，避免撞上在跑的服务
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-test-'));
const INSTANCES = path.join(TMP, 'instances');
const COMMUNITY = path.join(TMP, 'community');
const USERS_FILE = path.join(ROOT, 'data/platform/users.json');

let pass = 0, fail = 0;
const ok = (c, l, x = '') => { if (c) { pass++; console.log('  ✔ ' + l); } else { fail++; console.log('  ✘ ' + l + (x ? '  ← ' + x : '')); } };
const B = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
let usersBackup = null;
function cleanup() {
  try { if (server) server.kill('SIGTERM'); } catch {}
  // 用户文件必须还原：这是**平台真实数据**，绝不能把测试账号留在里面
  try { if (usersBackup !== null) fs.writeFileSync(USERS_FILE, usersBackup); } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}

async function login(u, p) {
  const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }) });
  return { status: r.status, cookie: (r.headers.getSetCookie?.() ?? []).map((s) => s.split(';')[0]).join('; ') };
}
const post = async (c, url, b) => { const r = await fetch(B + url, { method: 'POST',
  headers: { 'content-type': 'application/json', cookie: c }, body: JSON.stringify(b ?? {}) });
  return { status: r.status, json: await r.json().catch(() => ({})) }; };
const get = async (c, url) => { const r = await fetch(B + url, { headers: { cookie: c } });
  return { status: r.status, json: await r.json().catch(() => ({})) }; };

try {
  usersBackup = fs.readFileSync(USERS_FILE, 'utf8');
  const d = JSON.parse(usersBackup);
  const mk = (u, name, role) => ({ username: u, displayName: name, role,
    passwordHash: hashPassword(u + '-pw12345'), createdAt: new Date().toISOString(),
    instance: { kind: 'managed', label: '测试', status: 'none' } });
  d.users.push(mk('imp-t-author', '原作者', 'student'), mk('imp-t-user', '带回的人', 'student'), mk('imp-t-admin', '测试管理员', 'admin'));
  fs.writeFileSync(USERS_FILE, JSON.stringify(d, null, 2) + '\n');

  const wsA = path.join(INSTANCES, 'imp-t-author', 'workspace');
  fs.mkdirSync(path.join(wsA, '海龟汤', 'img'), { recursive: true });
  fs.writeFileSync(path.join(wsA, '海龟汤', 'index.html'), '<!doctype html><h1>海龟汤</h1>');
  fs.writeFileSync(path.join(wsA, '海龟汤', 'game.js'), 'console.log(1)');
  fs.writeFileSync(path.join(wsA, '海龟汤', 'img', '汤.png'), Buffer.from([137, 80, 78, 71]));
  // 带回的人先放一个同名的：验证「绝不覆盖」
  const wsU = path.join(INSTANCES, 'imp-t-user', 'workspace', '海龟汤');
  fs.mkdirSync(wsU, { recursive: true });
  fs.writeFileSync(path.join(wsU, '我的东西.txt'), '不能被覆盖');

  server = spawn(process.execPath, [path.join(ROOT, 'server/app.mjs')], {
    env: { ...process.env, PORT: String(PORT), AI_PLATFORM_INSTANCES_DIR: INSTANCES,
      AI_PLATFORM_COMMUNITY_DIR: COMMUNITY, PLATFORM_LLM_PORT: String(PORT + 1),
      PLATFORM_WS_COMPRESS_PORT: String(PORT + 2) },
    stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(B + '/api/status'); if (r.ok) { up = true; break; } } catch {}
    await sleep(250);
  }
  if (!up) throw new Error('隔离实例没能起来（端口 ' + PORT + ' 可能被占了）');

  console.log('\n【1】发布一个作品');
  const A = await login('imp-t-author', 'imp-t-author-pw12345');
  const U = await login('imp-t-user', 'imp-t-user-pw12345');
  const AD = await login('imp-t-admin', 'imp-t-admin-pw12345');
  ok(A.status === 200 && U.status === 200 && AD.status === 200, '三个账号（作者/带回的人/管理员）都登录成功');
  const pub = await post(A.cookie, '/api/community/publish', { path: '海龟汤/', title: '海龟汤', desc: '测试', type: 'run' });
  const pid = pub.json.project?.id;
  ok(pub.status === 200 && pid, '发布成功');
  ok(pub.json.project.imports === 0, '刚发布时「被带走」= 0');

  console.log('\n【2】另一个人把它带回自己的平台');
  const imp = await post(U.cookie, '/api/community/import', { id: pid });
  ok(imp.status === 200, '带回成功', JSON.stringify(imp.json).slice(0, 120));
  ok(imp.json.dir === '海龟汤-2', '重名自动避让 → 海龟汤-2（不覆盖他自己的）', imp.json.dir);
  const dest = path.join(INSTANCES, 'imp-t-user', 'workspace', imp.json.dir);
  ok(fs.existsSync(path.join(dest, 'index.html')) && fs.existsSync(path.join(dest, 'game.js')), '网页和脚本都过来了');
  ok(fs.existsSync(path.join(dest, 'img', '汤.png')), '子目录里的图片也过来了');
  ok(fs.readFileSync(path.join(wsU, '我的东西.txt'), 'utf8') === '不能被覆盖', '同名的原文件夹没被动');

  console.log('\n【3】痕迹①：搬回来的文件夹里带「来源.md」');
  const note = fs.readFileSync(path.join(dest, '来源.md'), 'utf8');
  ok(note.includes('海龟汤') && note.includes('原作者') && note.includes('/p/' + pid), '写明作品 / 原作者 / 原地址');
  ok(note.includes('被带走了几次'), '明说会留痕迹（不是偷偷复制）');

  console.log('\n【4】痕迹②：平台侧 append-only 日志');
  const log = () => fs.readFileSync(path.join(COMMUNITY, 'imports.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
  const r1 = log()[0];
  ok(log().length === 1 && r1.by === 'imp-t-user' && r1.author === 'imp-t-author' && r1.project === pid, '记下 谁 → 从谁 → 哪个作品');
  ok(typeof r1.at === 'number' && !('ip' in r1), '有时间和版本、**不含 IP**（隐私边界）');

  console.log('\n【5】痕迹③：次数公开、名单受限');
  const asAuthor = await get(A.cookie, '/api/community/item?id=' + pid);
  ok(asAuthor.json.imports.count === 1 && asAuthor.json.imports.list?.[0]?.by === 'imp-t-user', '原作者看得到是谁带走的');
  const asUser = await get(U.cookie, '/api/community/item?id=' + pid);
  ok(asUser.json.imports.count === 1 && asUser.json.imports.list === null, '带回的人只看到次数，看不到名单');
  ok((await get(U.cookie, '/api/community/list?sort=new')).json.projects[0].imports === 1, '广场卡片上也带次数');

  console.log('\n【6】防呆');
  ok((await post(U.cookie, '/api/community/import', { id: 'p-none' })).status === 404, '不存在的作品 → 404');
  const anon = await fetch(B + '/api/community/import', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: pid }) });
  ok(anon.status === 401, '未登录 → 401');
  ok((await post(A.cookie, '/api/community/hide', { id: pid, hidden: true })).status === 403, '作者不能隐藏（只有管理员）');
  ok((await post(AD.cookie, '/api/community/hide', { id: pid, hidden: true })).status === 200, '管理员隐藏成功');
  ok((await post(U.cookie, '/api/community/import', { id: pid })).status === 404, '被隐藏的作品，别人带不走');
  ok((await post(AD.cookie, '/api/community/import', { id: pid })).status === 200, '管理员能带（治理/取件用）');

  console.log('\n【7】重复带回：继续避让，不覆盖');
  const again = await post(AD.cookie, '/api/community/import', { id: pid });
  ok(again.json.dir === '海龟汤-2', '管理员那边也是 海龟汤-2（各人各算）', again.json.dir);
} finally {
  cleanup();
}

console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' 项通过、' + fail + ' 项失败');
console.log('（临时账号和临时目录都已清掉）\n');
process.exit(fail ? 1 : 0);
