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
const RAW_CSS = "/* AI 学习平台皮肤：把 dsh 的设计 token 换成平台的配色与字体 */\n/* 只覆盖 alias（语义）层 —— 这是 dsh 官方给第三方主题留的位置 */\n:root, body[data-ds-dark-theme] {\n  /* 背景层次 */\n  --dsw-alias-bg-base: #0b0f17;\n  --dsw-alias-bg-layer-1: #141b26;\n  --dsw-alias-bg-layer-2: #1b2433;\n  --dsw-alias-bg-layer-3: #202b3d;\n  --dsw-alias-bg-overlay: rgba(11, 15, 23, 0.72);\n  --dsw-alias-bg-skeleton: #1b2433;\n  --dsw-alias-bg-module-platform: #141b26;\n  --dsw-alias-bg-multi-select: rgba(77, 141, 255, 0.14);\n  --dsw-alias-bg-mask-1: rgba(11, 15, 23, 0.4);\n  --dsw-alias-bg-mask-2: rgba(11, 15, 23, 0.6);\n  --dsw-alias-bg-mask-3: rgba(11, 15, 23, 0.8);\n  --dsw-alias-bg-mask-drop: rgba(11, 15, 23, 0.9);\n  --dsw-alias-bg-mask-photo: rgba(11, 15, 23, 0.5);\n\n  /* 文字 */\n  --dsw-alias-label-primary: #e6edf7;\n  --dsw-alias-label-primary-bluish: #e6edf7;\n  --dsw-alias-label-primary-foreground: #e6edf7;\n  --dsw-alias-label-primary-inverted: #0b0f17;\n  --dsw-alias-label-secondary: #b6c2d4;\n  --dsw-alias-label-tertiary: #8b9bb4;\n  --dsw-alias-label-caption: #8b9bb4;\n  --dsw-alias-label-dimmed: #6b7a91;\n  --dsw-alias-label-primary-dimmed: #9aa8bd;\n\n  /* 边框 */\n  --dsw-alias-border-l1: #1c2635;\n  --dsw-alias-border-l2: #243044;\n  --dsw-alias-border-l3: #2e3b52;\n  --dsw-alias-border-l4: #3a4a66;\n  --dsw-alias-border-l2-darkmode-thin: #243044;\n  --dsw-alias-border-inverted: #e6edf7;\n  --dsw-alias-border-inverted2: #b6c2d4;\n\n  /* 品牌色（平台用的是 #4d8dff）*/\n  --dsw-alias-brand-primary: #4d8dff;\n  --dsw-alias-brand-primary-invert: #0b0f17;\n  --dsw-alias-brand-text: #4d8dff;\n  --dsw-alias-link: #4d8dff;\n\n  /* 按钮 */\n  --dsw-alias-button-primary-fill: #4d8dff;\n  --dsw-alias-button-primary-hover: #6ba1ff;\n  --dsw-alias-button-primary-dimmed: rgba(77, 141, 255, 0.35);\n  --dsw-alias-button-info-fill: #4d8dff;\n  --dsw-alias-button-info-hover: #6ba1ff;\n  --dsw-alias-button-elevated-fill: #1b2433;\n  --dsw-alias-button-floating-fill: #1b2433;\n  --dsw-alias-button-floating-hover: #202b3d;\n  --dsw-alias-button-contrast-fill: #e6edf7;\n  --dsw-alias-button-tool-bar-fill: transparent;\n  --dsw-alias-button-tool-bar-fill-invisible: transparent;\n  --dsw-alias-button-tool-bar-hover: rgba(77, 141, 255, 0.12);\n  --dsw-alias-button-ghost-active-fill: rgba(77, 141, 255, 0.14);\n  --dsw-alias-button-ghost-active-hover: rgba(77, 141, 255, 0.2);\n  --dsw-alias-button-ghost-active-border: #4d8dff;\n\n  /* 交互态 */\n  --dsw-alias-interactive-bg-hover: rgba(77, 141, 255, 0.1);\n  --dsw-alias-interactive-bg-hover-accent: rgba(77, 141, 255, 0.18);\n  --dsw-alias-interactive-bg-hover-solid: #202b3d;\n  --dsw-alias-interactive-bg-hover-danger: rgba(255, 107, 107, 0.14);\n  --dsw-alias-interactive-bg-active: rgba(77, 141, 255, 0.16);\n\n  /* 状态色（和平台一致）*/\n  --dsw-alias-state-success-primary: #3ddc97;\n  --dsw-alias-state-success-secondary: #2fb87d;\n  --dsw-alias-state-success-tertiary: rgba(61, 220, 151, 0.14);\n  --dsw-alias-state-error-primary: #ff6b6b;\n  --dsw-alias-state-error-secondary: #e05555;\n  --dsw-alias-state-warn-primary: #ffb545;\n  --dsw-alias-state-warn-secondary: #e0a03c;\n  --dsw-alias-state-warn-tertiary: rgba(255, 181, 69, 0.14);\n  --dsw-alias-state-warn-label: #ffb545;\n  --dsw-alias-state-business-primary: #4d8dff;\n  --dsw-alias-state-business-tertiary: rgba(77, 141, 255, 0.14);\n\n  /* 代码块与 Markdown */\n  --dsw-alias-markdown-code-block: #0f1723;\n  --dsw-alias-markdown-code-block-banner: #141b26;\n  --dsw-alias-markdown-inline-code: #0f1723;\n  --dsw-alias-markdown-placeholder: #6b7a91;\n  --dsw-alias-markdown-tag: #4d8dff;\n  --dsw-alias-markdown-citation: #8b9bb4;\n  --dsw-alias-markdown-code-segment-selected: rgba(77, 141, 255, 0.18);\n  --dsw-alias-markdown-code-segment-unselected: transparent;\n\n  /* 滚动条 / 气泡 */\n  --dsw-alias-scrollbar-bg-l1: transparent;\n  --dsw-alias-scrollbar-bg-l2: transparent;\n  --dsw-alias-scrollbar-hover-l1: rgba(139, 155, 180, 0.35);\n  --dsw-alias-scrollbar-hover-l2: rgba(139, 155, 180, 0.45);\n  --dsw-alias-toast-bg: #1b2433;\n  --dsw-alias-tooltip-bg: #1b2433;\n\n  /* 字体：和平台一致（中文优先）*/\n  --dsw-font-family: -apple-system, BlinkMacSystemFont, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n  /* ── A 档：换“长相”（字号 / 形状 / 浮层 / 组件底色），2026-09-22 ── */\n  /* 字号整体上浮 1~2px、行高放松 —— 对零基础学生更友好（这是最直观的一档）*/\n  --dsw-font-xxxs-11: 12px/19px var(--dsw-font-family);\n  --dsw-font-xxs-12: 13px/21px var(--dsw-font-family);\n  --dsw-font-xs-13: 14px/22px var(--dsw-font-family);\n  --dsw-font-xs-strong-13: 600 14px/22px var(--dsw-font-family);\n  --dsw-font-sm-13: 14px/22px var(--dsw-font-family);\n  --dsw-font-s-14: 15px/24px var(--dsw-font-family);\n  --dsw-font-s-strong-14: 600 15px/24px var(--dsw-font-family);\n  --dsw-font-base-16: 17px/27px var(--dsw-font-family);\n  --dsw-font-base-strong-16: 600 17px/27px var(--dsw-font-family);\n  --dsw-font-m-18: 19px/30px var(--dsw-font-family);\n  --dsw-font-l-20: 22px/34px var(--dsw-font-family);\n  /* 复合 token 之外，字号子属性也一起改（有用到 font-size: var(…-font-size) 的地方）*/\n  --dsw-font-xxxs-11-font-size: 12px;\n  --dsw-font-xxxs-11-line-height: 19px;\n  --dsw-font-xxs-12-font-size: 13px;\n  --dsw-font-xxs-12-line-height: 21px;\n  --dsw-font-xs-13-font-size: 14px;\n  --dsw-font-xs-13-line-height: 22px;\n  --dsw-font-s-14-font-size: 15px;\n  --dsw-font-s-14-line-height: 24px;\n  --dsw-font-base-16-font-size: 17px;\n  --dsw-font-base-16-line-height: 27px;\n  --dsw-font-m-18-font-size: 19px;\n  --dsw-font-m-18-line-height: 30px;\n  --dsw-font-l-20-font-size: 22px;\n  --dsw-font-l-20-line-height: 34px;\n  /* 形状：去掉 dsh 默认的“超级椭圆”，改成标准圆角 —— 一眼就不像原版 */\n  --dsw-corner-shape: round;\n  /* 浮层：更柔更大的投影，做出“卡片”感（原来几乎是贴着边的细线）*/\n  --dsw-elevation-soft: 0 1px 2px rgba(0,0,0,.18), 0 6px 18px rgba(0,0,0,.22);\n  --dsw-elevation-panel: 0 0 0 .5px var(--dsw-elevation-stroke-color), 0 8px 28px rgba(0,0,0,.32);\n  --dsw-elevation-prominent: 0 0 0 .5px var(--dsw-elevation-stroke-color), 0 14px 44px rgba(0,0,0,.42);\n  /* 组件底色：侧栏 / 菜单 / 输入框跟平台面板对齐 */\n  --dsw-specific-sidebar-fill: #0f141d;\n  --dsw-specific-menu: #1b2433;\n  --dsw-specific-input-major: #0d1119;\n}";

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

export function apply(ctx) {
  ctx.logger?.info?.("platform-skin: loaded (AI 学习平台皮肤)");
  ctx.effect(() => ctx.webServer.tapIndex((html) => {
    if (html.includes("data-platform-skin")) return html;   // 幂等，避免重复注入
    if (!html.includes("</head>")) return html;
    return html.replace("</head>", STYLE_OPEN + CSS + "</style>" + SCRIPT + "</head>");
  }), "platform-skin: inject alias tokens");
}