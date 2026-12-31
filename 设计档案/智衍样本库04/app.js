// 样板路由与演示数据。全部本地示例：无账号、无网络、无计费、无桌面交接。
const { seal, art } = ZYArt;
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const root = document.documentElement, main = $('main');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── 图标：统一 16 栅格、1.4 线宽 ── */
const P = {
  arrow: 'M3 8h10M9 4l4 4-4 4', out: 'M5 11l6-6M6 5h5v5', search: 'M7 12.2A5.2 5.2 0 1 0 7 1.8a5.2 5.2 0 0 0 0 10.4zM10.8 10.8L14.5 14.5',
  check: 'M3.5 8.5l3 3 6-7', close: 'M4 4l8 8M12 4l-8 8', grid: 'M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5H9z',
  list: 'M2.5 4h11M2.5 8h11M2.5 12h11', moon: 'M13 9.6A5.6 5.6 0 0 1 6.4 3a5.6 5.6 0 1 0 6.6 6.6z',
  sun: 'M8 10.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6zM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1',
  play: 'M5 3.5v9l7-4.5z', file: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3', back: 'M13 8H3M7 4L3 8l4 4', swap: 'M3 5.5h10M10 2.5l3 3-3 3M13 10.5H3M6 7.5l-3 3 3 3'
};
const icon = (n, cls = '') => `<svg class="i i-${n} ${cls}" viewBox="0 0 16 16" aria-hidden="true"><path d="${P[n]}"/></svg>`;

/* ── 演示数据 ── */
const W = [
  { t: '山谷听雨', k: '声音实验', d: '今天 16:20', art: 'rain', s: 3, a: '把一周的降雨记录变成一段声音。',
    body: '雨量决定沙锤的音量，风速决定节拍的疏密。七天的数据连起来是 12 秒，周三那场暴雨在第 6 秒。昨天戴耳机试听，发现小雨和大雨之间的切换太突然，像有人突然把门推开。',
    next: '把两段雨声之间的过渡拆成四步，再试听一次。', last: '完成了周一到周四的音色映射', files: [0, 1] },
  { t: '纸桥能承受多重？', k: '研究报告', d: '昨天 19:14', art: 'fold', s: 8, a: '同一张纸，折几次最结实？',
    body: '两本书隔开 20 厘米，架上一张 A4 纸，把硬币一枚枚放到桥面中央。平铺的纸放到第二枚就弯了；折成 26 毫米间距的波浪形，撑到了第九枚。', next: '固定纸张宽度，比较三种折距。', last: '记录了第三轮的承重数据', files: [2] },
  { t: '走廊里的回声', k: '声音实验', d: '12 月 18 日', art: 'echo', s: 13, a: '从一次拍手里，算出走廊有多长。',
    body: '把录音放大，找到拍手和第一次回声两个峰值，间隔 0.21 秒。声音往返走了一趟，所以距离要除以二：约 36 米。卷尺量出来是 35.4 米。', next: '把操场的录音放在旁边比较。', last: '误差解释写完了', files: [3] },
  { t: '智能排课助手', k: '实用工具', d: '12 月 17 日', art: 'timetable', s: 21, a: '导入两张课表，标出所有冲突。',
    body: '同一位老师不能在同一节课出现在两个班，一间教室也不能同时容纳两个班。现在它能读 Excel，找出冲突后用红框标出，并给出两种调换方案。', next: '检查跨年级的走班课。', last: '加上了教室冲突的检测', files: [4] },
  { t: '迷宫寻路', k: '游戏', d: '12 月 09 日', art: 'maze', s: 34, a: '用方向键走出一座每次都不同的迷宫。',
    body: '迷宫用深度优先算法随机生成，走过的路会留下一条金色的线。最快纪录是 41 秒，来自隔壁班。', next: '给手机加上触屏方向键。', last: '修好了出口判定', files: [] },
  { t: '四栋教学楼一周用水调查', k: '研究报告', d: '12 月 06 日', art: 'water', s: 55, a: '哪栋楼最费水？为什么是周三？',
    body: '读了七天的水表，三号楼周三用水最多。查课表后发现，那天下午有两个班的实验课和一场社团活动。', next: '补上周末的数据。', last: '图表做完了', files: [] },
  { t: '社团活动照片批量重命名与重复文件整理脚本（保留原始拍摄日期）', k: '自动化脚本', d: '12 月 12 日', art: '', s: 89, a: '先预览新名字，再一次性改好。',
    body: '读取照片里的拍摄时间，按“日期_活动_序号”重命名；同名的文件先列出来，确认后再处理，不会直接覆盖。', next: '处理没有拍摄时间的截图。', last: '加上了改名预览', files: [5],
    code: 'for f in photos:\n  t = exif_time(f)\n  plan.append((f, f"{t:%m%d}_{event}_{i:03}"))\npreview(plan)' },
  { t: '图书借阅台', k: '实用工具', d: '11 月 28 日', art: '', s: 144, a: '追踪借阅、归还和逾期提醒。',
    body: '班级图书角的借阅记录原来写在纸上。现在扫书背面的条码就能登记，逾期三天会在班级群里提醒。', next: '导出每月借阅排行。', last: '加上了逾期提醒', files: [],
    code: '借阅  《三体》      07 号  12-02\n归还  《昆虫记》    15 号  12-04\n逾期  《小王子》    22 号  3 天' }
].map((x, i) => ({ ...x, id: i }));
const FILES = [
  ['雨量记录.csv', '表格', '8 KB', '今天 15:02', '日期,雨量(mm),风速(m/s)\n12-14,2.0,3.1\n12-15,7.4,5.8\n12-16,0.0,1.2\n12-17,18.6,6.4\n12-18,3.2,2.0'],
  ['试听笔记.md', '文档', '2 KB', '今天 16:20', '# 第二次试听\n\n小雨→大雨的切换太突然。\n试试把音量变化拆成四步：\n0.2 → 0.45 → 0.7 → 1.0'],
  ['桥面实验记录.txt', '文档', '4 KB', '昨天 19:14', '材料：A4 纸、两本书、一元硬币\n桥墩间距：20 cm\n\n平铺   2 枚\n折距 40mm  5 枚\n折距 26mm  9 枚'],
  ['走廊采样.wav', '音频', '12 MB', '12 月 18 日', '音频文件 · 44.1 kHz · 单声道 · 00:04\n\n样板只展示文件信息，不包含原始录音。'],
  ['课表检查.py', '脚本', '5 KB', '12 月 17 日', 'def conflicts(rows):\n    seen = {}\n    for r in rows:\n        key = (r.teacher, r.day, r.period)\n        if key in seen:\n            yield seen[key], r\n        seen[key] = r'],
  ['照片整理说明.md', '文档', '3 KB', '12 月 12 日', '1. 先运行 preview，检查新名字\n2. 同名文件会单独列出\n3. 确认后再执行 rename'],
  ['社团周报-第十二周-整理稿（含活动照片清单与下周分工）.docx', '文档', '46 KB', '12 月 08 日', 'Word 文档 · 6 页\n\n样板不渲染 Office 内容。']
];
const TASKS = [
  { t: '整理七天的雨量记录', h: '把日期和雨量整理成两列，空值写 0。' },
  { t: '为每段雨声选一个音色', h: '小雨用沙锤，大雨用鼓点，中间留一个过渡音色。' },
  { t: '找出课表里的冲突', h: '先找两条记录中相同的部分，再找不同的部分。', practice: true }
];
const S = { done: [true, true, false], featured: 0, pick: 1, filter: '', kind: '全部', sort: 'recent', grid: false, file: 0, step: 0, turns: [], hint: false, day: 4, state: '正常' };
try { Object.assign(S, JSON.parse(sessionStorage.getItem('zy04') || '{}')); } catch { }
const save = () => { try { sessionStorage.setItem('zy04', JSON.stringify({ done: S.done, featured: S.featured, grid: S.grid })); } catch { } };

/* ── 组件 ── */
const head = (title, right = '', idx = '') => `<div class="zy-head"><h2>${idx ? `<span class="zy-idx">${idx}</span>` : ''}${title}</h2>${right}</div>`;
const link = (href, text, ic = 'arrow') => `<a class="zy-link" href="#${href}">${text}${icon(ic)}</a>`;
const btn = (text, act, cls = '', ic = '') => `<button class="zy-btn ${cls}" data-act="${act}">${text}${ic ? icon(ic) : ''}</button>`;
const row = (x, act, sel = false) => `<a class="zy-row${sel ? ' sel' : ''}" ${act.startsWith('#') ? `href="${act}"` : `href="javascript:" data-act="${act}"`}>${seal(x.s, 's')}<b>${esc(x.t)}</b><small class="kind">${x.k}</small><time>${x.d}</time></a>`;
const plate = (x, cls = '') => x.art
  ? `<div class="zy-plate ${cls}" data-title="${esc(x.t)}">${art(x.art, x.id + 1)}${seal(x.s, 's', 'stamp keep')}</div>`
  : `<div class="zy-plate zy-plate--type ${cls}"><span class="k">${x.k}</span>${seal(x.s, 'l', 'keep')}${x.code ? `<pre>${esc(x.code)}</pre>` : ''}<span class="t">${esc(x.t)}</span></div>`;
const work = (x, n) => `<a class="work" href="#work/${x.id}">${plate(x)}<div class="cap"><h3>${esc(x.t)}</h3><span class="n">${String(n + 1).padStart(2, '0')}</span><small>${x.k}　·　${x.d}</small></div></a>`;

/* ── 页面 ── */
function home() {
  const p = W[S.featured], n = S.done.filter(Boolean).length;
  return `<div class="folio"><span class="zy-label"><b>我的空间</b>　　十二月 · 第三周</span>${btn('切换项目', 'switch', 'zy-btn--text zy-btn--sm', 'swap')}</div>
  <hr class="zy-rule zy-rule--heavy">
  <section class="hero">
    <div class="meta">
      <span class="zy-label">继续创作　·　${p.k}</span>
      <h1 class="${p.t.length > 8 ? 'long' : ''}">${esc(p.t)}</h1>
      <p class="lede">${p.a}</p>
      <dl class="resume"><dt>上次</dt><dd>${p.last}</dd><dt>下一步</dt><dd>${p.next}</dd><dt>编辑于</dt><dd>${p.d}</dd></dl>
      <div class="acts"><a class="zy-btn zy-btn--primary zy-btn--lg" href="#work/${p.id}">打开项目${icon('arrow')}</a>${btn('在电脑上继续', 'desk', 'zy-btn--lg', 'out')}</div>
    </div>
    <figure>${plate(p)}<figcaption><span>${p.art ? '示意画面，非运行截图' : '没有封面时，以标题与印记呈现'}</span><span>No. ${String(p.s).padStart(3, '0')}</span></figcaption></figure>
  </section>
  <hr class="zy-rule">
  <section class="desk">
    <div>${head('最近项目', link('projects', '全部项目'), '01')}<div class="zy-rows">${W.slice(0, 5).map(x => row(x, '#work/' + x.id)).join('')}</div></div>
    <aside class="tasks">${head('本周任务', `<span class="count">${n}<i>/</i>3</span>`, '02')}
      <progress class="zy-progress" max="3" value="${n}" aria-label="已完成 ${n} 项"></progress>
      ${TASKS.map((t, i) => `<button class="task" ${S.done[i] ? 'data-done' : ''} data-act="task:${i}"><span class="mark">${S.done[i] ? icon('check') : ''}</span><span>${t.t}</span><small>${S.done[i] ? '已完成' : t.practice ? '去练习' : '待完成'}</small></button>`).join('')}
      <p class="helper">${seal(5, 's', 'zy-seal--muted')}<span>学习助手只在你卡住时给提示，不替你完成，也不计入完成状态。</span></p>
    </aside>
  </section>
  <hr class="zy-rule">
  <section class="pick" aria-label="社团选刊">
    <a href="#work/${W[S.pick].id}" class="work" aria-label="${esc(W[S.pick].t)}">${plate(W[S.pick])}</a>
    <div><span class="zy-label">社团选刊　·　第 12 期</span><blockquote style="margin-top:18px">“${W[S.pick].a}”</blockquote><p>${esc(W[S.pick].t)}　·　${W[S.pick].k}</p></div>
    <aside><p>${W[S.pick].body.slice(0, 56)}……</p><div class="acts" style="display:flex;gap:16px;align-items:center">${link('work/' + W[S.pick].id, '阅读全文')}${btn('换一件', 'cycle', 'zy-btn--text zy-btn--sm')}</div></aside>
  </section>`;
}

function gallery() {
  const kinds = ['全部', ...new Set(W.map(x => x.k))];
  const list = W.filter(x => S.kind === '全部' || x.k === S.kind);
  return `<header class="pagehead"><div><span class="zy-label">作品展　·　冬季号</span><h1>从一个问题，到一件作品</h1><p>一座纸桥、一份课表、一场被记录的雨。这里的每一件，都是同学用 AI 回答了自己的问题。</p></div><span class="zy-sm">${W.length} 件 · 本期策展：社团编辑组</span></header>
  <div class="filters"><div class="zy-chips" role="group" aria-label="按类型">${kinds.map(k => `<button data-act="kind:${k}" aria-pressed="${S.kind === k}">${k}<sup>${k === '全部' ? W.length : W.filter(x => x.k === k).length}</sup></button>`).join('')}</div></div>
  <section class="exhibit">${list.map(work).join('') || `<div class="zy-empty" style="grid-column:1/-1">${seal(2, 'm')}<p>这一类还没有作品。</p></div>`}</section>`;
}

function detail(id) {
  const p = W[id]; if (!p) return gallery();
  const nx = W[(id + 1) % W.length];
  return `<a class="zy-link" href="#gallery" style="margin-bottom:22px">${icon('back')}作品展</a>
  <div class="reading">
    <aside class="side">${seal(p.s, 'l', 'enter')}<dl><div><dt>类型</dt><dd>${p.k}</dd></div><div><dt>更新</dt><dd>${p.d}</dd></div><div><dt>文件</dt><dd>${p.files.length} 个</dd></div><div><dt>印记</dt><dd class="zy-num">No. ${String(p.s).padStart(3, '0')}</dd></div></dl></aside>
    <article>
      <h1>${esc(p.t)}</h1>
      <figure>${plate(p)}<figcaption><span>${p.art ? '示意画面，非运行截图' : '没有图片的作品，以标题、印记和内容摘录呈现'}</span><span>图 1</span></figcaption></figure>
      <p class="lead" id="s1">${p.a}</p>
      <p class="body">${p.body}</p>
      <h2 id="s2">创作过程</h2>
      <ol class="process">${[['提出问题', '第 1 天'], ['和 AI 一起拆解', '第 2 天'], ['第一版完成', '第 4 天'], [p.last, p.d]].map((s, i) => `<li>${seal(p.s + i, 's', i === 3 ? '' : 'zy-seal--muted')}<span>${s[0]}</span><small>${s[1]}</small></li>`).join('')}</ol>
      <h2 id="s3">下次试试</h2><p class="body">${p.next}</p>
      <div class="nextwork"><span class="zy-label">下一件</span><a class="zy-link" href="#work/${nx.id}">${esc(nx.t)}${icon('arrow')}</a></div>
    </article>
    <nav class="toc-wrap"><div class="toc" style="position:sticky;top:96px"><span class="zy-label">本页</span><a href="javascript:" data-act="jump:s1" aria-current="true">作品说明</a><a href="javascript:" data-act="jump:s2">创作过程</a><a href="javascript:" data-act="jump:s3">下次试试</a></div></nav>
  </div>`;
}

function projects() {
  return `<header class="pagehead"><div><span class="zy-label">项目</span><h1>我的项目</h1></div><span class="zy-sm">${W.length} 个项目 · 2 个有新改动</span></header>
  <div class="toolbar"><label class="zy-field">${icon('search')}<input class="zy-input" type="search" placeholder="搜索名称或类型" aria-label="搜索名称或类型" value="${esc(S.filter)}"></label>
  <select class="zy-select" id="sort" aria-label="排序"><option value="recent">最近修改</option><option value="name" ${S.sort === 'name' ? 'selected' : ''}>按名称</option></select>
  <div class="zy-seg" role="group" aria-label="视图"><button data-act="grid:0" aria-pressed="${!S.grid}" aria-label="列表">${icon('list')}</button><button data-act="grid:1" aria-pressed="${S.grid}" aria-label="网格">${icon('grid')}</button></div></div>
  <div id="results"></div>`;
}
function results() {
  const q = S.filter.trim().toLowerCase();
  let list = W.filter(x => (x.t + x.k).toLowerCase().includes(q));
  if (S.sort === 'name') list = [...list].sort((a, b) => a.t.localeCompare(b.t, 'zh-CN'));
  $('#results').innerHTML = !list.length
    ? `<div class="zy-empty">${seal(7, 'm')}<p>没有找到“${esc(S.filter)}”。</p>${btn('清除搜索', 'reset', 'zy-btn--sm')}</div>`
    : S.grid ? `<div class="projgrid">${list.map(work).join('')}</div>`
      : `<div class="listhead"><span></span><span>名称</span><span>类型</span><span>修改</span></div>${list.map(x => row(x, '#work/' + x.id)).join('')}`;
}

function files() {
  const f = FILES[S.file];
  return `<header class="pagehead"><div><span class="zy-label">文件</span><h1>我的文件</h1></div><span class="zy-sm">${FILES.length} 个文件 · 12.1 MB</span></header>
  <div class="files"><div>${FILES.map((x, i) => `<a class="zy-row${i === S.file ? ' sel' : ''}" href="javascript:" data-act="file:${i}" style="grid-template-columns:20px minmax(0,1fr) auto auto">${icon('file')}<b>${esc(x[0])}</b><small class="kind">${x[1]}</small><time>${x[2]}</time></a>`).join('')}</div>
  <aside class="preview" aria-live="polite"><span class="zy-label">${f[1]}　·　${f[2]}　·　${f[3]}</span><h2>${esc(f[0])}</h2><pre>${esc(f[4])}</pre><div style="display:flex;gap:10px">${btn('下载', 'toast:样板不提供下载', 'zy-btn--sm')}${btn('在电脑上打开', 'desk', 'zy-btn--sm zy-btn--text', 'out')}</div></aside></div>`;
}

const PROMPTS = ['周三第 2 节，下面两条记录能同时成立吗？用一句话说出哪里冲突。', '再想一个反例：如果把其中一节挪到第 3 节，还算冲突吗？为什么？', '练习完成。你先说清了规则，又用反例检查了它。'];
function practice() {
  const done = S.step >= 2;
  return `<a class="zy-link" href="#home" style="margin-bottom:10px">${icon('back')}我的空间</a>
  <div class="practice">
    <section class="brief"><span class="zy-label">对话任务　·　本周第 3 项</span><h1>找出课表里的冲突</h1>
      <p style="color:var(--zy-ink-2)">读一读这张课表片段。只看数据，不用写代码。</p>
      <table><thead><tr><th>班级</th><th>时间</th><th>课程</th><th>教师</th></tr></thead><tbody>
        <tr class="${S.hint ? 'hit' : ''}"><td>七年级一班</td><td>周三 · 2</td><td>数学</td><td>教师 A</td></tr>
        <tr class="${S.hint ? 'hit' : ''}"><td>七年级二班</td><td>周三 · 2</td><td>数学</td><td>教师 A</td></tr>
        <tr><td>七年级三班</td><td>周三 · 3</td><td>物理</td><td>教师 B</td></tr></tbody></table>
      <div>${btn(S.hint ? '收起提示' : '学习助手 · 给我一点提示', 'hint', 'zy-btn--text zy-btn--sm')}
      <div class="hint ${S.hint ? 'on' : ''}"><div><p class="zy-note" style="margin-top:10px">先找两条记录中相同的部分，再找不同的部分。什么人无法同时出现在两个地方？</p></div></div></div>
    </section>
    <section class="dialogue" aria-live="polite">
      <div class="steps"><span>第 ${Math.min(S.step + 1, 2)} / 2 轮</span><i class="${S.step >= 1 ? 'on' : ''}"></i><i class="${S.step >= 2 ? 'on' : ''}"></i><span style="margin-left:auto">本地规则演示，非真实 AI，不计成绩</span></div>
      ${S.turns.map(t => `<div class="turn ${t.me ? 'me' : ''} ${t.fresh ? 'new' : ''}"><span class="who">${t.me ? '我' : '任务'}</span><div><p>${esc(t.text)}</p>${t.fb ? `<p class="fb">${t.fb}</p>` : ''}</div></div>`).join('')}
      <div class="turn new"><span class="who">任务</span><p>${PROMPTS[S.step]}</p></div>
      ${done ? `<div class="answer"><div class="row"><span class="zy-status" data-s="ok">已记录完成（样板）</span>${btn('重新练习', 'redo', 'zy-btn--sm')}</div></div>`
      : `<form class="answer" data-form="answer"><label class="vh" for="ans">你的回答</label><textarea id="ans" placeholder="写下你的判断和原因……"></textarea><div class="row"><span class="err" role="status"></span><button class="zy-btn zy-btn--primary" type="submit">提交回答${icon('arrow')}</button></div></form>`}
    </section>
  </div>`;
}
function submitAnswer(text) {
  const ok = S.step === 0 ? /老师|教师|A/.test(text) && /同时|同一|同节|第.?2|时间|两个班/.test(text) : /不|没|无/.test(text) && /时间|错开|不同|第.?3/.test(text);
  S.turns.forEach(t => t.fresh = false);
  if (!ok) { $('.answer .err').textContent = S.step ? '说说时间错开以后，你的判断是什么。' : '请说清是哪位老师，以及时间有什么关系。'; $('#ans').focus(); return; }
  S.turns.push({ text: PROMPTS[S.step], me: false }, { text, me: true, fresh: true, fb: S.step ? '对。冲突需要同一资源、同一时间。' : '对。同一位老师不能同一节出现在两个班。' });
  S.step++;
  if (S.step >= 2) { S.done[2] = true; save(); toast('第 3 项任务已完成（样板）'); }
  render(false); const t = $('#ans'); if (t) t.focus();
}

function usage() {
  const v = [4, 12, 7, 0, 16, 6, 9], sum = v.reduce((a, b) => a + b);
  return `<header class="pagehead"><div><span class="zy-label">用量</span><h1>本周用了多少</h1></div><span class="zy-sm">12 月 15 日 – 21 日</span></header>
  <div class="usage"><section><div class="figure"><span class="big zy-num">${sum}</span><span class="zy-sm">次请求<br>比上周少 6 次</span></div>
    <div class="bars" role="group" aria-label="每日请求次数">${v.map((x, i) => `<button style="--v:${x / 16 * 86}%" data-act="day:${i}" aria-pressed="${S.day === i}" aria-label="周${'一二三四五六日'[i]} ${x} 次"><b>${x}</b><i></i></button>`).join('')}</div>
    <div class="days">${[...'一二三四五六日'].map(d => `<span>周${d}</span>`).join('')}</div>
    <p class="zy-sm" style="margin-top:20px">周${'一二三四五六日'[S.day]}：${v[S.day]} 次。${v[S.day] ? '多数用在项目创作。' : '这一天没有使用。'}</p></section>
  <aside>${head('按用途', '', '01')}<div class="split">${[['项目创作', 24], ['学习助手', 18], ['对话任务', 12]].map(([t, n]) => `<div class="zy-row"><span><b>${t}</b><div class="meter"><i style="width:${n / sum * 100}%"></i></div></span><time>${n} 次</time></div>`).join('')}</div>
  <p class="zy-sm" style="margin-top:18px">额度按次计算，与模型无关。示例数据，不涉及实际计费。</p></aside></div>`;
}

function library() {
  const cs = getComputedStyle(root), c = k => cs.getPropertyValue('--zy-' + k).trim();
  const sw = ['bg', 'bg-2', 'bg-3', 'bg-4', 'ink', 'ink-2', 'ink-3', 'spot', 'ok', 'warn', 'err'];
  const fl = { 'no-art': '隐藏作品画面', 'no-seal': '隐藏作品印记', still: '静止（关闭动效）', gray: '灰度' };
  return `<header class="pagehead"><div><span class="zy-label">视觉库　·　04</span><h1>墨与纸</h1><p>一套颜色、一组字体、一枚印记。界面只用墨色深浅，颜色留给作品。</p></div></header>
  <div class="spec">
    <section class="full">${head('排版密度', '<a class="zy-link" id="pui" href="pui.html">对照平台组件 →</a>')}<div class="flags"><div class="zy-seg" role="group" aria-label="排版密度">${['auto','roomy','compact'].map((v,i)=>`<button data-act="density:${v}" aria-pressed="${root.dataset.density===v}">${['随风格','舒展','紧凑'][i]}</button>`).join('')}</div><span class="zy-sm">${link('projects','查看项目列表')}</span></div></section>
    <section class="full">${head('压力测试', '<span class="zy-sm">开关对整个样板生效，切回其他页面检查</span>', '00')}<div class="flags">${Object.entries(fl).map(([k, n]) => `<label class="zy-check"><input type="checkbox" data-flag="${k}" ${root.classList.contains(k) ? 'checked' : ''}>${n}</label>`).join('')}</div></section>
    <section class="full">${head('色彩', '<span class="zy-sm">同一色相分层，朱砂每屏最多两处</span>', '01')}<div class="swatches">${sw.map(k => `<div><span style="--c:var(--zy-${k})"></span>${k}<code>${c(k)}</code></div>`).join('')}</div></section>
    <section>${head('字阶', '', '02')}<div class="scale">
      <div><code>display</code><span style="font:var(--zy-head-w) 44px/1.1 var(--zy-head);letter-spacing:.06em">山谷听雨</span></div>
      <div><code>h1 · 34–52</code><span style="font:var(--zy-head-w) 30px/1.2 var(--zy-head)">从一个问题，到一件作品</span></div>
      <div><code>h2 · 21–25</code><span style="font:var(--zy-head-w) 22px var(--zy-head)">最近项目</span></div>
      <div><code>body · 15</code><span>正文用黑体，行高 1.75，一行不超过 36 个字。</span></div>
      <div><code>small · 13.5</code><small>辅助信息、时间、类型</small></div>
      <div><code>label · 12</code><span class="zy-label">眉题　·　字距 0.18em</span></div></div></section>
    <section>${head('印记', '<span class="zy-sm">骨架由种子决定，颜色永远是墨</span>', '03')}
      <div class="sizes">${seal(3, 'l')}<div style="width:96px">${seal(3, 'm')}</div><div style="width:32px">${seal(3, 's')}</div><div style="width:16px">${seal(3, 's')}</div></div>
      <div class="seals">${[3, 8, 13, 21, 34, 55, 89, 144].map(s => seal(s, 's')).join('')}</div>
      <p class="zy-sm">圆、方、菱、双线四种内核。小印记保留内核和落点，放大后才显示经线与刻度。</p></section>
    <section>${head('操作', '', '04')}<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">${btn('打开项目', 'toast:主操作', 'zy-btn--primary', 'arrow')}${btn('项目文件', 'toast:次操作')}${btn('在电脑上继续', 'toast:外部', '', 'out')}<button class="zy-btn" disabled>已保存</button>${link('library', '文字链接')}</div>
      <p class="zy-sm">悬停上浮 1.5px，按下回落；箭头沿方向轻移。每屏只有一个实心按钮。</p></section>
    <section>${head('项目行与状态', '', '05')}<div class="zy-seg" role="group" aria-label="状态">${['正常', '加载', '空白', '出错'].map(s => `<button data-act="state:${s}" aria-pressed="${S.state === s}">${s}</button>`).join('')}</div>
      <div class="states" id="spec">${specimen()}</div></section>
  </div>`;
}
function specimen() {
  return ({
    正常: row(W[6], '#work/6') + row(W[0], '#work/0'),
    加载: `<div role="status" aria-label="正在读取" style="display:grid;gap:14px;padding:12px 0"><div class="zy-skel" style="width:70%"></div><div class="zy-skel" style="width:45%"></div></div>`,
    空白: `<div class="zy-empty">${seal(1, 'm')}<p>还没有项目。从一个问题开始。</p>${link('gallery', '看看社团作品')}</div>`,
    出错: `<div class="zy-note" style="border-color:var(--zy-err)"><span class="zy-status" data-s="err">暂时无法读取项目</span><p style="margin:8px 0 12px">网络中断或服务正在重启。已保存的内容不会丢失。</p>${btn('重试', 'state:正常', 'zy-btn--sm')}</div>`
  })[S.state];
}

/* ── 浮层与提示 ── */
const dlg = $('dialog');
function modal(title, html, foot = '') {
  dlg.innerHTML = `<header><h2>${title}</h2><button class="zy-btn zy-btn--icon" data-act="close" aria-label="关闭">${icon('close')}</button></header><section>${html}</section>${foot ? `<footer>${foot}</footer>` : ''}`;
  dlg.querySelector('h2').id = 'dlgTitle';
  if (!dlg.open) dlg.showModal(); else dlg.querySelector('footer button:last-child')?.focus();
}
let tt; function toast(t) { const el = $('.zy-toast'); el.textContent = t; el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 2200); }
function deskModal(step = 0) {
  const p = W[S.featured];
  const st = [['wait', '等待电脑上的 DSH 插件连接'], ['ok', '插件已连接 · 社团电脑 03'], ['ok', '电脑已接收，请在桌面继续']][step];
  modal('在电脑上继续', `<p>把「${esc(p.t)}」的名称和下一步交给电脑上的 DSH。不会发送练习对话或个人文件。</p>
    <dl class="resume" style="display:grid;grid-template-columns:auto 1fr;gap:8px 18px;margin:0;font-size:14px"><dt class="zy-mute">设备</dt><dd style="margin:0">社团电脑 03</dd><dt class="zy-mute">范围</dt><dd style="margin:0">项目名称、下一步说明</dd><dt class="zy-mute">状态</dt><dd style="margin:0"><span class="zy-status" data-s="${st[0]}">${st[1]}</span></dd></dl>
    <p class="zy-note">已授权不等于在线，在线不等于已接收。样板只模拟状态，不发送任何数据。</p>`,
    step === 0 ? btn('取消', 'close', 'zy-btn--text') + btn('模拟插件上线', 'desk:1', 'zy-btn--primary')
      : step === 1 ? btn('取消', 'close', 'zy-btn--text') + btn('交给电脑', 'desk:2', 'zy-btn--primary', 'out') : btn('好', 'close', 'zy-btn--primary'));
}

/* ── 路由 ── */
const PAGES = { home: '我的空间', gallery: '作品展', projects: '项目', files: '文件', practice: '练习', usage: '用量', library: '视觉库' };
let route = 'home';
function render(animate = true) {
  const [k, id] = location.hash.slice(1).split('/');
  route = Object.hasOwn(PAGES,k) || k === 'work' ? k : 'home';
  if (dlg.open) dlg.close();
  $$('.zy-nav a').forEach(a => a.getAttribute('href') === '#' + (route === 'work' ? 'gallery' : route) ? a.setAttribute('aria-current','page') : a.removeAttribute('aria-current'));
  document.title = '智衍 · ' + (PAGES[route] || W[+id]?.t || '作品');
  root.dataset.page = route;
  main.innerHTML = { home, gallery, projects, files, practice, usage, library, work: () => detail(+id || 0) }[route]();
  if ($('#results')) results();
  syncLab();
  if (animate && !document.startViewTransition) { main.classList.remove('swap'); void main.offsetWidth; main.classList.add('swap'); }
}
function syncLab(){
  const {theme,lang,density}=root.dataset;
  if ($('#pui')) $('#pui').href='pui.html?'+new URLSearchParams({theme,lang,density});
}
const still = () => root.classList.contains('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
function go(fn) {
  // 连点切页：新的过渡会跳过上一个，跳过不是错误，吞掉它的 Promise 拒绝
  if (document.startViewTransition && !still()) {
    const vt = document.startViewTransition(fn); vt.ready.catch(() => { }); vt.finished.catch(() => { });
  } else fn();
}

/* ── 事件 ── */
document.addEventListener('click', e => {
  if(e.target.closest('a[href="#main"]')){e.preventDefault();main.focus();scrollTo(0,0);return;}
  const t = e.target.closest('[data-act]'); if (!t) return;
  const [a, v] = t.dataset.act.split(/:(.*)/s); const i = +v;
  if (t.tagName === 'A') e.preventDefault();
  switch (a) {
    case 'density': root.dataset.density=v; $$('[data-act^="density:"]').forEach(b=>b.setAttribute('aria-pressed',b===t)); syncLab(); try{localStorage.setItem('zy04.density',v)}catch{} break;
    case 'switch': go(() => { S.featured = [0, 3, 6][([0, 3, 6].indexOf(S.featured) + 1) % 3]; save(); render(false); $('[data-act=switch]')?.focus({preventScroll:true}); }); break;
    case 'cycle': go(() => { S.pick = S.pick === 1 ? 2 : S.pick === 2 ? 5 : 1; render(false); $('[data-act=cycle]')?.focus({preventScroll:true}); }); break;
    case 'task': if (TASKS[i].practice && !S.done[i]) { location.hash = 'practice'; break; }
      modal(TASKS[i].t, `<p>${TASKS[i].h}</p><p class="zy-sm">样板只演示任务状态，不提交成绩。</p>`, btn(S.done[i] ? '标记为未完成' : '标记完成', 'done:' + i, 'zy-btn--primary')); break;
    case 'done': S.done[i] = !S.done[i]; save(); dlg.close(); render(false); $$('.task')[i].focus(); break;
    case 'desk': v ? deskModal(i) : deskModal(0); break;
    case 'close': dlg.close(); break;
    case 'kind': S.kind = v; go(() => {render(false);$('.zy-chips [aria-pressed=true]')?.focus({preventScroll:true});}); break;
    case 'grid': S.grid = !!i; save(); $$('.zy-seg [data-act^=grid]').forEach(b => b.setAttribute('aria-pressed', b === t)); go(results); break;
    case 'reset': S.filter = ''; $('input[type=search]').value = ''; results(); $('input[type=search]').focus(); break;
    case 'file': S.file = i; render(false); $$('.files .zy-row')[i].focus(); break;
    case 'hint': S.hint = !S.hint; t.textContent = S.hint ? '收起提示' : '学习助手 · 给我一点提示'; $('.hint').classList.toggle('on', S.hint); $$('.brief tbody tr').slice(0, 2).forEach(r => r.classList.toggle('hit', S.hint)); break;
    case 'redo': S.step = 0; S.turns = []; S.hint = false; render(false); break;
    case 'day': S.day = i; render(false); $$('.bars button')[i].focus(); break;
    case 'state': S.state = v; $('#spec').innerHTML = specimen(); $$('.zy-seg [data-act^=state]').forEach(b => b.setAttribute('aria-pressed', b.dataset.act === 'state:' + v)); break;
    case 'jump': document.getElementById(v)?.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' }); break;
    case 'toast': toast(v); break;
    case 'theme': setTheme(root.dataset.theme === 'paper' ? 'ink' : 'paper'); break;
    case 'lang': setLang(root.dataset.lang === 'lab' ? 'book' : 'lab'); break;
  }
});
document.addEventListener('submit', e => { if (e.target.dataset.form === 'answer') { e.preventDefault(); const v = $('#ans').value.trim(); if (v) submitAnswer(v); else { $('.answer .err').textContent = '先写下你的判断。'; } } });
document.addEventListener('input', e => { if (e.target.type === 'search') { S.filter = e.target.value; results(); } });
document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'sort') { S.sort = el.value; results(); }
  if (el.dataset.flag) { root.classList.toggle(el.dataset.flag, el.checked); try { localStorage.setItem('zy04.flags', JSON.stringify(Object.keys({ 'no-art': 1, 'no-seal': 1, still: 1, gray: 1 }).filter(k => root.classList.contains(k)))); } catch { } }
});
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

function setTheme(t) { go(() => { root.dataset.theme = t; $('[data-act=theme]').innerHTML = icon(t === 'paper' ? 'moon' : 'sun'); $('[data-act=theme]').setAttribute('aria-label', t === 'paper' ? '切换到墨色' : '切换到纸色'); if (route === 'library') render(false); }); try { localStorage.setItem('zy04.theme', t); } catch { } }
function setLang(l) { go(() => { root.dataset.lang = l; $('[data-act=lang]').textContent = l === 'lab' ? '实验室' : '画册'; syncLab(); }); try { localStorage.setItem('zy04.lang', l); } catch { } }

window.addEventListener('hashchange', () => go(() => { render(false); scrollTo(0, 0); main.focus({ preventScroll: true }); }));
$('.zy-brand').insertAdjacentHTML('afterbegin', seal(1, 'm', 'keep'));
$('.zy-nav').innerHTML = Object.entries(PAGES).map(([k, n]) => `<a href="#${k}">${n}</a>`).join('');
let saved = {}; try { saved = { t: localStorage.getItem('zy04.theme'), l: localStorage.getItem('zy04.lang'), f: JSON.parse(localStorage.getItem('zy04.flags') || '[]') }; } catch { }
const qs = new URLSearchParams(location.search);
root.dataset.density='auto';
try{root.dataset.density=qs.get('density')||localStorage.getItem('zy04.density')||'auto'}catch{}
if (qs.has('theme')) saved = { t: qs.get('theme'), l: qs.get('lang'), f: (qs.get('flags') || '').split(/[+\s]/).filter(Boolean) };
root.dataset.theme = saved.t || 'ink'; root.dataset.lang = saved.l || 'book'; (saved.f || []).forEach(f => root.classList.add(f));
$('[data-act=theme]').innerHTML = icon(root.dataset.theme === 'paper' ? 'moon' : 'sun');
$('[data-act=lang]').textContent = root.dataset.lang === 'lab' ? '实验室' : '画册';
render(false);
