// 把某个页面自己的 :root 调色板换成设计系统的 --pui-* token
// 用法: node .runtime/migrate-css.mjs web/index.html [--dry]
import fs from "node:fs";

const MAP = {
  "--bg": "--pui-bg",
  "--panel": "--pui-card", "--panel-2": "--pui-bg-raised", "--panel2": "--pui-bg-raised",
  "--card": "--pui-card", "--card2": "--pui-bg-raised",
  "--line": "--pui-line", "--line-2": "--pui-line-strong", "--line2": "--pui-line-strong",
  "--ink": "--pui-ink", "--ink-2": "--pui-ink-2", "--ink2": "--pui-ink-2",
  "--ink-3": "--pui-ink-3", "--ink3": "--pui-ink-3", "--dim": "--pui-ink-3",
  "--ink-4": "--pui-caption", "--ink4": "--pui-caption",
  "--accent": "--pui-accent", "--accent-2": "--pui-accent", "--accent2": "--pui-accent",
  "--accent-dim": "--pui-accent-dim", "--blue": "--pui-accent",
  "--ok": "--pui-ok", "--green": "--pui-ok",
  "--warn": "--pui-warn", "--amber": "--pui-warn",
  "--bad": "--pui-danger", "--red": "--pui-danger", "--purple": "--pui-purple",
};

const file = process.argv[2];
const dry = process.argv.includes("--dry");
if (!file) { console.error("用法: node .runtime/migrate-css.mjs web/xxx.html [--dry]"); process.exit(1); }

let src = fs.readFileSync(file, "utf8");
// 注意：判据要用 link 的完整写法，不能只搜 "theme.css" ——
// 我自己插的注释里就写了 /theme.css，结果把自己的守卫条件骗过去了（踩过一次）
const LINK_RE = /<link[^>]+href="\/theme\.css"/i;
if (LINK_RE.test(src)) { console.log("已经迁过了（页面里有 theme.css 的 link）: " + file); process.exit(0); }

const m = src.match(/:root\s*\{([\s\S]*?)\}/);
if (!m) { console.log("这个页面没有 :root 调色板，只补 link: " + file); }
const names = m ? [...m[1].matchAll(/(--[a-z0-9-]+)\s*:/g)].map((x) => x[1]) : [];
const missing = names.filter((n) => !MAP[n]);
if (missing.length) { console.error("有变量没映射，先补 MAP: " + missing.join(" ")); process.exit(1); }

// 1) 删掉 :root 块
if (m) src = src.replace(m[0], "  /* 颜色不再在本页定义：见设计系统（web/theme.css） */");

// 2) 长的名字先替换，避免 --ink 抢了 --ink-2
let hits = 0;
for (const old of Object.keys(MAP).sort((a, b) => b.length - a.length)) {
  const re = new RegExp("var\\(\\s*" + old + "\\b", "g");
  const n = (src.match(re) || []).length;
  if (n) { hits += n; src = src.replace(re, "var(" + MAP[old]); }
}

// 3) 补 link（放在 </head> 前）
if (!LINK_RE.test(src)) {
  src = src.replace(/<\/head>/i, '<link rel="stylesheet" href="/theme.css">\n</head>');
}
if (!LINK_RE.test(src)) { console.error("没插上 link，别写盘"); process.exit(1); }

console.log(file + "：删掉本地调色板 " + names.length + " 个变量，替换引用 " + hits + " 处，已加 /theme.css");
if (dry) { console.log("（--dry 不写盘）"); process.exit(0); }
fs.writeFileSync(file, src);
