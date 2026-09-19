// 报告渲染器：把 AI 写的小节式 Markdown 变成「图标卡片 + 符号」的样子。
// 被 workbench.html（单次复盘）和 profile.html（个人能力画像）共用；零依赖。
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // 首字符落在符号/表情区就当图标抠出来（emoji、箭头、勾叉、圈号）
  const ICO_RE = /^[\u2190-\u2BFF\uFE0F\u20E3\u{1F000}-\u{1FAFF}]+/u;
  function splitIcon(text) {
    const s = String(text == null ? "" : text).trim();
    const m = s.match(ICO_RE);
    if (!m) return { ico: "", txt: s };
    return { ico: m[0].trim(), txt: s.slice(m[0].length).replace(/^[\s:：、,，-]+/, "") };
  }

  function inline(s) {
    return esc(s)
      .replace(/\u0060([^\u0060]+)\u0060/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/「([^」]+)」/g, "<q>$1</q>");
  }

  function cell(c) {
    const t = String(c == null ? "" : c).trim();
    if (t.length <= 14 && /^(多次|经常|偶尔|很少|每次|[0-9]+(\.[0-9]+)?\s*[A-Za-z\u4e00-\u9fa5%]{0,4})$/.test(t)) {
      return "<span class=\"rk-num\">" + inline(t) + "</span>";
    }
    return inline(t);
  }

  function body(lines) {
    let out = "", inUl = false, inTable = false, inCode = false;
    const closeUl = () => { if (inUl) { out += "</ul>"; inUl = false; } };
    const closeTable = () => { if (inTable) { out += "</tbody></table>"; inTable = false; } };
    for (const l of lines) {
      if (l.trim().startsWith("\u0060\u0060\u0060")) { closeUl(); closeTable(); if (inCode) { out += "</code></pre>"; inCode = false; } else { out += "<pre><code>"; inCode = true; } continue; }
      if (inCode) { out += esc(l) + "\n"; continue; }
      if (/^\s*\|/.test(l)) {
        const cells = l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        if (/^[\s:|-]+$/.test(cells.join(""))) continue;
        if (!inTable) { out += "<table class=\"rk-table\"><thead><tr>" + cells.map((c) => "<th>" + inline(c) + "</th>").join("") + "</tr></thead><tbody>"; inTable = true; }
        else out += "<tr>" + cells.map((c) => "<td>" + cell(c) + "</td>").join("") + "</tr>";
        continue;
      }
      if (inTable) closeTable();
      if (/^\s*[-*]\s+/.test(l)) {
        if (!inUl) { out += "<ul class=\"rk-ul\">"; inUl = true; }
        const t = l.replace(/^\s*[-*]\s+/, "");
        const cls = /\u{1F7E2}/u.test(t) ? " rk-ok" : /\u{1F7E1}/u.test(t) ? " rk-warn" : /\u{1F534}/u.test(t) ? " rk-bad" : "";
        out += "<li class=\"rk-li" + cls + "\">" + inline(t) + "</li>";
        continue;
      }
      if (inUl) closeUl();
      if (/^\s*>\s?/.test(l)) { out += "<blockquote>" + inline(l.replace(/^\s*>\s?/, "")) + "</blockquote>"; continue; }
      if (!l.trim()) continue;
      out += "<p>" + inline(l) + "</p>";
    }
    closeUl(); closeTable(); if (inCode) out += "</code></pre>";
    return out;
  }

  function render(src) {
    const lines = String(src == null ? "" : src).split("\n");
    const blocks = [];
    let cur = { level: 0, title: "", lines: [] };
    for (const l of lines) {
      const m = l.match(/^(#{1,4})\s+(.*)$/);
      if (m) { blocks.push(cur); cur = { level: m[1].length, title: m[2], lines: [] }; }
      else cur.lines.push(l);
    }
    blocks.push(cur);

    let html = "";
    for (const b of blocks) {
      const inner = body(b.lines);
      if (!b.level) { html += inner; continue; }
      const t = splitIcon(b.title);
      if (b.level === 1) { html += "<h1 class=\"rk-h1\">" + (t.ico ? t.ico + " " : "") + inline(t.txt) + "</h1>" + inner; continue; }
      html += "<section class=\"rk-card" + (b.level > 3 ? " rk-sub" : "") + "\">" +
        "<div class=\"rk-head\">" + (t.ico ? "<span class=\"rk-ico\">" + t.ico + "</span>" : "") +
        "<span class=\"rk-ht\">" + inline(t.txt) + "</span></div>" +
        "<div class=\"rk-bd\">" + inner + "</div></section>";
    }
    return "<div class=\"rk\">" + html + "</div>";
  }

  const CSS = [
    ".rk{max-width:860px;line-height:1.85;font-size:15px}",
    ".rk-h1{font-size:24px;font-weight:600;margin:0 0 22px;letter-spacing:.01em}",
    ".rk-card{background:var(--rk-card,#141b26);border:1px solid var(--rk-line,#243044);border-radius:16px;padding:6px 22px 18px;margin:0 0 16px;position:relative;overflow:hidden}",
    ".rk-card::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,var(--rk-accent,#4d8dff),transparent 85%);opacity:.85}",
    ".rk-head{display:flex;align-items:center;gap:11px;margin:18px 0 12px}",
    ".rk-ico{font-size:21px;line-height:1;width:38px;height:38px;flex:0 0 38px;display:flex;align-items:center;justify-content:center;background:var(--rk-ico-bg,rgba(77,141,255,.12));border-radius:11px}",
    ".rk-ht{font-size:16.5px;font-weight:600;letter-spacing:.01em}",
    ".rk-bd>p{margin:9px 0;color:var(--rk-ink2,#c7d3e4)}",
    ".rk-bd>p:first-child{margin-top:0}",
    ".rk-ul{list-style:none;padding:0;margin:8px 0}",
    ".rk-li{position:relative;padding:7px 0 7px 20px;color:var(--rk-ink2,#c7d3e4)}",
    ".rk-li::before{content:'·';position:absolute;left:6px;color:var(--rk-dim,#8b9bb4);font-weight:700}",
    ".rk-li.rk-ok::before,.rk-li.rk-warn::before,.rk-li.rk-bad::before{content:'';left:2px;top:15px;width:7px;height:7px;border-radius:50%}",
    ".rk-li.rk-ok::before{background:#3ddc97}",
    ".rk-li.rk-warn::before{background:#ffb545}",
    ".rk-li.rk-bad::before{background:#ff6b6b}",
    ".rk-li.rk-ok,.rk-li.rk-warn,.rk-li.rk-bad{padding-left:22px}",
    ".rk-table{border-collapse:separate;border-spacing:0;width:100%;margin:12px 0;font-size:14.5px;border:1px solid var(--rk-line,#243044);border-radius:12px;overflow:hidden}",
    ".rk-table th{background:rgba(77,141,255,.09);color:var(--rk-dim,#8b9bb4);font-weight:600;font-size:13px;letter-spacing:.03em;text-align:left;padding:10px 14px}",
    ".rk-table td{padding:11px 14px;border-top:1px solid var(--rk-line,#243044);color:var(--rk-ink2,#c7d3e4)}",
    ".rk-table tbody tr:nth-child(even) td{background:rgba(255,255,255,.018)}",
    ".rk-num{font-size:16px;font-weight:600;color:var(--rk-ink,#e6edf7);font-variant-numeric:tabular-nums}",
    ".rk code{background:#0f1723;border:1px solid var(--rk-line,#243044);border-radius:5px;padding:1px 6px;font-size:13px;color:#a9c7ff}",
    ".rk pre{background:#0f1723;border:1px solid var(--rk-line,#243044);border-radius:10px;padding:12px 14px;overflow:auto}",
    ".rk pre code{border:0;background:none;padding:0}",
    ".rk q{font-style:normal;color:#ffd89b}",
    ".rk blockquote{border-left:3px solid var(--rk-amber,#ffb545);margin:12px 0;padding:8px 16px;background:rgba(255,181,69,.07);border-radius:0 10px 10px 0;color:#f0dcb8}",
    ".rk-card.rk-sub{background:transparent;border:0;padding:0;margin:0 0 8px}",
    ".rk-card.rk-sub::before{display:none}",
    ".rk-card.rk-sub .rk-head{margin:12px 0 6px}",
    ".rk-card.rk-sub .rk-ht{font-size:14.5px;color:var(--rk-dim,#8b9bb4);font-weight:600}",
    ".rk-card.rk-sub .rk-ico{width:auto;height:auto;flex:0 0 auto;background:none;font-size:16px}",
  ].join("\n");

  window.ReportKit = { render: render, css: CSS };
})();
