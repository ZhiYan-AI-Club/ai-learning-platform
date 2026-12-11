/**
 * 把 club-plugin/dsh-club-login 打成可直接分发的 zip。
 *
 * 为什么要打：同学不该拿到一个需要 build 的源码目录。zip 里就是装好的那种包
 * （dist/index.js 已生成、cordis.patch.yml 指向单文件入口）。
 *
 * 用法：node tools/pack-club-plugin.mjs
 * 产物：web/downloads/dsh-club-login-<version>.zip（nginx 直出，直接给人下载）
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'club-plugin', 'dsh-club-login')
const OUT_DIR = path.join(ROOT, 'web', 'downloads')

// 文件名必须纯 ASCII：macOS 的 zip 不写 UTF-8 标志位，中文名在 Windows 上会变乱码。
const version = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version
const out = path.join(OUT_DIR, `dsh-club-login-${version}.zip`)

execFileSync('node', [path.join(SRC, 'build.mjs')], { stdio: 'inherit' })
fs.mkdirSync(OUT_DIR, { recursive: true })
fs.rmSync(out, { force: true })
execFileSync('zip', ['-rX', out, 'dsh-club-login', '-x', '*.DS_Store', '-x', 'dsh-club-login/test/*'], {
  cwd: path.join(ROOT, 'club-plugin'),
  stdio: 'inherit',
})

const buf = fs.readFileSync(out)
console.log(`${path.relative(ROOT, out)}  ${(buf.length / 1024).toFixed(1)} KB`)
console.log(`sha256 ${createHash('sha256').update(buf).digest('hex')}`)
