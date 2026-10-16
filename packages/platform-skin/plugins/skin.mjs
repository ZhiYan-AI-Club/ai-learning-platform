/**
 * platform-skin —— AI 学习平台的 dsh 皮肤。
 *
 * 做法（不动 dsh 源码）：往 dsh 的 index 响应里注入一段 CSS，
 * 只覆盖 --dsw-alias-* 这一层语义 token —— 那正是 dsh 官方留给第三方主题的位置。
 *
 * 用 host 侧的 tapIndex(html => html) 实现：dsh-host-webserver 公开的 HTML 变换钩子。
 */
export const name = "platform-skin";
/** 需要 webServer 服务来注册 index 变换 */
export const inject = ["webServer"];

const STYLE_OPEN = '<style data-platform-skin="1">';
// dsh 的主题样式是客户端 JS 动态 append 到 <head> 的，位置在我们之后 ——
// 同特异性下后出现的赢，所以每条声明都必须 !important，否则皮肤看不见效果。
const RAW_CSS = "/* AI 学习平台皮肤：把 dsh 的设计 token 换成平台的配色与字体 */\n/* 只覆盖 alias（语义）层 —— 这是 dsh 官方给第三方主题留的位置 */\n:root, body[data-ds-dark-theme] {\n  /* 背景层次 */\n  --dsw-alias-bg-base: #0b0f17;\n  --dsw-alias-bg-layer-1: #141b26;\n  --dsw-alias-bg-layer-2: #1b2433;\n  --dsw-alias-bg-layer-3: #202b3d;\n  --dsw-alias-bg-overlay: rgba(11, 15, 23, 0.72);\n  --dsw-alias-bg-skeleton: #1b2433;\n  --dsw-alias-bg-module-platform: #141b26;\n  --dsw-alias-bg-multi-select: rgba(77, 141, 255, 0.14);\n  --dsw-alias-bg-mask-1: rgba(11, 15, 23, 0.4);\n  --dsw-alias-bg-mask-2: rgba(11, 15, 23, 0.6);\n  --dsw-alias-bg-mask-3: rgba(11, 15, 23, 0.8);\n  --dsw-alias-bg-mask-drop: rgba(11, 15, 23, 0.9);\n  --dsw-alias-bg-mask-photo: rgba(11, 15, 23, 0.5);\n\n  /* 文字 */\n  --dsw-alias-label-primary: #e6edf7;\n  --dsw-alias-label-primary-bluish: #e6edf7;\n  --dsw-alias-label-primary-foreground: #e6edf7;\n  --dsw-alias-label-primary-inverted: #0b0f17;\n  --dsw-alias-label-secondary: #b6c2d4;\n  --dsw-alias-label-tertiary: #8b9bb4;\n  --dsw-alias-label-caption: #8b9bb4;\n  --dsw-alias-label-dimmed: #6b7a91;\n  --dsw-alias-label-primary-dimmed: #9aa8bd;\n\n  /* 边框 */\n  --dsw-alias-border-l1: #1c2635;\n  --dsw-alias-border-l2: #243044;\n  --dsw-alias-border-l3: #2e3b52;\n  --dsw-alias-border-l4: #3a4a66;\n  --dsw-alias-border-l2-darkmode-thin: #243044;\n  --dsw-alias-border-inverted: #e6edf7;\n  --dsw-alias-border-inverted2: #b6c2d4;\n\n  /* 品牌色（平台用的是 #4d8dff）*/\n  --dsw-alias-brand-primary: #4d8dff;\n  --dsw-alias-brand-primary-invert: #0b0f17;\n  --dsw-alias-brand-text: #4d8dff;\n  --dsw-alias-link: #4d8dff;\n\n  /* 按钮 */\n  --dsw-alias-button-primary-fill: #4d8dff;\n  --dsw-alias-button-primary-hover: #6ba1ff;\n  --dsw-alias-button-primary-dimmed: rgba(77, 141, 255, 0.35);\n  --dsw-alias-button-info-fill: #4d8dff;\n  --dsw-alias-button-info-hover: #6ba1ff;\n  --dsw-alias-button-elevated-fill: #1b2433;\n  --dsw-alias-button-floating-fill: #1b2433;\n  --dsw-alias-button-floating-hover: #202b3d;\n  --dsw-alias-button-contrast-fill: #e6edf7;\n  --dsw-alias-button-tool-bar-fill: transparent;\n  --dsw-alias-button-tool-bar-fill-invisible: transparent;\n  --dsw-alias-button-tool-bar-hover: rgba(77, 141, 255, 0.12);\n  --dsw-alias-button-ghost-active-fill: rgba(77, 141, 255, 0.14);\n  --dsw-alias-button-ghost-active-hover: rgba(77, 141, 255, 0.2);\n  --dsw-alias-button-ghost-active-border: #4d8dff;\n\n  /* 交互态 */\n  --dsw-alias-interactive-bg-hover: rgba(77, 141, 255, 0.1);\n  --dsw-alias-interactive-bg-hover-accent: rgba(77, 141, 255, 0.18);\n  --dsw-alias-interactive-bg-hover-solid: #202b3d;\n  --dsw-alias-interactive-bg-hover-danger: rgba(255, 107, 107, 0.14);\n  --dsw-alias-interactive-bg-active: rgba(77, 141, 255, 0.16);\n\n  /* 状态色（和平台一致）*/\n  --dsw-alias-state-success-primary: #3ddc97;\n  --dsw-alias-state-success-secondary: #2fb87d;\n  --dsw-alias-state-success-tertiary: rgba(61, 220, 151, 0.14);\n  --dsw-alias-state-error-primary: #ff6b6b;\n  --dsw-alias-state-error-secondary: #e05555;\n  --dsw-alias-state-warn-primary: #ffb545;\n  --dsw-alias-state-warn-secondary: #e0a03c;\n  --dsw-alias-state-warn-tertiary: rgba(255, 181, 69, 0.14);\n  --dsw-alias-state-warn-label: #ffb545;\n  --dsw-alias-state-business-primary: #4d8dff;\n  --dsw-alias-state-business-tertiary: rgba(77, 141, 255, 0.14);\n\n  /* 代码块与 Markdown */\n  --dsw-alias-markdown-code-block: #0f1723;\n  --dsw-alias-markdown-code-block-banner: #141b26;\n  --dsw-alias-markdown-inline-code: #0f1723;\n  --dsw-alias-markdown-placeholder: #6b7a91;\n  --dsw-alias-markdown-tag: #4d8dff;\n  --dsw-alias-markdown-citation: #8b9bb4;\n  --dsw-alias-markdown-code-segment-selected: rgba(77, 141, 255, 0.18);\n  --dsw-alias-markdown-code-segment-unselected: transparent;\n\n  /* 滚动条 / 气泡 */\n  --dsw-alias-scrollbar-bg-l1: transparent;\n  --dsw-alias-scrollbar-bg-l2: transparent;\n  --dsw-alias-scrollbar-hover-l1: rgba(139, 155, 180, 0.35);\n  --dsw-alias-scrollbar-hover-l2: rgba(139, 155, 180, 0.45);\n  --dsw-alias-toast-bg: #1b2433;\n  --dsw-alias-tooltip-bg: #1b2433;\n\n  /* 字体：和平台一致（中文优先）*/\n  --dsw-font-family: -apple-system, BlinkMacSystemFont, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n  /* ── A 档：换“长相”（字号 / 形状 / 浮层 / 组件底色），2026-09-22 ── */\n  /* 字号整体上浮 1~2px、行高放松 —— 对零基础学生更友好（这是最直观的一档）*/\n  --dsw-font-xxxs-11: 12px/19px var(--dsw-font-family);\n  --dsw-font-xxs-12: 13px/21px var(--dsw-font-family);\n  --dsw-font-xs-13: 14px/22px var(--dsw-font-family);\n  --dsw-font-xs-strong-13: 600 14px/22px var(--dsw-font-family);\n  --dsw-font-sm-13: 14px/22px var(--dsw-font-family);\n  --dsw-font-s-14: 15px/24px var(--dsw-font-family);\n  --dsw-font-s-strong-14: 600 15px/24px var(--dsw-font-family);\n  --dsw-font-base-16: 17px/27px var(--dsw-font-family);\n  --dsw-font-base-strong-16: 600 17px/27px var(--dsw-font-family);\n  --dsw-font-m-18: 19px/30px var(--dsw-font-family);\n  --dsw-font-l-20: 22px/34px var(--dsw-font-family);\n  /* 复合 token 之外，字号子属性也一起改（有用到 font-size: var(…-font-size) 的地方）*/\n  --dsw-font-xxxs-11-font-size: 12px;\n  --dsw-font-xxxs-11-line-height: 19px;\n  --dsw-font-xxs-12-font-size: 13px;\n  --dsw-font-xxs-12-line-height: 21px;\n  --dsw-font-xs-13-font-size: 14px;\n  --dsw-font-xs-13-line-height: 22px;\n  --dsw-font-s-14-font-size: 15px;\n  --dsw-font-s-14-line-height: 24px;\n  --dsw-font-base-16-font-size: 17px;\n  --dsw-font-base-16-line-height: 27px;\n  --dsw-font-m-18-font-size: 19px;\n  --dsw-font-m-18-line-height: 30px;\n  --dsw-font-l-20-font-size: 22px;\n  --dsw-font-l-20-line-height: 34px;\n  /* 形状：去掉 dsh 默认的“超级椭圆”，改成标准圆角 —— 一眼就不像原版 */\n  --dsw-corner-shape: round;\n  /* 浮层：更柔更大的投影，做出“卡片”感（原来几乎是贴着边的细线）*/\n  --dsw-elevation-soft: 0 1px 2px rgba(0,0,0,.18), 0 6px 18px rgba(0,0,0,.22);\n  --dsw-elevation-panel: 0 0 0 .5px var(--dsw-elevation-stroke-color), 0 8px 28px rgba(0,0,0,.32);\n  --dsw-elevation-prominent: 0 0 0 .5px var(--dsw-elevation-stroke-color), 0 14px 44px rgba(0,0,0,.42);\n  /* 组件底色：侧栏 / 菜单 / 输入框跟平台面板对齐 */\n  --dsw-specific-sidebar-fill: #0f141d;\n  --dsw-specific-menu: #1b2433;\n  --dsw-specific-input-major: #0d1119;\n/* ── 手机端（2026-09-25）：dsh 是给桌面写的三栏布局。390px 下它自己会收成「56px 图标条 + 正文」，布局本身没问题；问题是图标条里的按钮只有 28px 高（量过），手指点不准。这里只放大触控目标，不动布局，桌面端完全不受影响。 ── */\n@media (max-width: 640px) {\n  [class*=\"sidebarCol\"] button, [class*=\"sidebarCol\"] [role=\"button\"], [class*=\"sidebarCol\"] a { min-width: 44px !important; min-height: 44px !important; }\n  [class*=\"centerCol\"] button { min-height: 36px !important; }\n  /* 输入框那一排小工具（指令/添加附件，量到 28×36）＋ 右侧预览面板顶栏的图标按钮（28×28） */\n  [class*=\"_tools\"] button, [class*=\"_tabStrip\"] button, [class*=\"_tabStrip\"] [role=\"button\"], [class*=\"_stripChrome\"] button, [class*=\"_stripChrome\"] [role=\"button\"] { min-width: 34px !important; min-height: 34px !important; }\n  [class*=\"inputArea\"], [class*=\"composer\"], [class*=\"Composer\"] { padding-bottom: max(8px, env(safe-area-inset-bottom)) !important; }\n}\n\n/* 思考链的显示：**皮肤故意不管**（2026-09-26 定了）。\n   dsh 默认把「一轮结束后」的过程折起来，点那行「过程」「思考」就能看全文 —— 那就是 DSH 原本的配置。\n   我先加过一条 CSS 强制展开（理由是「同学以为 AI 不思考」），他试过之后说得很直接：\n   「有没有一种可能，就不要渲染，就 DSH 原本的配置就可以了呢」→ 已撤掉，两份文件都不碰它。\n   教训：**显示层是用户的习惯，别替用户改默认**；该做的是解释「点一下能看」，不是改成别的样子。 */";

const CSS = RAW_CSS.replace(/^(\s*--[\w-]+:[^;]+);$/gm, "$1 !important;");

// 光靠配色很难"一眼看出"：dsh 默认深色是 #151517（中性灰），平台是 #0b0f17（蓝黑），
// 同属深色系，差异微妙。所以补一个一眼可见的平台标识：把浏览器标签页标题固定成平台名。
const SCRIPT =
  '<script data-platform-skin-js>' +
  '(function(){var T="AI 学习平台 · 工作台";' +
  'function set(){if(document.title!==T){document.title=T;}}' +
  'set();' +
  'try{new MutationObserver(set).observe(document.head,{childList:true,subtree:true,characterData:true});}catch(e){}' +
  'document.addEventListener("DOMContentLoaded",set);' +
  '})();' +
  '</' + 'script>';

/* ── 手机端（≤720px）：「顶栏 ☰ + 内容满宽 + 左抽屉」（豆包/元宝式，2026-10-05 重做）──
   为什么重做：上一版只是把「展开的侧栏」变浮层，但 56px 图标栏仍常驻 ——
   390px 的手机上内容只剩 334px，而且那条裸图标竖条跟平台其它页面（顶栏 ☰）不是一个形态。
   现在的形态（对标豆包/元宝的手机端）：
     · 内容满宽（390px），图标栏整个收掉；
     · 顶部一条磨砂顶栏：左 ☰ 开抽屉，右 ＋ 新建会话（都是借 dsh 原生按钮的 onClick，
       **不碰它的状态机**——点遮罩关抽屉也还是去点它自己的「收起侧边栏」）；
     · 点 ☰ 后侧栏以浮层抽屉滑出 + 遮罩压暗。
   关键实测数据（本机 wbtest 实例，390×844）：
     · dsh 浮层 _overlayLayer 的 z-index 只有 20 → 顶栏取 z=10：盖得住正文，
       又**不会挡住 dsh 自己的下拉/弹层**（它们都渲染在 overlayLayer 里）；
     · frame 的 grid 行高是写死的 844px，动它有风险 → 顶栏的位置用
       **centerCol 的 padding-top** 让出来（centerCol 是 flex+overflow:hidden，
       border-box 下 padding 直接压缩内容区，输入框仍然贴底）；
     · 图标栏收成 0 宽但**保留 DOM**（overflow:hidden，不是 display:none）——
       程序化 .click() 照样能触发里面的原生按钮。
   选择器：dsh 的类名是 CSS Modules 哈希（pI_x6G_sidebarCol），前缀随版本变，
   所以只认 localName 后缀 `_sidebarCol` / `_centerCol` / `_frame`，选到后由 JS
   打上自己的 data-pui-* 属性，CSS 一律只用自己打的属性。
   ⚠️ 用 `$=`（结尾）而不是 `*=`：实测 `[class*="frame"]`、`[class*="centerCol"]`
      都可能撞上别的元素，`$=` 各自只命中 1 个。 */
const MOBILE_CSS = [
  /* 顶栏本体：磨砂、贴顶；桌面 display:none，只有手机上显示 */
  "[data-pui-topbar]{",
  "  position: fixed; top: 0; left: 0; right: 0; z-index: 10;",
  "  height: var(--pui-wb-topbar-h, 50px);",
  "  display: none; align-items: center; gap: 2px; padding: 0 8px;",
  "  background: rgba(11, 15, 23, .82);",
  "  -webkit-backdrop-filter: blur(18px) saturate(1.4); backdrop-filter: blur(18px) saturate(1.4);",
  "  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.07));",
  "  color: var(--dsw-alias-label-primary, #e6edf7);",
  "}",
  "[data-pui-topbar] button{appearance:none;border:0;background:transparent;color:inherit;",
  "  width:44px;height:44px;margin:0;padding:0;border-radius:10px;cursor:pointer;",
  "  display:flex;align-items:center;justify-content:center;font-family:inherit;}",
  "[data-pui-topbar] button:active{background:var(--dsw-alias-bg-mask-1, rgba(255,255,255,.08));}",
  "[data-pui-topbar] svg{width:22px;height:22px;display:block;}",
  "[data-pui-topbar] .pui-tb-spacer{flex:1 1 auto;}",

  "@media (max-width: 720px) {",
  "  :root { --pui-wb-topbar-h: calc(50px + env(safe-area-inset-top, 0px)); }",
  /* ① 图标栏收掉：三列变 0/满/0，内容列吃满整行 */
  "  html[data-pui-m] [data-pui-frame] { grid-template-columns: 0px minmax(0px, 1fr) 0px !important; }",
  "  html[data-pui-m] [data-pui-center] { grid-column: 2 / 4 !important; box-sizing: border-box !important;",
  "    padding-top: var(--pui-wb-topbar-h, 50px) !important; }",
  /* ② 图标栏藏起来（保留 DOM，顶栏按钮借它的 onClick） */
  "  html[data-pui-m] [data-pui-sidebar] { width: 0 !important; min-width: 0 !important;",
  "    overflow: hidden !important; opacity: 0 !important; pointer-events: none !important; }",
  /* ③ 展开时 = 左抽屉（浮层 + 遮罩） */
  "  html[data-pui-m][data-pui-sb] [data-pui-sidebar] {",
  "    position: fixed !important; top: 0; right: auto; bottom: 0; left: 0;",
  "    width: min(85vw, 330px) !important; max-width: 330px; min-width: 0 !important;",
  "    opacity: 1 !important; pointer-events: auto !important;",
  "    z-index: 2147483001;",
  "    border-right: 1px solid var(--dsw-alias-border-l2, rgba(140, 140, 140, .28));",
  "    box-shadow: 0 18px 48px rgba(0, 0, 0, .45);",
  "    animation: puiSbIn .18s cubic-bezier(.22, .61, .36, 1);",
  "  }",
  "  [data-pui-scrim] {",
  "    position: fixed; top: 0; right: 0; bottom: 0; left: 0;",
  "    z-index: 2147483000; background: var(--dsw-alias-bg-mask-2, rgba(8, 12, 20, .5));",
  "    opacity: 0; pointer-events: none; transition: opacity .18s ease;",
  "  }",
  "  html[data-pui-m][data-pui-sb] [data-pui-scrim] { opacity: 1; pointer-events: auto; }",
  /* ④ 顶栏显示 */
  "  html[data-pui-m] [data-pui-topbar] { display: flex; }",
  "  @keyframes puiSbIn { from { transform: translateX(-100%); } to { transform: none; } }",
  "  @media (prefers-reduced-motion: reduce) {",
  "    html[data-pui-sb] [data-pui-sidebar] { animation: none; }",
  "    [data-pui-scrim] { transition: none; }",
  "  }",
  "}",
].join("\n");

/* ── 「别在一个会话里乱切模型」提示（2026-10-04 加）──────────────────────
   为什么要有它：切模型会让上游的前缀缓存**部分作废**，而学生看不到这个代价。
   实测（线上 again 的真实会话，切过模型的那两个）：
     切换那一步的未缓存输入 = 136,200 / 150,014 / 212,962 token（一个会话里三次切换）
     而同一会话的「正常步」只有 ~230 token —— 差了三个数量级。
   代价不在「切一次」，而在**每次切都要把当前上下文重新算一遍**：
   上下文越长越贵，而学生正处在「想让 AI 更聪明所以切到深度思考」的心态里 ——
   偏偏那时候上下文最长。
   ⚠️ 它不是「切了会坏」的恐吓：实测切完下一轮就恢复正常命中。所以文案只讲**代价**，
      不讲「禁止」，也不拦截操作（拦了就成了我们替学生做决定）。
   位置：贴在工作台底部居中，8 秒后自己淡出；只提示一次（localStorage 记），
   免得变成一个每次切都跳的骚扰。 */
const MODEL_SWITCH_CSS = [
  "[data-pui-switchtip]{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483002;",
  "  max-width:min(92vw,520px);padding:11px 15px;border-radius:12px;",
  "  background:var(--dsw-alias-bg-overlay,rgba(11,15,23,.9));",
  "  border:1px solid var(--dsw-alias-border-l3,#2e3b52);",
  "  color:var(--dsw-alias-label-primary,#e6edf7);font-size:13px;line-height:1.5;",
  "  box-shadow:0 14px 40px rgba(0,0,0,.45);opacity:0;transition:opacity .22s ease;pointer-events:none;}",
  "[data-pui-switchtip][data-on]{opacity:1;}",
  "[data-pui-switchtip] b{color:var(--dsw-alias-brand-primary,#4d8dff);font-weight:600;}",
  "@media (prefers-reduced-motion:reduce){[data-pui-switchtip]{transition:none;}}",
].join("\n");

// 开合状态由 dsh 管（它改 frame 上的 data-sidebar-collapsed）。这里只做三件事：
// ① 给自己的节点打标记；② 把「手机」翻成 html[data-pui-m]、「它展开了」翻成
//    html[data-pui-sb] 给 CSS 用；③ 造顶栏（☰ / ＋），点击时去点 dsh 原生的
//    「打开侧边栏」「新建会话」按钮 —— 只借它的 onClick，不碰它的状态机。
const MOBILE_SCRIPT =
  '<script data-platform-mobile-nav>' +
  '(function(){' +
  'var D=document,H=D.documentElement;' +
  'var MQ=window.matchMedia?window.matchMedia("(max-width: 720px)"):null;' +
  'var SVG_MENU=\'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>\';' +
  'var SVG_PLUS=\'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>\';' +
  'function pick(a,b){var n=D.querySelector(a);return n||(b?D.querySelector(b):null);}' +
  'function frame(){return pick("[class$=_frame]","[class*=frame]");}' +
  'function col(){return pick("[class$=_sidebarCol]","[class*=sidebarCol]");}' +
  'function center(){return pick("[class$=_centerCol]","[class*=centerCol]");}' +
  'var scrim=null,bar=null;' +
  'function ensureScrim(){' +
  'if(scrim&&scrim.isConnected)return scrim;' +
  'scrim=D.createElement("div");scrim.setAttribute("data-pui-scrim","");' +
  'scrim.addEventListener("click",collapse);' +
  'D.body.appendChild(scrim);return scrim;}' +
  'function railBtn(re){' +
  'var c=col();if(!c)return null;var bs=c.querySelectorAll("button"),i,a;' +
  'for(i=0;i<bs.length;i++){a=bs[i].getAttribute("aria-label")||"";' +
  'if(re.test(a))return bs[i];}return null;}' +
  'function collapseBtn(){return railBtn(/collapse|close|\\u6536\\u8d77|\\u5173\\u95ed/i);}' +
  'function collapse(){var b=collapseBtn();if(b)b.click();}' +
  'function ensureBar(){' +
  'if(bar&&bar.isConnected)return bar;' +
  'bar=D.createElement("div");bar.setAttribute("data-pui-topbar","");' +
  'bar.innerHTML=\'<button type="button" aria-label="打开侧边栏菜单">\'+' +
  'SVG_MENU+\'</button><span class="pui-tb-spacer"></span>\'+' +
  '\'<button type="button" aria-label="新建会话">\'+' +
  'SVG_PLUS+\'</button>\';' +
  'bar.children[0].addEventListener("click",function(){' +
  'var b=railBtn(/open sidebar|\\u6253\\u5f00\\u4fa7\\u8fb9\\u680f/i);if(b)b.click();});' +
  'bar.children[2].addEventListener("click",function(){' +
  'var b=railBtn(/new session|\\u65b0\\u5efa\\u4f1a\\u8bdd/i);if(b)b.click();});' +
  'D.body.appendChild(bar);return bar;}' +
  'function sync(){' +
  'var f=frame(),c=col();if(!f||!c)return;' +
  'if(!f.hasAttribute("data-pui-frame"))f.setAttribute("data-pui-frame","");' +
  'if(!c.hasAttribute("data-pui-sidebar"))c.setAttribute("data-pui-sidebar","");' +
  'var ce=center();if(ce&&!ce.hasAttribute("data-pui-center"))ce.setAttribute("data-pui-center","");' +
  'var mobile=(!MQ||MQ.matches);' +
  'if(mobile){H.setAttribute("data-pui-m","");ensureBar();}' +
  'else H.removeAttribute("data-pui-m");' +
  'if(mobile&&!f.hasAttribute("data-sidebar-collapsed")){' +
  'H.setAttribute("data-pui-sb","");ensureScrim();}' +
  'else H.removeAttribute("data-pui-sb");}' +
  'var raf=0;function schedule(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;sync();});}' +
  'try{new MutationObserver(schedule).observe(D.documentElement,' +
  '{childList:true,subtree:true,attributes:true,attributeFilter:["style","data-sidebar-collapsed"]});}catch(e){}' +
  'if(MQ&&MQ.addEventListener)MQ.addEventListener("change",schedule);' +
  'if(D.readyState!=="loading")sync();else D.addEventListener("DOMContentLoaded",sync);' +
  '})();' +
  '</' + 'script>';


/* 「切模型要重算缓存」提示的 JS。
   怎么知道学生切了模型：dsh 的模型菜单是它自己的组件，我们不碰它的状态机，
   只**观察**它写出来的结果 —— 切换成功后会弹一句（或菜单关闭）。
   更稳的判据：盯着「触发按钮上的模型名」有没有变。
   ⚠️ 只在**已经聊过**的会话里提示（有历史才有缓存可丢）；新会话不打扰。 */
const MODEL_SWITCH_SCRIPT =
  '<script data-platform-switchtip>' +
  '(function(){' +
  'var D=document;' +
  'var KEY="pui-model-switch-tip";' +
  'function seen(){try{return localStorage.getItem(KEY)==="1";}catch(e){return false;}}' +
  'function mark(){try{localStorage.setItem(KEY,"1");}catch(e){}}' +
  /* 会话里有没有内容：有历史才谈得上"缓存会被重算" */
  'function hasHistory(){' +
  'try{' +
  'var m=D.querySelectorAll("[class$=_message],[class$=_bubble],article");' +
  'return m.length>3;' +
  '}catch(e){return false;}}' +
  'var tip=null,timer=0;' +
  'function show(){' +
  'if(seen()||!hasHistory())return;' +
  'if(!tip){tip=D.createElement("div");tip.setAttribute("data-pui-switchtip","");' +
  'tip.innerHTML="换模型会让这次对话的<b>上下文重新计算一遍</b>（缓存作废）。" +' +
  '"对话越长，这一步越费时间、越耗额度。想比较模型，建议<b>开一个新对话</b>再试。";' +
  'D.body.appendChild(tip);}' +
  'requestAnimationFrame(function(){tip.setAttribute("data-on","");});' +
  'mark();' +
  'clearTimeout(timer);' +
  'timer=setTimeout(function(){if(tip)tip.removeAttribute("data-on");},8000);}' +
  /* 怎么认出「学生切了模型」：不碰 dsh 的状态机，只读它**已经渲染出来**的结果。
     三个候选信号，从稳到弱（dsh 的类名是 CSS Modules 哈希，前缀随版本变，
     所以一律只认 localName 后缀 —— 和本文件手机端那段同一个规矩）：
       ① [class$=_trigger] 的 title 属性 —— dsh 把当前模型名写在这里（client.js:593 title=triggerLabel）
       ② 同上元素的 aria-label（中文是「选择模型，当前 xxx」）—— 改语言就会变，只作补充
       ③ [class$=_triggerLabel] 的文本
     ⚠️ 不要用 [aria-label*=模型] 这种：换语言/换文案就失效，而失效是**静默**的
        （提示再也不出现，没人会发现）。 */
  'var last=null;' +
  'function modelName(){' +
  'var n=D.querySelector("[class$=_trigger]");' +
  'if(!n){n=D.querySelector("[class$=_triggerLabel]");}' +
  'if(!n)return null;' +
  'var t=n.getAttribute("title")||"";' +
  'var a=n.getAttribute("aria-label")||"";' +
  'var x=(n.textContent||"").slice(0,60);' +
  'var s=t+"|"+a+"|"+x;' +
  'return s.replace(/\\s+/g," ").trim()||null;}' +
  'function check(){' +
  'var cur=modelName();' +
  'if(cur===null)return;' +
  'if(last!==null&&cur!==last)show();' +
  'last=cur;}' +
  'setInterval(check,700);' +
  '})();' +
  '</' + 'script>';

export function apply(ctx) {
  ctx.logger?.info?.("platform-skin: loaded (AI 学习平台皮肤)");
  ctx.effect(() => ctx.webServer.tapIndex((html) => {
    if (html.includes("data-platform-skin")) return html;   // 幂等，避免重复注入
    if (!html.includes("</head>")) return html;
    return html.replace("</head>",
      STYLE_OPEN + CSS + "</style>" +
      '<style data-platform-mobile-nav>' + MOBILE_CSS + "</style>" +
      '<style data-platform-switchtip-css>' + MODEL_SWITCH_CSS + "</style>" +
      SCRIPT + MOBILE_SCRIPT + MODEL_SWITCH_SCRIPT + "</head>");
  }), "platform-skin: inject alias tokens + mobile drawer + switch tip");
}