/**
 * 把 src/ 下的三个模块 + 宿主入口拼成**一个没有 import 的文件**。
 *
 * 为什么必须这么做（2026-10-30 实测）：
 *   用 file:// 指向多文件入口时，dsh 报
 *     "dsh-club-login: import failed (see console for the import error)"
 *   而同一个文件用 node 直接 import 是好的 —— 差别就在相对导入上。
 *   这个 App 里能正常工作的插件（platform-skin / platform-ui）都是**零 import 的单文件**。
 *   所以入口收成一个文件，不让加载器去解析任何相对路径。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8')

/** 去掉模块级的 export 关键字（导出对象都走同一个入口文件） */
function flatten(text) {
  return text
    .replace(/^export default /gm, '')
    .replace(/^export (const|let|var|class|function|async function) /gm, '$1 ')
    .replace(/^export \{[^}]*\}\s*$/gm, '')
    .trimEnd()
}

const parts = [
  '// ── 自动生成，别手改：改 src/ 或 index.js 后跑 node build.mjs ──',
  flatten(read('src/adapter.js')),
  '',
  flatten(read('src/platform.js')),
  '',
  flatten(read('src/page.js')),
  '',
  flatten(read('src/mcp.js')),
  '',
  // 入口的 export 必须留着（name / inject / apply）——只去掉 import 行
  read('index.js').replace(/^import .*$/gm, '').trimEnd(),
  '',
]

fs.mkdirSync(path.join(HERE, 'dist'), { recursive: true })
fs.writeFileSync(path.join(HERE, 'dist', 'index.js'), parts.join('\n'))
// CLI 跟着插件走：源文件只有 web/cli/qiao.mjs 一份，打包时复制到 dist/（插件页面 /club-login/qiao.mjs 直接发它）
fs.copyFileSync(path.join(HERE, '..', '..', 'web', 'cli', 'qiao.mjs'), path.join(HERE, 'dist', 'qiao.mjs'))
console.log('已生成 dist/index.js，' + parts.join('\n').split('\n').length + ' 行（并带上 dist/qiao.mjs）')
