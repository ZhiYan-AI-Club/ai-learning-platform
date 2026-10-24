// 用量页的脚本（单独一个文件：避免内联脚本被转义坑，也方便 node --check）
(function () {
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>]/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;';
    });
  }
  function tok(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(n);
  }
  function money(v) {
    v = Number(v) || 0;
    return v === 0 ? '$0' : '$' + v.toFixed(v < 0.01 ? 5 : 3);
  }

  // 三条横杠：钱花在哪。整页的重点 —— 同一块钱花在三个地方，单价差 200 倍。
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
  function barCell(pct, cls) {
    return '<span style="display:inline-block;width:90px;height:9px;border-radius:99px;background:var(--pui-bg-raised);overflow:hidden;vertical-align:middle">' +
      '<i class="' + cls + '" style="display:block;height:100%;width:' + pct + '%"></i></span>';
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

    $('days').innerHTML = table(['日期', '请求', '花费', '命中', '未命中', '输出'],
      j.byDay.slice().reverse().map(function (d) {
        return '<tr><td>' + esc(d.day) + '</td><td class="n">' + d.requests + '</td>' +
          '<td class="n">' + money(d.cost) + '</td>' +
          '<td class="n">' + tok(d.hit) + '</td><td class="n">' + tok(d.miss) + '</td><td class="n">' + tok(d.out) + '</td></tr>';
      }));

    var maxCost = Math.max.apply(null, j.byChannel.map(function (c) { return c.cost; }).concat([0.000001]));
    $('channels').innerHTML = table(['线路', '类型', '请求', '花费', '命中', '未命中', '输出'],
      j.byChannel.map(function (c) {
        return '<tr><td>' + esc(c.id) + '</td>' +
          '<td>' + (c.kind === 'free' ? '免费' : c.kind === 'paid' ? '付费' : '—') + '</td>' +
          '<td class="n">' + c.requests + '</td>' +
          '<td class="n" style="white-space:nowrap">' + money(c.cost) + ' ' + barCell(Math.round((c.cost / maxCost) * 100), 'c-miss') + '</td>' +
          '<td class="n">' + tok(c.hit) + '</td><td class="n">' + tok(c.miss) + '</td><td class="n">' + tok(c.out) + '</td></tr>';
      }));

    // 联网搜索 / 抓取（2026-10-17）：按次计费、没有 token，单独一块；
    // 花费已经算进上面的「估算花费」，这里说清楚"其中多少是搜索"。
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
      $('users').innerHTML = table(['账号', '请求', '花费', '命中', '未命中', '输出'],
        j.byUser.map(function (u) {
          return '<tr><td>' + esc(u.user) + '</td><td class="n">' + u.requests + '</td>' +
            '<td class="n">' + money(u.cost) + '</td>' +
            '<td class="n">' + tok(u.hit) + '</td><td class="n">' + tok(u.miss) + '</td><td class="n">' + tok(u.out) + '</td></tr>';
        }));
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
  $('refresh').onclick = load;
  load();
  setInterval(load, 15000);
})();
