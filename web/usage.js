// 用量页的脚本（单独一个文件：避免内联脚本被转义坑，也方便 node --check）
(function () {
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
    });
  }
  function tok(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(Math.round(n));
  }
  function money(v) {
    v = Number(v) || 0;
    return v === 0 ? '$0' : '$' + v.toFixed(v < 0.01 ? 5 : v < 1 ? 4 : 2);
  }
  function pct(x) { return Math.round((Number(x) || 0) * 100); }
  var KIND_LABEL = { free: '免费', api: '免费 API', paid: '付费', test: '测试', luna: '实验' };

  // 三条横杠：钱花在哪。同一块钱花在三个地方，单价差 200 倍。
  function splitBars(t) {
    var rows = [
      ['输入·缓存命中', t.share.hit, t.hit, 'c-hit', t.hitCost],
      ['输入·未命中', t.share.miss, t.miss, 'c-miss', t.missCost],
      ['输出（说出来的话）', t.share.out, t.out, 'c-out', t.outCost],
    ];
    return '<div class="split">' + rows.map(function (r) {
      return '<div class="r"><span class="nm">' + r[0] + '</span>' +
        '<span class="bar"><i class="' + r[3] + '" style="width:' + r[1] + '%"></i></span>' +
        '<span class="pct">' + r[1] + '%</span>' +
        '<span class="tok">' + money(r[4]) + ' · ' + tok(r[2]) + ' token</span></div>';
    }).join('') + '</div>';
  }

  function table(head, rows) {
    if (!rows.length) return '<div class="card empty">还没有数据。</div>';
    return '<table><thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
  }

  // ── 按模型：横向堆叠条（三段 token 各占一段），旁边是花费和占比 ────────────
  function modelsBlock(list, total) {
    if (!list.length) return '<div class="empty">还没有请求。用一次 AI 之后这里会出现每个模型的用量。</div>';
    var maxCost = Math.max.apply(null, list.map(function (c) { return c.cost; }).concat([0.000001]));
    var totalCost = total.cost || 1;
    return '<div class="mlist">' + list.map(function (c) {
      var tot = c.hit + c.miss + c.out || 1;
      var share = Math.round((c.cost / totalCost) * 100);
      return '<div class="mrow" role="group" tabindex="0" data-ch="' + esc(c.id) + '" aria-label="' + esc(c.id + '：命中 ' + tok(c.hit) + '，未命中 ' + tok(c.miss) + '，输出 ' + tok(c.out) + ' token；花费 ' + money(c.cost)) + '">' +
        '<div class="mname"><b>' + esc(c.id) + '</b>' +
          '<span class="chip kind">' + esc(KIND_LABEL[c.kind] || '—') + '</span></div>' +
        '<div class="mtrack" title="命中 / 未命中 / 输出">' +
          '<i class="seg c-hit" style="flex:' + (c.hit / tot) + '"></i>' +
          '<i class="seg c-miss" style="flex:' + (c.miss / tot) + '"></i>' +
          '<i class="seg c-out" style="flex:' + (c.out / tot) + '"></i>' +
        '</div>' +
        '<div class="mnum">' + money(c.cost) + '<span class="cap">' + share + '% · ' + c.requests + ' 次</span></div>' +
        '<div class="mcbar"><i style="width:' + Math.max(2, Math.round((c.cost / maxCost) * 100)) + '%"></i></div>' +
      '</div>';
    }).join('') + '</div>' +
      '<div class="legend"><span><i class="c-hit"></i>命中</span><span><i class="c-miss"></i>未命中</span><span><i class="c-out"></i>输出</span></div>';
  }

  // ── 每天用了多少：柱为花费，零花费用基线短标记表示──────────────────────
  function trendBlock(days) {
    if (!days.length) return '<div class="empty">还没有按天的数据。</div>';
    var w = 100, h = 34, n = days.length;
    var maxCost = Math.max.apply(null, days.map(function (d) { return d.cost; }).concat([0]));
    var step = (w - 2) / n, bw = Math.min(6, step * 0.72);
    var bars = days.map(function (d, i) {
      var x = 1 + i * step + (step - bw) / 2;
      var hh = d.cost > 0 ? Math.max(0.6, (d.cost / maxCost) * (h - 8)) : 0.25;
      return '<rect x="' + x.toFixed(2) + '" y="' + (h - hh).toFixed(2) + '" width="' + bw.toFixed(2) +
        '" height="' + hh.toFixed(2) + '" rx="0.2" class="tb' + (d.cost ? '' : ' zero-day') + '" data-day="' + esc(d.day) + '"><title>' +
        esc(d.day + ' · ' + money(d.cost) + ' · ' + d.requests + ' 次请求') + '</title></rect>';
    }).join('');
    var first = days[0].day, last = days[days.length - 1].day;
    return '<div class="trend"><div class="trend-scroll">' +
      '<svg style="min-width:' + (n * 10) + 'px" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-label="每日花费，零花费用基线短标记表示；准确数值见下方每日明细">' +
      '<line x1="0" x2="100" y1="34" y2="34" class="baseline"/>' + bars + '</svg></div>' +
      '<div class="axis"><span>' + esc(first) + '</span><span>花费最高 ' + money(maxCost) + '</span><span>' + (n > 1 ? esc(last) : '') + '</span></div>' +
      '</div>';
  }

  // ── 管理员：每人 × 每模型 热力矩阵 ───────────────────────────────────────
  var MATRIX = { metric: 'requests', rows: [], models: [], byKey: {}, selected: null };
  var METRIC_LABEL = { requests: '请求数', cost: '花费', tokens: 'token' };

  function cellValue(m) {
    if (MATRIX.metric === 'cost') return m.cost;
    if (MATRIX.metric === 'tokens') return (m.hit || 0) + (m.miss || 0) + (m.out || 0);
    return m.requests;
  }
  function fmtVal(v) {
    if (MATRIX.metric === 'cost') return money(v);
    return MATRIX.metric === 'tokens' ? tok(v) : String(v);
  }

  function renderMatrix(matrix, adminUsers) {
    var byKey = {}, modelTot = {}, userTot = {};
    (matrix || []).forEach(function (m) {
      var k = m.user + '\u0000' + m.channel;
      byKey[k] = m;
      modelTot[m.channel] = (modelTot[m.channel] || 0) + cellValue(m) + (m.cost || 0) * 1e-9;
      userTot[m.user] = (userTot[m.user] || 0) + (MATRIX.metric === 'cost' ? m.cost : cellValue(m));
    });
    var models = Object.keys(modelTot).sort(function (a, b) { return modelTot[b] - modelTot[a]; }).slice(0, 8);
    var users = Object.keys(userTot).sort(function (a, b) { return userTot[b] - userTot[a]; }).slice(0, 20);
    MATRIX.models = models; MATRIX.rows = users; MATRIX.byKey = byKey;

    if (!models.length || !users.length) {
      $('matrix').innerHTML = '<div class="empty">还没有按人的数据。</div>';
      if ($('matrixCap')) $('matrixCap').textContent = '';
      return;
    }
    var max = 0;
    users.forEach(function (u) {
      models.forEach(function (m) {
        var r = byKey[u + '\u0000' + m];
        if (r) max = Math.max(max, cellValue(r));
      });
    });
    max = max || 1;

    var html = '<table class="matrix"><thead><tr><th class="ush">账号</th>' +
      models.map(function (m) { return '<th title="' + esc(m) + '">' + esc(m.length > 12 ? m.slice(0, 11) + '…' : m) + '</th>'; }).join('') +
      '<th class="tot">合计</th></tr></thead><tbody>';
    users.forEach(function (u) {
      html += '<tr data-user="' + esc(u) + '"' + (MATRIX.selected === u ? ' class="on"' : '') + '><th class="ush" scope="row"><button type="button" class="user-toggle" aria-controls="matrixDetail" aria-expanded="' + (MATRIX.selected === u) + '">' + esc(u) + '</button></th>';
      models.forEach(function (m) {
        var r = byKey[u + '\u0000' + m];
        var v = r ? cellValue(r) : 0;
        var a = v ? 0.10 + Math.sqrt(v / max) * 0.42 : 0;
        html += '<td class="cell" style="--a:' + a.toFixed(3) + '" title="' + esc(u + ' · ' + m + '：' + (r ? fmtVal(v) : '0')) + '">' +
          (v ? fmtVal(v) : '<span class="zero">·</span>') + '</td>';
      });
      html += '<td class="tot">' + fmtVal(userTot[u]) + '</td></tr>';
    });
    html += '</tbody></table>';
    $('matrix').innerHTML = html;
    if ($('matrixCap')) $('matrixCap').textContent = '度量：' + METRIC_LABEL[MATRIX.metric] +
      ' · ' + users.length + ' 人 × ' + models.length + ' 个模型（按' + METRIC_LABEL[MATRIX.metric] + '取前 20 人 / 前 8 个模型）';
    if (MATRIX.selected) showUserDetail(MATRIX.selected);

    Array.prototype.forEach.call($('matrix').querySelectorAll('tr[data-user]'), function (tr) {
      tr.onclick = function () {
        var u = tr.getAttribute('data-user');
        MATRIX.selected = MATRIX.selected === u ? null : u;
        Array.prototype.forEach.call($('matrix').querySelectorAll('tr[data-user]'), function (x) {
          var selected = x.getAttribute('data-user') === MATRIX.selected;
          x.classList.toggle('on', selected);
          x.querySelector('.user-toggle').setAttribute('aria-expanded', String(selected));
        });
        showUserDetail(MATRIX.selected);
      };
    });
  }

  function showUserDetail(user) {
    var box = $('matrixDetail');
    if (!user) { box.innerHTML = ''; return; }
    var rows = (MATRIX.rows || []).length ? Object.keys(MATRIX.byKey).filter(function (k) {
      return k.indexOf(user + '\u0000') === 0;
    }).map(function (k) { return MATRIX.byKey[k]; }) : [];
    rows.sort(function (a, b) { return cellValue(b) - cellValue(a); });
    if (!rows.length) { box.innerHTML = '<div class="empty">这个账号没有明细。</div>'; return; }
    box.innerHTML = '<div class="dhead">' + esc(user) + ' 的分模型明细</div><table><thead><tr><th>模型</th><th>请求</th><th>花费</th><th>命中</th><th>未命中</th><th>输出</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r.channel) + '</td><td class="n">' + r.requests + '</td>' +
          '<td class="n">' + money(r.cost) + '</td><td class="n">' + tok(r.hit) + '</td>' +
          '<td class="n">' + tok(r.miss) + '</td><td class="n">' + tok(r.out) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function render(j) {
    var t = j.total;
    $('scope').textContent = j.admin
      ? '你是管理员，看到的是全平台（' + j.users.length + ' 个账号）。'
      : '这里只有你自己的数 —— 平台不打分、不排名，别人的用量你看不到。';

    $('total').innerHTML = [
      ['请求', t.requests + ' 次'],
      ['成功', t.requests ? Math.round((t.ok / t.requests) * 100) + '%' : '—'],
      ['估算花费', money(t.cost)],
      ['输入·命中', tok(t.hit)],
      ['输入·未命中', tok(t.miss)],
      ['输出', tok(t.out)],
    ].map(function (x) {
      return '<div class="num"><span class="k">' + x[0] + '</span><span class="v">' + x[1] + '</span></div>';
    }).join('');

    $('models').innerHTML = modelsBlock(j.byChannel || [], t);
    $('split').innerHTML = t.requests ? splitBars(t) : '<div class="empty">还没有请求。</div>';

    if (t.cost > 0) {
      var worst = (t.share.miss >= t.share.out && t.share.miss >= t.share.hit) ? 'miss'
        : (t.share.out >= t.share.hit ? 'out' : 'hit');
      var say = {
        miss: '<b>大头是「输入·未命中」</b>（' + t.share.miss + '%）—— 也就是每轮**新读进来**的内容。省它的办法：让 AI 少读整份文件（先 rg 定位、先看目录地图），别一口气读完再挑。',
        out: '<b>大头是「输出」</b>（' + t.share.out + '%）—— 也就是 AI 说出来的话。省它的办法：让它先给结果、别复述代码、别写流水账。',
        hit: '<b>大头是「缓存命中」</b>（' + t.share.hit + '%）—— 重复读同一段历史，单价最低但量最大；减少长会话反复重发最有效。',
      }[worst];
      $('hint').innerHTML = '💡 ' + say;
    } else { $('hint').innerHTML = '还没有花费，等有请求再看。'; }

    $('trend').innerHTML = trendBlock(j.byDay || []);

    $('days').innerHTML = table(['日期', '请求', '花费', '命中', '未命中', '输出'],
      j.byDay.slice().reverse().map(function (d) {
        return '<tr><td>' + esc(d.day) + '</td><td class="n">' + d.requests + '</td>' +
          '<td class="n">' + money(d.cost) + '</td>' +
          '<td class="n">' + tok(d.hit) + '</td><td class="n">' + tok(d.miss) + '</td><td class="n">' + tok(d.out) + '</td></tr>';
      }));

    var maxCost = Math.max.apply(null, j.byChannel.map(function (c) { return c.cost; }).concat([0.000001]));
    $('channels').innerHTML = table(['线路', '类型', '请求', '花费', '命中', '未命中', '输出'],
      j.byChannel.map(function (c) {
        var w = Math.round((c.cost / maxCost) * 100);
        return '<tr><td>' + esc(c.id) + '</td>' +
          '<td>' + esc(KIND_LABEL[c.kind] || '—') + '</td>' +
          '<td class="n">' + c.requests + '</td>' +
          '<td class="n" style="white-space:nowrap">' + money(c.cost) +
            '<span class="inlinebar"><i style="width:' + w + '%"></i></span></td>' +
          '<td class="n">' + tok(c.hit) + '</td><td class="n">' + tok(c.miss) + '</td><td class="n">' + tok(c.out) + '</td></tr>';
      }));

    // 联网搜索 / 抓取：按次计费、没有 token；花费已算进总花费，这里说清"其中多少是搜索"
    var w = j.web && j.web.total ? j.web.total : { search: 0, fetch: 0, failed: 0, cost: 0, freePeriod: 0 };
    $('web').innerHTML = (w.search + w.fetch)
      ? '<div class="stats">' + [
          ['搜索', w.search + ' 次'],
          ['抓取', w.fetch + ' 次'],
          ['失败', w.failed + ' 次'],
          ['这部分花费', money(w.cost)],
          ['免费期次数', w.freePeriod + ' 次'],
        ].map(function (x) {
          return '<div class="num"><span class="k">' + x[0] + '</span><span class="v">' + x[1] + '</span></div>';
        }).join('') + '</div>'
        + '<p class="lede" style="margin:10px 0 0">搜索按次计费（不是 token），每人每天有次数上限；失败的、没结果的、超时的都不计费。'
        + (w.freePeriod ? '标记为「免费期」的是 ' + w.freePeriod + ' 次在官方正式收费之前搜的，没记钱。' : '') + '</p>'
      : '<div class="empty">还没有搜索记录。</div>';

    if (j.admin) {
      $('adminSec').style.display = '';
      renderMatrix(j.matrix || [], j.users || []);
    }
  }

  function load() {
    fetch('/api/usage-stats', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j) { $('scope').textContent = '读不到数据（可能没登录），刷新页面试试。'; return; }
        render(j);
      })
      .catch(function () { $('scope').textContent = '读不到数据，刷新页面试试。'; });
  }

  // 度量切换（请求数 / 花费 / token）
  var seg = $('matrixMetric');
  if (seg) {
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-m]');
      if (!b) return;
      MATRIX.metric = b.getAttribute('data-m');
      MATRIX.selected = null;
      Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      if ($('matrixDetail')) $('matrixDetail').innerHTML = '';
      load();
    });
  }

  $('refresh').onclick = load;
  load();
  setInterval(load, 15000);
})();
