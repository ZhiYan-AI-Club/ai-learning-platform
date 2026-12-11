/**
 * 「工具说明书」的取文逻辑（唯一一份）：从 web/docs.html 的 <section id="tool-ref"> 抽出纯文本。
 *
 * 为什么要有这个模块（2026-11-07 真事故）：
 *   platform-mcp 原来自己按 `../../web/docs.html` 读文件 —— 在**宿主机**上对，进了容器就错：
 *   容器只挂了 /opt/ai-platform/{packages,data}，`web/` 根本不存在（ENOENT）。
 *   于是 `platform://tools/manual` 和 `platform_manual` 这两个"读说明书"的入口在学生的
 *   工作台里一律失败 —— 而我自己在宿主机上起进程测是好的（这就是没进容器验的代价）。
 * 现在：**平台**读文件、通过 /api/tool-manual 发纯文本给 MCP；MCP 只在平台接口不可用时
 * 才退回读文件（本地开发、平台没起来时用）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 文档页在磁盘上的位置（宿主 / 平台服务进程里） */
export const DOCS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "docs.html");

/** 把 docs.html 里「工具参数」那一节转成纯文本（去标签、保留换行与缩进感） */
export function toolManualText(file = DOCS_FILE) {
  const html = fs.readFileSync(file, "utf8");
  const start = html.indexOf('<section id="tool-ref">');
  if (start < 0) throw new Error("平台文档里没有 #tool-ref 这一节");
  const end = html.indexOf("</section>", start);
  if (end < 0) throw new Error("#tool-ref 这一节没有闭合");
  return html.slice(start, end + "</section>".length)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
}
