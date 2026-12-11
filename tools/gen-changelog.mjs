#!/usr/bin/env node
/**
 * 生成「每一次改动」的完整记录 → web/changelog-log.json
 *
 * 为什么要有它：关于平台里那份**人话**版本记录（web/changelog.json）是我手写的，
 * 手写的东西一定会漏。这个脚本从 git 提交历史自动生成完整记录，**发版前自动跑**
 * （见 .runtime/preflight.sh 第 ⑩ 条），所以"每次更新的日志都放进去"不靠自觉。
 *
 * 用法：
 *   node tools/gen-changelog.mjs            # 生成 + 检查有没有漏记
 *   node tools/gen-changelog.mjs --check    # 只检查、不写文件（preflight 用这个也行）
 *
 * 退出码：0 = 正常；1 = 更新日志文件坏了（必须修）；3 = 有改动没写进人话日志（告警）
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const CURATED = path.join(ROOT, "web", "changelog.json");
const OUT = path.join(ROOT, "web", "changelog-log.json");
const CHECK_ONLY = process.argv.includes("--check");
const MAX = 400;                      // 最多记这么多条，页面不至于拖死

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

let commits = [];
try {
  // 用 \x1f（单元分隔符）当分隔，标题里的空格/符号都不会破坏解析
  const raw = git(["log", "--date=short", `--pretty=format:%h%x1f%ad%x1f%s`, `-n`, String(MAX)]);
  commits = raw.split("\n").filter(Boolean).map((line) => {
    const [sha, date, subject] = line.split("\x1f");
    return { sha, date, subject: (subject ?? "").replace(/[\w-]+\.888\.moe/gi, "（旧域名，已废弃）") };
  });
} catch (e) {
  console.log("读不到 git 历史（不在仓库里？）：" + String(e.message ?? e).slice(0, 120));
  process.exit(0);                    // 读不到就别挡发版
}

// ── 校验手写的那份 ──
let curated = null;
try {
  curated = JSON.parse(fs.readFileSync(CURATED, "utf8"));
} catch (e) {
  console.log("❌ web/changelog.json 读不了/不是合法 JSON：" + String(e.message ?? e).slice(0, 160));
  process.exit(1);
}
const entries = Array.isArray(curated?.entries) ? curated.entries : [];
if (!curated?.version || !entries.length) {
  console.log("❌ web/changelog.json 缺 version 或缺 entries（关于平台的版本与更新会空着）");
  process.exit(1);
}
const badEntry = entries.find((e) => !e?.version || !e?.date || !Array.isArray(e?.items) || !e.items.length);
if (badEntry) {
  console.log("❌ web/changelog.json 里有条目不完整（要 version/date/items）：" + JSON.stringify(badEntry).slice(0, 120));
  process.exit(1);
}

// ── 写完整记录 ──
if (!CHECK_ONLY) {
  fs.writeFileSync(OUT, JSON.stringify({
    generatedAt: new Date().toISOString(),
    total: commits.length,
    note: "由 tools/gen-changelog.mjs 从 git 提交历史自动生成，别手改；关于平台的「技术细节」里显示的就是它。",
    commits,
  }, null, 2) + "\n");
}

// ── 告警：最新的提交日期晚于最新的人话日志日期 → 有改动没写进去 ──
const newestEntry = entries.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
const newer = commits.filter((c) => c.date > String(newestEntry.date));
console.log(`更新日志：${entries.length} 条版本记录，最新 ${curated.version}（${newestEntry.date}）；完整提交 ${commits.length} 条`);
if (newer.length) {
  console.log(`⚠️ ${newestEntry.date} 之后还有 ${newer.length} 次改动没写进人话日志（关于平台里那份）：`);
  for (const c of newer.slice(0, 8)) console.log(`     ${c.date} ${c.sha} ${c.subject}`);
  if (newer.length > 8) console.log(`     …另有 ${newer.length - 8} 条`);
  console.log("     做法：把这次改了什么写进 web/changelog.json 的 entries 最前面（大白话，学生能看懂）");
  process.exit(3);
}
process.exit(0);
