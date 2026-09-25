// 注入到每个页面的浮层：假光标 + 字幕条 + 标题卡（只在最外层文档绘制）
(() => {
  if (window.top !== window) return;
  if (window.__demoReady) return;
  window.__demoReady = true;
  var FONT = 'system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  var cap = null, card = null, cur = null;
  function el(id, css) {
    var d = document.createElement("div"); d.id = id; d.style.cssText = css;
    (document.body || document.documentElement).appendChild(d); return d;
  }
  function build() {
    if (cap || !document.body) return;
    cap = el("__d_cap", "position:fixed;left:0;right:0;bottom:0;z-index:2147483645;padding:16px 30px 22px;" +
      "font:600 27px/1.45 " + FONT + ";color:#fff;text-align:center;opacity:0;transition:opacity .4s;pointer-events:none;" +
      "background:linear-gradient(180deg,rgba(4,7,14,0),rgba(4,7,14,.93) 58%);text-shadow:0 2px 14px rgba(0,0,0,.85);" +
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis");
    card = el("__d_card", "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;display:none;" +
      "flex-direction:column;align-items:center;justify-content:center;font-family:" + FONT + ";" +
      "background:radial-gradient(1200px 700px at 50% 38%,#17263f,#06080f 72%);color:#fff;pointer-events:none");
    cur = el("__d_cur", "position:fixed;left:0;top:0;width:30px;height:30px;z-index:2147483646;pointer-events:none;" +
      "opacity:0;transition:transform .42s cubic-bezier(.22,.61,.36,1);will-change:transform;background-repeat:no-repeat;" +
      "background-image:url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30'>" +
      "<path d='M5 3 L5 24 L11.5 18 L16 27.5 L20 25.5 L15.5 16.5 L24 16.5 Z' fill='%23ffffff' stroke='%23101828' stroke-width='1.6'/></svg>\");" +
      "filter:drop-shadow(0 2px 6px rgba(0,0,0,.65))");
  }
  window.__cap = function (t) {
    build(); if (!cap) return;
    if (t) { cap.textContent = t; cap.style.opacity = "1"; } else { cap.style.opacity = "0"; }
  };
  window.__card = function (a, b) {
    build(); if (!card) return;
    card.innerHTML = '<div style="font:700 60px/1.24 ' + FONT + ';text-align:center;letter-spacing:1px">' + a + '</div>' +
      '<div style="margin-top:20px;font:400 25px/1.6 ' + FONT + ';color:#9fb2cf;text-align:center">' + b + '</div>';
    card.style.display = "flex";
  };
  window.__cardOff = function () { if (card) card.style.display = "none"; };
  window.__cur = function (x, y) {
    build(); if (!cur) return;
    cur.style.opacity = "1";
    cur.style.transform = "translate(" + Math.round(x) + "px," + Math.round(y) + "px)";
  };
  window.__ripple = function (x, y) {
    build();
    var r = document.createElement("div");
    r.style.cssText = "position:fixed;left:" + (x - 10) + "px;top:" + (y - 10) + "px;width:20px;height:20px;" +
      "border-radius:50%;border:3px solid rgba(125,175,255,.95);z-index:2147483644;pointer-events:none;" +
      "transition:transform .45s ease-out,opacity .45s";
    document.body.appendChild(r);
    setTimeout(function () { r.style.transform = "scale(2.4)"; r.style.opacity = "0"; }, 20);
    setTimeout(function () { r.remove(); }, 700);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build); else build();
})();
