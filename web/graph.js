/* 知识星图（演示页）· 交互
 *
 * 目标：让人一眼看懂"从什么是 AI 长出去"这件事，并验证三件交互是否成立 ——
 *   1) 整张网能拖能缩，手机默认退成列表；
 *   2) 点节点滑出内容卡（学什么 / 小测 / 去任务中心）；
 *   3) "下一步"能按前置算出来。
 *
 * 演示数据写死在下面：16 个节点、6 个领域。真数据将来从 /api/graph 来，字段同名。
 * 零依赖；星空用 canvas 画一次（不跑 rAF 循环），漂移交给 CSS。
 */
(function () {
  'use strict';

  var DOMS = { R: '起点', A: '工具与选型', B: '沟通与提示', C: '动手创造', D: '信息素养与判断', E: '原理与边界', F: '协作与工程' };

  // status: done = 练过（任务交了）· learned = 学过（小测过了）· locked = 还没学
  var NODES = [
    { id: 'R-00', dom: 'R', level: '起点', x: 760, y: 80, status: 'done',
      name: '什么是 AI',
      one: 'AI 不是更聪明的搜索，它是从大量例子里学规律、然后去猜的程序。',
      learned: '能举出一个 AI 在「预测」的例子，并说出它和「查资料」的区别。',
      doc: 1, slides: 1, video: 1, task: '让 AI 解释它自己，并抓出它说错的一处', min: 5, taskDone: 1,
      pre: [], rel: [] },

    { id: 'A-01', dom: 'A', level: 'L1', x: 520, y: 230, status: 'done',
      name: '四类 AI 各自擅长什么',
      one: '同样的需求，交给四类 AI，结果完全不同 —— 先认清它是哪一类。',
      learned: '给你手上的一个任务，能挑对一类 AI，并说出为什么不选另外三类。',
      doc: 1, slides: 1, video: 0, task: '同一个需求，先给聊天 AI，再给画图 AI，比较结果', min: 8, taskDone: 1,
      pre: ['R-00'], rel: [] },
    { id: 'A-02', dom: 'A', level: 'L1', x: 392, y: 382, status: 'learned',
      name: '按任务挑一个 AI',
      one: '别问「哪个 AI 最好」，问「这件事要它读、要它画，还是要它跑」。',
      learned: '能按「要输入什么、要输出什么」两个问题，把候选缩到 1~2 个。',
      doc: 1, slides: 1, video: 0, task: '为三个不同任务各挑一个 AI，写下理由', min: 6, taskDone: 0,
      pre: ['A-01'], rel: ['D-02'] },
    { id: 'A-03', dom: 'A', level: 'L1', x: 300, y: 548, status: 'locked',
      name: '免费、付费与隐私',
      one: '免费的那部分，通常是你用内容在付账 —— 先弄清哪句话不该发出去。',
      learned: '能说出至少两类不该发给公开 AI 的信息，并在产品里找到隐私说明。',
      doc: 1, slides: 0, video: 0, task: '检查你常用 AI 的隐私设置，改掉一项', min: 6, taskDone: 0,
      pre: ['A-02'], rel: [] },

    { id: 'B-01', dom: 'B', level: 'L1', x: 712, y: 252, status: 'done',
      name: '把要求说成一句话',
      one: '说得含糊，它就只能猜；把「要什么、给谁看、多长」一次说清。',
      learned: '能把一句模糊需求，改写成含目标、对象、限制的一句话。',
      doc: 1, slides: 1, video: 0, task: '把「帮我写个介绍」改成一句能直接用的需求', min: 5, taskDone: 1,
      pre: ['R-00'], rel: [] },
    { id: 'B-02', dom: 'B', level: 'L1', x: 610, y: 404, status: 'learned',
      name: '给它一个例子',
      one: '它靠模仿 —— 给一个你满意的样例，比堆一百字形容词有效。',
      learned: '能用「照这个风格」的方式，让输出接近你给的样子。',
      doc: 1, slides: 1, video: 0, task: '给三种你喜欢的文案风格，各让 AI 仿写一条', min: 8, taskDone: 0,
      pre: ['B-01'], rel: ['C-01'] },
    { id: 'B-03', dom: 'B', level: 'L2', x: 540, y: 566, status: 'locked',
      name: '第一版能跑，第二版好用',
      one: '别指望一次说全；把「哪里不对」拆成一条具体修改，一轮一轮收。',
      learned: '能连续三轮只改一个点，说清每轮改了什么、为什么。',
      doc: 1, slides: 1, video: 0, task: '拿第一版结果，做三轮定向修改', min: 10, taskDone: 0,
      pre: ['B-02'], rel: ['C-02'] },

    { id: 'C-01', dom: 'C', level: 'L1', x: 952, y: 236, status: 'done',
      name: '做出第一个网页',
      one: '不用先学编程：把「我要一个能点的东西」说清楚，它就能给你一个文件。',
      learned: '能在工作台里做出一个能打开的网页，并说出它是怎么被生成的。',
      doc: 1, slides: 1, video: 1, task: '做一个只有一屏的个人主页', min: 15, taskDone: 1,
      pre: ['R-00'], rel: [] },
    { id: 'C-02', dom: 'C', level: 'L1', x: 1052, y: 394, status: 'learned',
      name: '报错就原样贴回去',
      one: '报错是它给你的一条线索，不是你失败的证据 —— 原样贴回去就行。',
      learned: '遇到报错时，能定位到哪一行，并把完整错误信息交给 AI。',
      doc: 1, slides: 1, video: 0, task: '故意改坏一个网页，再把它修好', min: 10, taskDone: 0,
      pre: ['C-01'], rel: [] },
    { id: 'C-03', dom: 'C', level: 'L2', x: 1132, y: 556, status: 'locked',
      name: '从模板改成自己的',
      one: '「能用」和「我的」差三处小改动：换内容、换样式、加一个自己的功能。',
      learned: '能把一个模板改成解决自己问题的版本，并说清改了哪三处。',
      doc: 1, slides: 1, video: 0, task: '把一个模板改成班级能用的工具', min: 20, taskDone: 0,
      pre: ['C-02'], rel: [] },

    { id: 'D-01', dom: 'D', level: 'L1', x: 1172, y: 216, status: 'done',
      name: 'AI 会一本正经说错',
      one: '它说得越顺，越要警惕 —— 流畅是它的默认风格，不是正确的证据。',
      learned: '能举出一个 AI 编造细节的例子，并说出你当时凭什么起疑。',
      doc: 1, slides: 1, video: 1, task: '让它讲一个你熟悉领域的事实，抓一处错', min: 8, taskDone: 1,
      pre: ['R-00'], rel: ['E-01'] },
    { id: 'D-02', dom: 'D', level: 'L1', x: 1300, y: 372, status: 'locked',
      name: '同一个问题问两次',
      one: '两次答案不一样的地方，就是最该去查的地方。',
      learned: '能用「换问法 + 找原始来源」两条路，验证一个说法。',
      doc: 1, slides: 1, video: 0, task: '验证一个 AI 给的数据，找到原始出处', min: 10, taskDone: 0,
      pre: ['D-01'], rel: ['A-02', 'E-01'] },
    { id: 'D-03', dom: 'D', level: 'L2', x: 1390, y: 532, status: 'locked',
      name: '什么时候不该信 AI',
      one: '涉及具体人、具体钱、具体健康的事，AI 只能当草稿，不能当结论。',
      learned: '能列出三类必须人工复核的场景，并说出原因。',
      doc: 1, slides: 1, video: 0, task: '给三个真实场景标「能信 / 只能当草稿 / 别用」', min: 8, taskDone: 0,
      pre: ['D-02'], rel: [] },

    { id: 'E-01', dom: 'E', level: 'L2', x: 800, y: 548, status: 'locked',
      name: '它为什么在「猜」',
      one: '它不是在「想」，是在根据前文猜下一个最可能的词，一个接一个。',
      learned: '能用自己的话解释「为什么它有时会接着错下去」。',
      doc: 1, slides: 1, video: 0, task: '让它续写同一句话十次，看它每次怎么选', min: 10, taskDone: 0,
      pre: ['R-00'], rel: [] },
    { id: 'E-02', dom: 'E', level: 'L3', x: 736, y: 712, status: 'locked',
      name: '训练 / 微调 / RAG',
      one: '训练是出生，微调是上学，RAG 是开卷考试 —— 三个词管三件不同的事。',
      learned: '能用自己的话说明三者各解决什么问题，并举一个 RAG 的例子。',
      doc: 1, slides: 0, video: 0, task: '让它用你熟悉的领域解释三者的差别', min: 12, taskDone: 0,
      pre: ['E-01'], rel: [] },

    { id: 'F-01', dom: 'F', level: 'L2', x: 1042, y: 720, status: 'locked',
      name: '把作品发出去',
      one: '作品只有被别人打开过，才算真的做完了。',
      learned: '能把一个作品发布到广场，并写清一句话说明它是什么。',
      doc: 1, slides: 0, video: 0, task: '发布你的第一个作品，请一个人试玩', min: 10, taskDone: 0,
      pre: ['C-03'], rel: [] }
  ];

  var byId = {};
  NODES.forEach(function (n) { byId[n.id] = n; });

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  var page = $('.g-page');
  var stage = $('#stage');
  var viewport = $('#viewport');
  var world = $('#world');
  var svg = $('#edges');
  var nodesBox = $('#nodes');
  var panel = $('#panel');
  var scrim = $('#scrim');
  var listBox = $('#list');

  var W = 1520, H = 800;
  var scale = 1, tx = 0, ty = 0;
  var selected = null, hovered = null;
  var filterDom = 'all', onlyLearned = false;
  var MIN_S = 0.42, MAX_S = 2;

  /* ── 画节点与连线 ─────────────────────────────────── */
  var STATUS_TXT = { done: '已练', learned: '学过', locked: '还没学' };

  function buildNodes() {
    var frag = document.createDocumentFragment();
    NODES.forEach(function (n) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'g-node st-' + n.status;
      b.dataset.id = n.id;
      b.dataset.dom = n.dom;
      b.style.left = n.x + 'px';
      b.style.top = n.y + 'px';
      b.setAttribute('aria-label', n.name + '，' + DOMS[n.dom] + '，' + STATUS_TXT[n.status]);
      b.innerHTML =
        '<span class="nm">' + esc(n.name) + '</span>' +
        '<span class="mt"><span class="dt"></span>' + esc(n.level) + ' · ' + STATUS_TXT[n.status] + '</span>';
      b.addEventListener('click', function () {
        if (moved > 5) return;
        select(n.id);
      });
      b.addEventListener('mouseenter', function () { hovered = n.id; highlight(); });
      b.addEventListener('mouseleave', function () { hovered = null; highlight(); });
      b.addEventListener('focus', function () { hovered = n.id; highlight(); });
      b.addEventListener('blur', function () { if (hovered === n.id) { hovered = null; highlight(); } });
      frag.appendChild(b);
    });
    nodesBox.appendChild(frag);
  }

  // 卡片半宽/半高（世界单位）。以前这里写死"两端各缩 58/64"，
  // 竖直方向的边会冲过卡片、停在半空 —— 看着像连线断了。
  function halfOf(n) { return n.id === 'R-00' ? { w: 105, h: 26 } : { w: 88, h: 24 }; }
  // 沿着方向 u 走多远才离开矩形（射线与矩形求交）
  function exitDist(u, hw, hh) {
    var tx = Math.abs(u[0]) > 1e-6 ? hw / Math.abs(u[0]) : Infinity;
    var ty = Math.abs(u[1]) > 1e-6 ? hh / Math.abs(u[1]) : Infinity;
    return Math.min(tx, ty);
  }

  function pathOf(a, b, rel) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / len, uy = dy / len;
    var ha = halfOf(a), hb = halfOf(b);
    var da = Math.min(exitDist([ux, uy], ha.w, ha.h) + 6, len * 0.45);
    var db = Math.min(exitDist([ux, uy], hb.w, hb.h) + 8, len * 0.45);
    var sx = a.x + ux * da, sy = a.y + uy * da;
    var ex = b.x - ux * db, ey = b.y - uy * db;
    var mx = (sx + ex) / 2, my = (sy + ey) / 2;
    // 竖直方向的长边（根节点到深处）几乎贴着中轴走，会从别的卡片底下穿过去 ——
    // 这类边加大弯曲，让它从旁边绕。
    var steep = Math.abs(dx) < 130 && len > 180;
    var off = rel ? Math.min(48, len * 0.22)
                  : (steep ? Math.min(46, len * 0.22) : Math.min(24, len * 0.1));
    return 'M' + sx + ' ' + sy + ' Q ' + (mx - uy * off) + ' ' + (my + ux * off) + ' ' + ex + ' ' + ey;
  }

  function buildEdges() {
    var frag = document.createDocumentFragment();
    var seen = {};
    NODES.forEach(function (n) {
      n.pre.forEach(function (p) {
        if (!byId[p]) return;
        addEdge(byId[p], n, false);
      });
      n.rel.forEach(function (r) {
        if (!byId[r]) return;
        var key = [n.id, r].sort().join('~');
        if (seen[key]) return;
        seen[key] = 1;
        addEdge(n, byId[r], true);
      });
    });
    svg.appendChild(frag);

    function addEdge(a, b, rel) {
      var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', pathOf(a, b, rel));
      p.setAttribute('class', 'g-edge' + (rel ? ' rel' : ''));
      p.dataset.a = a.id;
      p.dataset.b = b.id;
      frag.appendChild(p);
    }
  }

  /* ── 高亮：选中或悬停时，相关连线亮、其余压暗 ──────── */
  function highlight() {
    var focus = hovered || selected;
    var nodeEls = nodesBox.children;
    var edges = svg.querySelectorAll('.g-edge');
    var linked = {};
    if (focus) {
      var f = byId[focus];
      linked[focus] = 1;
      f.pre.forEach(function (p) { linked[p] = 1; });
      f.rel.forEach(function (r) { linked[r] = 1; });
      NODES.forEach(function (n) {
        if (n.pre.indexOf(focus) >= 0) linked[n.id] = 1;
        if (n.rel.indexOf(focus) >= 0) linked[n.id] = 1;
      });
    }
    for (var i = 0; i < edges.length; i++) {
      var e = edges[i], on = focus && (e.dataset.a === focus || e.dataset.b === focus);
      e.classList.toggle('hot', !!on);
      e.classList.toggle('dim', !!focus && !on);
    }
    for (var j = 0; j < nodeEls.length; j++) {
      var el = nodeEls[j], id = el.dataset.id;
      var faded = false;
      if (filterDom !== 'all' && byId[id].dom !== filterDom) faded = true;
      if (onlyLearned && byId[id].status === 'locked') faded = true;
      if (focus) faded = faded || !linked[id];
      el.classList.toggle('is-faded', faded);
      el.classList.toggle('is-on', id === selected);
    }
  }

  /* ── 视图变换 ─────────────────────────────────────── */
  function apply() {
    world.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0) scale(' + scale + ')';
  }

  // 画布 1520×800 只是坐标系；要居中/适配的是"节点真正占的那块"。
  // 用 DOM 实测尺寸而不是估：名字换行后卡片高度会变，估出来的下沿会把最后一排切掉。
  function contentBounds() {
    var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    var els = nodesBox.children;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var hw = el.offsetWidth / 2, hh = el.offsetHeight / 2;
      minX = Math.min(minX, el.offsetLeft - hw); maxX = Math.max(maxX, el.offsetLeft + hw);
      minY = Math.min(minY, el.offsetTop - hh); maxY = Math.max(maxY, el.offsetTop + hh);
    }
    if (minX === 1e9) return { minX: 0, minY: 0, maxX: W, maxY: H };
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function fit() {
    var w = viewport.clientWidth || stage.clientWidth;
    var h = viewport.clientHeight || stage.clientHeight;
    var b = contentBounds();
    var bw = b.maxX - b.minX, bh = b.maxY - b.minY;
    var s = Math.min((w - 56) / bw, (h - 56) / bh);
    s = Math.max(0.62, Math.min(1.25, s));
    scale = s;
    tx = (w - bw * s) / 2 - b.minX * s;
    ty = (h - bh * s) / 2 - b.minY * s;
    apply();
  }

  function zoomAt(cx, cy, factor) {
    var s2 = Math.max(MIN_S, Math.min(MAX_S, scale * factor));
    var wx = (cx - tx) / scale, wy = (cy - ty) / scale;
    tx = cx - wx * s2; ty = cy - wy * s2;
    scale = s2;
    apply();
  }

  /* ── 拖拽 / 捏合 ──────────────────────────────────── */
  var pointers = new Map();
  var dragStart = null, pinchStart = null;
  var moved = 0;

  stage.addEventListener('pointerdown', function (e) {
    if (e.target.closest('.g-zoom, .g-legend')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.classList.add('is-drag');
    moved = 0;
    if (pointers.size === 1) {
      dragStart = { x: e.clientX - tx, y: e.clientY - ty };
      pinchStart = null;
    } else if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      pinchStart = { d: dist(p[0], p[1]), s: scale, cx: (p[0].x + p[1].x) / 2, cy: (p[0].y + p[1].y) / 2 };
      dragStart = null;
    }
  });

  // 挂在 window 上而不是 stage：不用 setPointerCapture，节点上的 click 才不会被打断
  window.addEventListener('pointermove', function (e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1 && dragStart) {
      var nx = e.clientX - dragStart.x, ny = e.clientY - dragStart.y;
      moved += Math.abs(nx - tx) + Math.abs(ny - ty);
      tx = nx; ty = ny;
      apply();
    } else if (pointers.size === 2 && pinchStart) {
      var p = Array.from(pointers.values());
      var ratio = dist(p[0], p[1]) / (pinchStart.d || 1);
      var rect = viewport.getBoundingClientRect();
      zoomAt(pinchStart.cx - rect.left, pinchStart.cy - rect.top, ratio * pinchStart.s / scale);
      moved += 6;
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) {
      stage.classList.remove('is-drag');
      dragStart = null;
      setTimeout(function () { moved = 0; }, 0);
    }
  }
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);

  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  stage.addEventListener('wheel', function (e) {
    e.preventDefault();
    var rect = viewport.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0013));
  }, { passive: false });

  $('#zoomIn').addEventListener('click', function () { zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 1.25); });
  $('#zoomOut').addEventListener('click', function () { zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 0.8); });
  $('#zoomFit').addEventListener('click', fit);

  /* ── 详情面板 ─────────────────────────────────────── */
  function select(id) {
    selected = id;
    renderPanel(id);
    panel.classList.add('is-open');
    var mobileNow = window.matchMedia('(max-width:720px)').matches;
    if (mobileNow) scrim.classList.add('is-on');
    highlight();
    revealNode(id, mobileNow);
  }

  // 面板一开就盖住刚点的节点 —— 把图挪一下，让它在"还看得见的区域"里。
  // 桌面：让开右侧 430px；手机：抽屉占下面 70vh，只留上面那条。
  function revealNode(id, mobileNow) {
    var el = nodesBox.querySelector('[data-id="' + id + '"]');
    if (!el) return;
    var r = el.getBoundingClientRect();
    var vp = viewport.getBoundingClientRect();
    var limR = mobileNow ? vp.right : vp.right - Math.min(430, vp.width * 0.6);
    var limB = mobileNow ? vp.top + vp.height * 0.3 : vp.bottom;
    var dx = 0, dy = 0;
    if (r.right > limR - 20) dx = (limR - 20) - r.right;
    if (r.left + dx < vp.left + 20) dx = (vp.left + 20) - r.left;
    if (r.bottom > limB - 10) dy = (limB - 10) - r.bottom;
    if (r.top + dy < vp.top + 20) dy = (vp.top + 20) - r.top;
    if (!dx && !dy) return;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) world.style.transition = 'transform ' + '320ms cubic-bezier(.16,1,.3,1)';
    tx += dx; ty += dy; apply();
    if (!reduced) setTimeout(function () { world.style.transition = ''; }, 380);
  }

  function closePanel() {
    panel.classList.remove('is-open');
    scrim.classList.remove('is-on');
    selected = null;
    highlight();
  }

  // 面板内容是每次重画的，关闭按钮用事件委托，别在重画后再绑一次
  panel.addEventListener('click', function (e) {
    if (e.target.closest('[data-close]')) closePanel();
  });
  scrim.addEventListener('click', closePanel);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && panel.classList.contains('is-open')) closePanel();
  });

  function renderPanel(id) {
    var n = byId[id];
    var missing = n.pre.filter(function (p) { return byId[p] && byId[p].status === 'locked'; });
    var chips = function (ids, label) {
      if (!ids.length) return '';
      return '<div class="g-box g-box--bare">' +
        '<div class="k">' + label + '</div><div class="g-chips">' +
        ids.map(function (p) {
          return '<button type="button" class="g-chip g-chip--node" data-jump="' + p + '">' +
            '<span class="d"></span>' + esc(byId[p].name) + '</button>';
        }).join('') + '</div></div>';
    };

    panel.innerHTML =
      '<div class="g-p-hd">' +
        '<span class="g-chip g-chip--static" data-dom="' + n.dom + '"><span class="d"></span>' + esc(DOMS[n.dom]) + '</span>' +
        '<span class="pui-badge">' + esc(n.level) + '</span>' +
        '<span class="pui-badge">' + STATUS_TXT[n.status] + '</span>' +
        '<span class="pui-badge g-badge-demo">演示</span>' +
        '<button class="g-p-x" data-close aria-label="关闭">✕</button>' +
      '</div>' +
      '<h2>' + esc(n.name) + '</h2>' +
      '<p class="one">' + esc(n.one) + '</p>' +
      '<div class="g-box"><div class="k">学会的标志</div><div class="v">' + esc(n.learned) + '</div></div>' +
      '<div class="g-kinds">' +
        '<span class="g-kind on">文档 · 8 分钟</span>' +
        '<span class="g-kind ' + (n.slides ? 'on' : 'off') + '">幻灯片</span>' +
        '<span class="g-kind ' + (n.video ? 'on' : 'off') + '">视频' + (n.video ? '' : '（暂无）') + '</span>' +
        '<span class="g-kind on">3 道小测</span>' +
      '</div>' +
      (missing.length ? '<p class="g-lock">前置还没学过：' + missing.map(function (p) { return esc(byId[p].name); }).join('、') + '。也可以直接进，但可能会卡。</p>' : '') +
      '<div class="g-task">' +
        '<div class="t">练一练 · ' + esc(n.task) + '</div>' +
        '<div class="m">约 ' + n.min + ' 分钟 · 演示任务，还没发布；真上线后提交会拿到 AI 评语（不打分）</div>' +
        '<a class="pui-btn pui-btn--primary" href="/tasks.html?task=' + n.id + '">去任务中心做这个</a>' +
        (n.taskDone ? ' <span class="pui-badge">已完成</span>' : '') +
      '</div>' +
      chips(n.pre, '前置') + chips(n.rel, '相关') +
      '<div class="g-p-actions">' +
        '<a class="pui-btn pui-btn--primary" href="/course.html?node=' + n.id + '">开始学 · 约 8 分钟</a>' +
        '<button class="pui-btn" type="button" data-close>回到图</button>' +
      '</div>';

    panel.querySelectorAll('[data-jump]').forEach(function (b) {
      b.addEventListener('click', function () { select(b.dataset.jump); });
    });
  }

  /* ── 筛选 ─────────────────────────────────────────── */
  function buildFilters() {
    var box = $('#filters');
    var html = '<button class="g-chip" data-f="all" aria-pressed="true">全部</button>';
    ['A', 'B', 'C', 'D', 'E', 'F'].forEach(function (d) {
      html += '<button class="g-chip" data-f="' + d + '" data-dom="' + d + '" aria-pressed="false">' +
        '<span class="d"></span>' + DOMS[d] + '</button>';
    });
    html += '<span class="g-sep"></span>' +
      '<button class="g-chip" id="onlyLearned" aria-pressed="false">只看我学过的</button>';
    box.innerHTML = html;

    box.querySelectorAll('[data-f]').forEach(function (b) {
      b.addEventListener('click', function () {
        filterDom = b.dataset.f;
        box.querySelectorAll('[data-f]').forEach(function (x) {
          x.setAttribute('aria-pressed', String(x.dataset.f === filterDom));
        });
        highlight();
      });
    });
    $('#onlyLearned').addEventListener('click', function () {
      onlyLearned = !onlyLearned;
      this.setAttribute('aria-pressed', String(onlyLearned));
      highlight();
    });
  }

  /* ── 统计 / 建议 / 列表 ───────────────────────────── */
  function stats() {
    var done = NODES.filter(function (n) { return n.status === 'done'; }).length;
    var touched = NODES.filter(function (n) { return n.status !== 'locked'; }).length;
    $('#cDone').textContent = done;
    $('#cTouched').textContent = touched;
    $('#cAll').textContent = NODES.length;
    $('#bar').style.width = Math.round(touched / NODES.length * 100) + '%';
    return { done: done, touched: touched };
  }

  function suggestions() {
    var cand = NODES.filter(function (n) {
      if (n.status === 'done') return false;
      return n.pre.every(function (p) { return byId[p] && byId[p].status !== 'locked'; });
    });
    cand.sort(function (a, b) {
      if (a.status !== b.status) return a.status === 'locked' ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
    return cand.slice(0, 3);
  }

  function buildNext() {
    var box = $('#next');
    box.innerHTML = suggestions().map(function (n, i) {
      return '<div class="pui-card pui-fx-lift pui-grad-surface" data-jump="' + n.id + '" role="button" tabindex="0">' +
        '<div class="k">下一步 ' + (i + 1) + ' · ' + esc(DOMS[n.dom]) + '</div>' +
        '<div class="nm">' + esc(n.name) + '</div>' +
        '<div class="ol">' + esc(n.one) + '</div></div>';
    }).join('');
    box.querySelectorAll('[data-jump]').forEach(function (c) {
      c.addEventListener('click', function () { select(c.dataset.jump); });
      c.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(c.dataset.jump); }
      });
    });
  }

  function buildList() {
    var order = ['R', 'A', 'B', 'C', 'D', 'E', 'F'];
    listBox.innerHTML = order.map(function (d) {
      var items = NODES.filter(function (n) { return n.dom === d; });
      if (!items.length) return '';
      return '<div class="g-dom">' +
        '<div class="g-dom-h" data-dom="' + d + '"><span class="d"></span>' + DOMS[d] +
        '<span class="g-count">' + items.length + ' 个节点</span></div>' +
        items.map(function (n) {
          return '<button class="pui-row" data-id="' + n.id + '" data-dom="' + n.dom + '">' +
            '<span class="dt"></span><span class="nm">' + esc(n.name) + '</span>' +
            '<span class="st">' + n.level + ' · ' + STATUS_TXT[n.status] + '</span></button>';
        }).join('') + '</div>';
    }).join('');
    listBox.querySelectorAll('[data-id]').forEach(function (r) {
      r.addEventListener('click', function () { select(r.dataset.id); });
    });
  }

  /* ── 视图切换（手机默认列表）──────────────────────── */
  function setView(v) {
    page.dataset.view = v;
    $('#vMap').setAttribute('aria-pressed', String(v === 'map'));
    $('#vList').setAttribute('aria-pressed', String(v === 'list'));
    if (v === 'map') { fit(); drawStars(); }
  }
  $('#vMap').addEventListener('click', function () { setView('map'); });
  $('#vList').addEventListener('click', function () { setView('list'); });

  /* ── 星空（画一次；漂移交给 CSS）──────────────────── */
  function cssColor(name, alpha) {
    var v = getComputedStyle(document.body).getPropertyValue(name).trim() || '#e8eef8';
    var m = /^#?([0-9a-f]{6})$/i.exec(v);
    var r = 232, g = 238, b = 248;
    if (m) { r = parseInt(m[1].slice(0, 2), 16); g = parseInt(m[1].slice(2, 4), 16); b = parseInt(m[1].slice(4, 6), 16); }
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  function drawStars() {
    var c = $('#stars');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = c.clientWidth || stage.clientWidth;
    var h = c.clientHeight || stage.clientHeight;
    if (!w || !h) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    var ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 两团极淡的星云（比纯黑底多一点层次）
    var g1 = ctx.createRadialGradient(w * 0.78, h * 0.02, 10, w * 0.78, h * 0.02, Math.max(w, h) * 0.6);
    g1.addColorStop(0, cssColor('--pui-accent', 0.12));
    g1.addColorStop(1, cssColor('--pui-accent', 0));
    ctx.fillStyle = g1; ctx.fillRect(0, 0, w, h);

    var g2 = ctx.createRadialGradient(w * 0.06, h * 1.0, 10, w * 0.06, h * 1.0, Math.max(w, h) * 0.55);
    g2.addColorStop(0, cssColor('--pui-purple', 0.1));
    g2.addColorStop(1, cssColor('--pui-purple', 0));
    ctx.fillStyle = g2; ctx.fillRect(0, 0, w, h);

    // 固定种子：窗口大小变化时星位不跳
    var seed = 20261025;
    var rnd = function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    var count = Math.round(Math.min(340, (w * h) / 2800));
    for (var i = 0; i < count; i++) {
      var x = rnd() * w, y = rnd() * h;
      var r = 0.35 + rnd() * 1.15;
      var aa = 0.1 + rnd() * 0.6;
      var pick = rnd();
      ctx.fillStyle = pick > 0.88 ? cssColor('--pui-accent', aa)
        : pick > 0.8 ? cssColor('--pui-purple', aa * 0.9)
        : cssColor('--pui-ink', aa);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      if (r > 1.3) {
        ctx.fillStyle = cssColor('--pui-ink', aa * 0.25);
        ctx.fillRect(x - 3.2, y - 0.35, 6.4, 0.7);
        ctx.fillRect(x - 0.35, y - 3.2, 0.7, 6.4);
      }
    }
  }

  /* ── 启动 ─────────────────────────────────────────── */
  buildNodes();
  buildEdges();
  buildFilters();
  buildList();
  stats();
  buildNext();

  var mobile = window.matchMedia('(max-width:720px)').matches;
  setView(mobile ? 'list' : 'map');

  // 导航：走服http时加载 nav.js；直接双击打开本地文件（file://）时它加载不了，
  // 换一行提示 —— 否则用户看到的是"顶栏空着"，和页面坏了长得一样。
  var navBox = document.getElementById('siteNav');
  if (/^https?:$/.test(location.protocol)) {
    var s = document.createElement('script');
    s.src = 'nav.js';
    document.body.appendChild(s);
  } else {
    navBox.innerHTML = '<div class="pui-card g-filehint">' +
      '你是在本地文件方式打开的：星图和节点都能用，<b>导航和跳转点不到</b>。' +
      '完整效果开 <code>http://127.0.0.1:8099/preview-graph.html</code></div>';
  }

  window.addEventListener('resize', function () {
    drawStars();
    if (page.dataset.view === 'map') fit();
  });
  if (window.ResizeObserver) {
    new ResizeObserver(function () { drawStars(); }).observe(stage);
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { if (page.dataset.view === 'map') fit(); });
  }
})();
