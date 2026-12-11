// 上线前自检：**服务端生成的页面**里的内联脚本，语法对不对。
//
// 为什么单独有它（2026-09-27 加的）：preflight ② 只扫静态的 web/*.html，
// 而 /p/<id> 那个「壳页面」是 server/community.mjs 里 shellHtml() 用**模板字符串拼出来**的。
// 于是出现过一个很难发现的错：模板字符串里写了单反斜杠 + n 想输出一个 JS 转义，
// 结果在**服务端**就被解析成了真换行 → 发到浏览器的字符串字面量断了行 →
// 整段脚本 SyntaxError、按钮点了没反应；而那一步 server/community.mjs 本身的 node --check
// 是**通过的**（源码是合法 JS）。这个检查补的就是这一段：把生成的 HTML 真渲出来再查语法。
//
// 跑法：node .runtime/check-generated-html.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCommunity } from '../server/community.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'genhtml-'));
process.env.AI_PLATFORM_COMMUNITY_DIR = path.join(tmp, 'community');   // 别碰真实数据

const community = createCommunity({
  root: tmp,
  workspaceDirOf: () => path.join(tmp, 'ws'),
  injectStorageShim: (h) => h,
  safeWorkspacePath: () => null,
});

// 一个最典型的项目：能跑（run）的网页
const proj = { id: 'p-selftest', title: '自检用作品', desc: '', type: 'run', entry: 'index.html',
  author: 'tester', authorName: '自检', version: 1, cover: null, hidden: false, likes: [], views: 0,
  files: 1, bytes: 1, publishedAt: 0, updatedAt: 0, imports: [] };
const me = { username: 'tester', displayName: '自检', role: 'student' };

let bad = 0;
const cases = [
  ['壳页面（正常）', false],
  ['壳页面（嵌在广场里 embed=1）', true],
  ['别人看的壳页面（非作者）', false, { username: 'other', displayName: '别人', role: 'student' }],
  // 2026-11-07：读写工作区的注入脚本最长（工作区.选/读/写/状态/收回），单独渲一遍再查语法
  ['壳页面（读写工作区）', false, me, { ...proj, need: ['workspace:write'] }],
];
for (const [label, embed, who, projOverride] of cases) {
  let html;
  try { html = community._test.shellHtml(null, who ?? me, projOverride ?? proj, embed); }
  catch (e) { bad++; console.log('❌ ' + label + '：渲染就抛错了 → ' + e.message); continue; }
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!blocks.length) { console.log('· ' + label + '：没有内联脚本，跳过'); continue; }
  let anyBad = false;
  blocks.forEach((code, i) => {
    const f = path.join(tmp, 'block-' + i + '.mjs');
    fs.writeFileSync(f, code);
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
    catch (e) {
      anyBad = true;
      console.log('❌ ' + label + ' 第 ' + (i + 1) + ' 段内联脚本语法错：\n' + String(e.stderr || e.message).trim());
    }
  });
  if (anyBad) bad++;
  else console.log('✅ ' + label + '：' + blocks.length + ' 段内联脚本语法都过');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (bad) { console.log('服务端生成的页面里有脚本语法错（静态检查扫不到这类）'); process.exit(1); }
console.log('服务端生成的页面：脚本语法 OK');
