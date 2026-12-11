#!/usr/bin/env node
/**
 * 生成 web/g/index.json —— 项目广场「大型项目」那一栏读的就是它。
 *
 * 为什么需要这一步（2026-11-29）：
 *   广场的一个作品是**快照**，单项目 ≤ 20MB、发布走 JSON 请求（nginx 上限 30m），
 *   几十上百 MB 的 3D / 引擎导出根本过不去（E栋·归途 151MB 就是卡在这）。
 *   所以这类作品不走快照：直接躺在 web/g/<slug>/，由 nginx 直出（location ^~ /g/）。
 *
 * 唯一的真相是**那个文件夹**（里面的 meta.json），index.json 只是给它做个目录，
 * 让广场页面不用猜有哪些作品。所以：**加一个大作品、改完 meta.json，都要重跑一次本脚本**。
 *   忘了跑 → 游戏照样能打开，只是广场那一栏看不到它（不会坏，只是不显示）。
 *
 * 用法：
 *   node tools/gen-large-index.mjs                # 扫仓库里的 web/g
 *   node tools/gen-large-index.mjs /opt/ai-platform/web/g
 *
 * meta.json 的字段（都能不写，但 title 建议写）：
 *   { "title": "E栋 · 归途", "desc": "一句话说明", "cover": "cover.jpg",
 *     "entry": "run.html", "tags": ["3D","剧情"], "url": "https://…（可选，挂站外地址）" }
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = process.argv[2] || path.join(HERE, "..", "web", "g");
const G = path.resolve(root);

if (!fs.existsSync(G)) {
  console.error("⛔ 找不到目录：" + G);
  console.error("   大型作品要放在 web/g/<slug>/ 里；这个环境没有就是还没有大型作品。");
  process.exit(1);
}

const MAX_TITLE = 40, MAX_DESC = 90;
const clamp = (s, n) => String(s ?? "").trim().slice(0, n);

/** 体积按**文件实际字节**累加（和广场快照那个"按字符数"的口径不同，这里是真磁盘占用） */
function measure(dir) {
  let bytes = 0, files = 0;
  (function walk(d, depth) {
    if (depth > 3) return;
    let names = [];
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) {
      const full = path.join(d, n);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) walk(full, depth + 1);
      else { bytes += st.size; files += 1; }
    }
  })(dir, 0);
  return { bytes, files };
}

const missing = [];
const projects = [];
for (const name of fs.readdirSync(G).sort()) {
  if (name.startsWith(".")) continue;
  const dir = path.join(G, name);
  let st; try { st = fs.statSync(dir); } catch { continue; }
  if (!st.isDirectory()) continue;
  const metaFile = path.join(dir, "meta.json");
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); }
  catch { missing.push(name); continue; }          // 没有 meta.json = 还不打算上广场（或忘了写）
  const { bytes, files } = measure(dir);
  const entry = String(meta.entry || "run.html");
  projects.push({
    slug: name,
    title: clamp(meta.title, MAX_TITLE) || name,
    desc: clamp(meta.desc, MAX_DESC),
    cover: meta.cover ? "/g/" + name + "/" + String(meta.cover).replace(/^\/+/, "") : "",
    // url 给了就用它（作品放在别的机器上也挂得上）；否则指向自己的入口文件
    url: meta.url ? String(meta.url) : "/g/" + name + "/" + entry,
    tags: Array.isArray(meta.tags) ? meta.tags.slice(0, 4).map((t) => clamp(t, 12)).filter(Boolean) : [],
    owner: clamp(meta.owner, 40),
    bytes, files,
    at: fs.statSync(metaFile).mtimeMs,
  });
}
projects.sort((a, b) => b.at - a.at);          // 新加的排前面

const out = path.join(G, "index.json");
const payload = { generatedAt: Date.now(), projects };
fs.writeFileSync(out, JSON.stringify(payload, null, 2) + "\n");

const mb = (b) => (b / 1024 / 1024).toFixed(1) + "MB";
console.log("写入 " + out);
for (const p of projects) console.log("  · " + p.slug.padEnd(16) + p.title + "　" + mb(p.bytes) + " · " + p.files + " 个文件");
if (missing.length) {
  console.log("\n⚠️ 这些文件夹没有 meta.json，**不会**出现在广场上（要上就补一个）：");
  for (const m of missing) console.log("  · " + m);
}
