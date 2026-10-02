/* ── 站点主导航：一处定义，各页引用 ──────────────────────────────────
   用法（每个页面 <body> 开头）：
     <link rel="stylesheet" href="/nav.css">
     <div id="siteNav"></div>
     <script src="/nav.js"></script>

   规矩（2026-10-02 定的）：
     · 顶级按「中心」分，不按页面分 —— 同学想的是"我要去哪个中心"。
     · 课程 / 任务**在"学习中心"底下**，且现在是**占位**（标了"正在开发"）。
       占位链接**点得进去**，页面上写清"这个中心在做什么、什么时候上"——
       空壳比没有更伤信任（这是他自己说过的话）。
     · 加一个中心只改这一个文件；不要再去 22 个页面里各加一遍。 */

(function () {
  var ME = location.pathname.replace(/\/$/, "/index.html");

  // 每个中心：href 为空 = 占位（正在开发）
  var CENTERS = [
    { key: "learn", label: "学习中心", children: [
      { href: "/course.html", label: "课程中心", note: "跟着课走：从零学 AI", todo: true },
      { href: "/tasks.html", label: "任务中心", note: "每周小任务 + AI 评语", todo: true },
      { href: "/howto.html", label: "怎么让想法变成真的", note: "从一句话到能玩的东西" },
    ] },
    { href: "/community.html", label: "项目广场", note: "同学做的作品，点开就能玩" },
    { href: "/code.html", label: "开发中心", note: "协作仓库 / 做项目" },
    { href: "/pool.html", label: "模型与额度", note: "用了多少、还剩多少" },
    { href: "/usage.html", label: "用量", note: "钱花在哪" },
    { key: "docs", label: "文档", children: [
      { href: "/docs.html", label: "新手指南", note: "怎么开工作台、怎么用" },
      { href: "/docs.html#how", label: "平台原理", note: "点一下背后发生什么" },
      { href: "/docs.html#faq", label: "常见问题" },
      { href: "/docs.html#rules", label: "规则与边界", note: "能做什么、不能做什么" },
      { href: "/docs.html#dev", label: "给开发者", note: "设计文档（管理员）", admin: true },
    ] },
    { href: "/about.html", label: "关于", note: "这是什么、谁做的" },
  ];

  var box = document.getElementById("siteNav");
  if (!box) return;

  function isAdmin() {
    try { return (JSON.parse(sessionStorage.getItem("platform_me") || "null") || {}).role === "admin"; }
    catch (e) { return false; }
  }
  var admin = isAdmin();

  function link(c) {
    if (c.todo) return '<a class="todo" href="' + c.href + '">' + c.label +
      '<small>' + (c.note || "") + ' · 正在开发</small></a>';
    return '<a href="' + c.href + '"' + (ME === c.href ? ' class="on"' : "") + '>' + c.label +
      (c.note ? '<small>' + c.note + '</small>' : "") + '</a>';
  }

  var html = '<div class="brand">零基础 AI 学习平台</div>';
  for (var i = 0; i < CENTERS.length; i++) {
    var c = CENTERS[i];
    if (c.admin && !admin) continue;
    if (c.children) {
      var kids = c.children.filter(function (k) { return !k.admin || admin; }).map(link).join("");
      html += '<div class="dp"><button type="button">' + c.label + '</button><div class="menu">' + kids + '</div></div>';
    } else {
      html += '<a href="' + c.href + '"' + (ME === c.href ? ' class="on"' : "") + '>' + c.label + '</a>';
    }
  }
  html += '<span class="sp"></span>';
  html += '<a href="/" class="back">← 我的工作台</a>';
  // 通栏：导航铺满版心，不跟着正文容器收窄（见 nav.css 里 .nav-bleed 的说明）
  box.className = "nav nav-bleed";
  box.innerHTML = html;

  // 手机上没有 hover：点一下展开/收起
  var dps = box.querySelectorAll(".dp");
  for (var j = 0; j < dps.length; j++) {
    (function (dp) {
      dp.querySelector("button").addEventListener("click", function (e) {
        e.stopPropagation();
        var open = dp.classList.contains("open");
        for (var k = 0; k < dps.length; k++) dps[k].classList.remove("open");
        if (!open) dp.classList.add("open");
      });
    })(dps[j]);
  }
  document.addEventListener("click", function () {
    for (var k = 0; k < dps.length; k++) dps[k].classList.remove("open");
  });
})();
