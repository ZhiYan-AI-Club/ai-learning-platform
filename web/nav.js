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
      { href: "/graph.html", label: "知识地图", note: "演示版：从「什么是 AI」长出去的网" },
      { href: "/howto.html", label: "怎么让想法变成真的", note: "从一句话到能玩的东西" },
    ] },
    { href: "/community.html", label: "项目广场", note: "同学做的作品，点开就能玩" },
    // 2026-11-29 改：原来是单独一页 /games.html。后来发现"作品在哪"只能有一个答案 ——
    // 广场才是那个答案，所以大型作品改成**广场里的一栏**（锚点 #large），不再单开一页。
    { href: "/community.html#large", label: "大型项目", note: "体积大的 3D 作品（就在广场里）" },
    { href: "/chat.html", label: "聊天室", note: "大厅大家聊，小组只在开发组里" },
    { href: "/files.html", label: "我的文件", note: "工作台里做出来的东西，按目录列出来" },
    { href: "/code.html", label: "开发中心", note: "协作仓库 / 做项目" },
    { href: "/pool.html", label: "模型与额度", note: "用了多少、还剩多少" },
    { href: "/usage.html", label: "用量", note: "用量分析与额度" },
    // 2026-10-23：长期 API 钥匙 + 接口地址（页面里自己生成）。工作台那把会失效的钥匙不在这页。
    { href: "/api.html", label: "API 钥匙", note: "生成钥匙、拿接口地址" },
    { href: "/my-feedback.html", label: "我的反馈", note: "我提过什么、管理员回了什么" },
    // 2026-10-05 改版：文档页从「大白话新手文档」重写成 **API 参考**（偏技术向）。
    // 为什么：旧的把「新手怎么用」和「接口参数/错误码」混在一页，两种读者互相拖累；
    //   而零基础的人本来就不该读文档页 —— 他们去「关于平台」和「怎么让想法变成真的」。
    // 现在这一页写给**工作台里的 AI** 和会写程序的人，所以目录条目也跟着换成接口口径。
    // ⚠️ 锚点必须和 docs.html 里真实的 section id 对上，否则点了没反应。
    { key: "docs", label: "文档", children: [
      { href: "/docs.html", label: "API 参考", note: "接口、参数、错误码" },
      { href: "/docs.html#auth", label: "认证与钥匙", note: "怎么拿、什么时候失效" },
      { href: "/docs.html#chat", label: "对话接口", note: "POST /v1/chat/completions" },
      { href: "/docs.html#models", label: "模型与额度", note: "model 填什么、钱怎么算" },
      { href: "/docs.html#tools", label: "MCP 工具", note: "让工作台里的 AI 替你做事" },
      // 2026-10-25：远程 MCP —— 社团电脑用设备码登录，连平台工作区
      { href: "/device.html", label: "接入设备", note: "给社团电脑授权 · 远程 MCP" },
      // 2026-11-13：qiao CLI —— 用自己的电脑 clone/push，设备钥匙可单独吊销
      { href: "/device.html#qiao", label: "命令行工具 qiao", note: "登录一次：仓库 / 同步 / dsh" },
      { href: "/docs.html#errors", label: "错误码", note: "报错了对着查" },
    ] },
    { href: "/about.html", label: "关于", note: "这是什么、谁做的" },
  ];

  // 按用途分组；入口信息仍以 CENTERS 为唯一来源。
  {
    var originals = CENTERS;
    function entries(paths) { return paths.map(function (path) { return originals.find(function (c) { return c.href === path; }); }); }
    CENTERS = [
      { href: window.PLATFORM_NAV_PREVIEW ? "/preview/home-layout.html" : "/", label: "我的空间" },
      originals[0],
      // 2026-11-29：大体积作品（3D）不进广场快照（单个项目 ≤20MB），但**入口在广场里**（#large 那一栏）
      { label: "作品与交流", children: entries(["/community.html", "/community.html#large", "/chat.html"]) },
      { label: "工具与资源", groups: [
        { label: "日常使用", children: entries(["/files.html", "/pool.html", "/usage.html"]) },
        { label: "开发与接入", children: entries(["/code.html", "/api.html"]).concat(originals.find(function (c) { return c.key === "docs"; }).children.filter(function (c) { return c.href.indexOf("/device.html") === 0; })) },
        { label: "帮助与支持", children: originals.find(function (c) { return c.key === "docs"; }).children.filter(function (c) { return c.href === "/docs.html"; }).concat(entries(["/my-feedback.html", "/about.html"])) }
      ] }
    ];
  }

  // ── 页面自己的入口（可选）──────────────────────────────────────────
  // 统一导航管"去哪"；下面这几个是"跟这个人有关"的操作（首页的通知 / 管理 / 用户名 / 退出）。
  // 页面在 <script src="/nav.js"> **之前** 定义：
  //   window.PLATFORM_NAV_EXTRA = [{ id, label, html, title, admin, onClick }]
  //     · id 原样落到按钮上 —— 页面里原来那行 `$("#logout").onclick = …` 一个字都不用改；
  //     · html 是按钮里的原始内容（铃铛要带那颗小红点，所以给 html 不给 label）；
  //     · admin:true 的项**先带 .hide**，页面拿到角色后自己摘（和从前一样，不用提前知道角色）。
  // 只在页面显式要的时候才渲染 —— 别的 19 个页面一个字节都不变。
  var EXTRA = window.PLATFORM_NAV_EXTRA || [];

  // ── 平台公告条（2026-10-17 加）───────────────────────────────────────
  // 位置：导航**底下**、同一个容器里，所以跟导航一样通栏、内容左右对齐（复用 .nav-bleed）。
  // 为什么数据写在这个文件里、不单独放 JSON：
  //   ① 平台每个页面都引 nav.js —— 加一条公告只改这里，不用挨个页面写；
  //   ② 同步渲染。fetch 一个 JSON 的话，条子会在首屏之后才插进来，每页都"往下跳一下"。
  // 定时规则：每条有自己的 from / to（北京时间，含边界），过期自动不显示；
  //   同一时刻有多条 → 每 6.5 秒轮换下一条（鼠标悬停/键盘聚焦时暂停，标签页切走时停表）。
  // 学生点 × 关掉：把**当前这几条**记在本机，就不再出现；以后有新公告照样会冒出来。
  // ⚠️ 改文案时正文别太长：手机上是"最多两行、放不下才省略"，超过 ~40 个汉字就会被切。
  var NOTICES = [
    {
      id: "flash-1017",
      from: "2026-10-17T00:00:00+08:00",
      to: "2026-10-27T23:59:59+08:00",
      tag: "模型更新",
      text: "DeepSeek V4.1 Flash（1017）上线：更准更快，稳定模式自动用新版。",
      href: "/docs.html#models",
      more: "模型与额度"
    },
    {
      id: "workspace-only",
      from: "2026-10-17T00:00:00+08:00",
      to: "2026-12-31T23:59:59+08:00",
      tag: "提醒",
      text: "平台随时会有破坏性更新：除了「工作区」，别的地方都可能变。",
      href: "/about.html",
      more: "为什么"
    },
    {
      id: "flash-feedback",
      from: "2026-10-24T00:00:00+08:00",
      to: "2026-11-07T23:59:59+08:00",
      tag: "用了一周",
      text: "新版 AI 用起来怎么样？一句话反馈就行，我们照着改。",
      href: "/my-feedback.html",
      more: "去反馈"
    }
  ];

  // 给预览页 / 排查用：能看到当前这份时间表（不参与渲染逻辑）
  window.__PUI_NOTICES = NOTICES;

  function mountNotices(box) {
    if (!NOTICES.length) return;
    var off = [];
    try { off = JSON.parse(localStorage.getItem("pui_notice_off") || "[]"); } catch (e) { off = []; }
    if (!Array.isArray(off)) off = [];
    var now = Date.now();
    var list = NOTICES.filter(function (n) {
      var a = n.from ? Date.parse(n.from) : 0;
      var b = n.to ? Date.parse(n.to) : Infinity;
      return now >= a && now <= b && off.indexOf(n.id) < 0;
    });
    if (!list.length) return;

    var bar = document.createElement("div");
    bar.className = "pui-notice nav-bleed";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "平台公告");

    var ico = document.createElement("span");
    ico.className = "pn-ico";
    ico.textContent = "📢";
    ico.setAttribute("aria-hidden", "true");
    var body = document.createElement("div");
    body.className = "pn-body";
    var text = document.createElement("span");
    text.className = "pn-text";
    var more = document.createElement("a");
    more.className = "pn-more";
    var x = document.createElement("button");
    x.type = "button";
    x.className = "pn-x";
    x.setAttribute("aria-label", "关闭公告");
    x.textContent = "×";
    body.appendChild(text);
    body.appendChild(more);
    bar.appendChild(ico);
    bar.appendChild(body);
    bar.appendChild(x);

    var i = 0;
    function paint(n) {
      text.textContent = n.text;
      if (n.href) {
        more.href = n.href;
        more.textContent = (n.more || "了解详情") + " →";
        more.style.display = "";
      } else {
        more.removeAttribute("href");
        more.textContent = "";
        more.style.display = "none";
      }
    }
    paint(list[0]);
    if (box.parentNode) box.parentNode.insertBefore(bar, box.nextSibling);
    box.classList.add("nav--notice");

    x.addEventListener("click", function () {
      stop();                               // 条子都没了，别再让定时器空转
      if (bar.parentNode) bar.parentNode.removeChild(bar);
      try {
        for (var k = 0; k < list.length; k++) if (off.indexOf(list[k].id) < 0) off.push(list[k].id);
        localStorage.setItem("pui_notice_off", JSON.stringify(off.slice(-20)));
      } catch (e) {}
    });

    // 只有一条就不用轮换 —— 也省一个定时器
    if (list.length < 2) return;

    var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    var timer = null;
    var paused = false;

    function step() {
      if (paused) return;
      bar.classList.add("is-out");
      setTimeout(function () {
        i = (i + 1) % list.length;
        paint(list[i]);
        bar.classList.remove("is-out");
      }, reduce ? 0 : 220);
    }
    function start() { if (!timer) timer = setInterval(step, 6500); }
    function stop() { if (timer) { clearInterval(timer); timer = null; } }
    function pause() { paused = true; }
    function resume() { paused = false; }

    bar.addEventListener("mouseenter", pause);
    bar.addEventListener("mouseleave", resume);
    bar.addEventListener("focusin", pause);
    bar.addEventListener("focusout", resume);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) stop(); else start();
    });
    start();
  }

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
    return '<a href="' + c.href + '"' + ((ME === c.href || (c.href === "/" && ME === "/index.html")) ? ' class="on"' : "") + '>' + c.label +
      (c.note ? '<small>' + c.note + '</small>' : "") + '</a>';
  }

  // ── 顶栏：手机上只剩「☰ + 平台名 + 工作台」，其余全部进抽屉 ──────────
  var html = '<button type="button" class="nav-burger" aria-label="打开菜单" aria-expanded="false">' +
    '<svg viewBox="0 0 18 14" width="18" height="14" aria-hidden="true">' +
    '<rect width="18" height="1.8" rx="0.9" fill="currentColor"/>' +
    '<rect y="6.1" width="18" height="1.8" rx="0.9" fill="currentColor"/>' +
    '<rect y="12.2" width="18" height="1.8" rx="0.9" fill="currentColor"/></svg></button>';
  html += '<div class="brand">零基础 AI 学习平台</div>';

  // ── 抽屉主体 ──────────────────────────────────────────────────────
  // 桌面上 .nav-items 是 display:contents —— 等于这个 div 不存在，
  // 子项照旧是 .nav 的 flex item，**布局与从前一字不差**；
  // 手机上同一个 div 变成从左侧滑出的竖排菜单。（见 nav.css）
  var inner = '<div class="nav-who"><b>零基础 AI 学习平台</b><span>选择要去的地方</span></div>';
  for (var i = 0; i < CENTERS.length; i++) {
    var c = CENTERS[i];
    if (c.admin && !admin) continue;
    if (c.groups) {
      var groups = c.groups.map(function (group) {
        return '<section class="nav-resource-group"><h3>' + group.label + '</h3>' + group.children.map(link).join("") + '</section>';
      }).join("");
      inner += '<div class="dp nav-resources"><button type="button" aria-expanded="false">' + c.label + '</button><div class="menu nav-resource-menu">' + groups + '</div></div>';
    } else if (c.children) {
      var kids = c.children.filter(function (k) { return !k.admin || admin; }).map(link).join("");
      inner += '<div class="dp"><button type="button">' + c.label + '</button><div class="menu">' + kids + '</div></div>';
    } else {
      inner += '<a href="' + c.href + '"' + ((ME === c.href || (c.href === "/" && ME === "/index.html")) ? ' class="on"' : "") + '>' + c.label + '</a>';
    }
  }
  // 页面自己的入口排在抽屉最下面（手机）/ 最右边（桌面，靠 nav.css 的 order）
  if (EXTRA.length) {
    var ex = "";
    for (var m = 0; m < EXTRA.length; m++) {
      var x = EXTRA[m];
      ex += '<button type="button" class="nav-x' + (x.admin ? " hide" : "") + '"' +
        (x.id ? ' id="' + x.id + '"' : "") +
        (x.title ? ' title="' + x.title + '"' : "") +
        (x.onClick ? ' data-nav-extra="' + m + '"' : "") + '>' + (x.html || x.label || "") + '</button>';
    }
    inner += '<div class="nav-extras">' + ex + '</div>';
  }

  html += '<div class="nav-items" id="navItems">' + inner + '</div>';
  // 首页是"回工作台"的落点，给自己一个「← 我的工作台」是废话 —— 那一页不渲染它。
  var isHome = location.pathname === "/" || /\/index\.html$/.test(location.pathname);
  html += '<span class="sp"></span>';
  if (!isHome && !window.PLATFORM_NAV_PREVIEW) html += '<a href="/" class="back"><span class="b-long">← 我的工作台</span><span class="b-short">工作台</span></a>';
  // 通栏：导航铺满版心，不跟着正文容器收窄（见 nav.css 里 .nav-bleed 的说明）
  box.className = "nav nav-bleed";
  box.innerHTML = html;
  mountNotices(box);

  // 页面在 EXTRA 里给的 onClick 在这里接上（页面自己用 id 绑定的那些不用管）
  if (EXTRA.length) {
    for (var n = 0; n < EXTRA.length; n++) {
      (function (x) {
        if (!x.onClick) return;
        var el = box.querySelector('[data-nav-extra="' + EXTRA.indexOf(x) + '"]');
        if (el) el.addEventListener("click", x.onClick);
      })(EXTRA[n]);
    }
  }

  // 手机上没有 hover：点一下展开/收起
  var dps = box.querySelectorAll(".dp");
  for (var j = 0; j < dps.length; j++) {
    (function (dp) {
      dp.querySelector("button").addEventListener("click", function (e) {
        e.stopPropagation();
        var open = dp.classList.contains("open");
        for (var k = 0; k < dps.length; k++) {
          dps[k].classList.remove("open");
          dps[k].querySelector("button").setAttribute("aria-expanded", "false");
        }
        if (!open) dp.classList.add("open");
        dp.querySelector("button").setAttribute("aria-expanded", String(!open));
      });
    })(dps[j]);
  }
  document.addEventListener("click", function () {
    for (var k = 0; k < dps.length; k++) {
      dps[k].classList.remove("open");
      dps[k].querySelector("button").setAttribute("aria-expanded", "false");
    }
  });

  // ── 手机：汉堡 → 左侧抽屉 ─────────────────────────────────────────
  // 桌面完全不参与（全都靠 CSS 的 @media 开关，这里只管"开/关"这个状态）。
  // body.nav-locked 既锁滚动、又点亮遮罩（见 nav.css）。
  var burger = box.querySelector(".nav-burger");
  var drawer = box.querySelector(".nav-items");
  var scrim = document.createElement("div");
  scrim.className = "nav-scrim";
  document.body.appendChild(scrim);

  function setOpen(open) {
    box.classList.toggle("nav-open", open);
    document.body.classList.toggle("nav-locked", open);
    if (burger) burger.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function isOpen() { return box.classList.contains("nav-open"); }

  if (burger) {
    burger.addEventListener("click", function (e) {
      e.stopPropagation();
      setOpen(!isOpen());
    });
  }
  scrim.addEventListener("click", function () { setOpen(false); });
  document.addEventListener("keydown", function (e) {
    if ((e.key === "Escape" || e.keyCode === 27) && isOpen()) setOpen(false);
  });
  // 点抽屉里的任何一个链接 → 先收起（跳转前留一帧动画，视觉上不突兀）
  if (drawer) {
    drawer.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a") : null;
      if (a) setOpen(false);
    });
  }
  // 窗口被拉宽（转回桌面）时复位，免得桌面残留一个打开状态
  window.addEventListener("resize", function () {
    if (window.innerWidth > 720 && isOpen()) setOpen(false);
  });
})();
