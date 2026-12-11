#!/usr/bin/env node
/**
 * 社团公用电脑 · 登录一次，模型和工具都能用。
 *
 * 它做的事：拿平台账号密码换一把「设备 token」，再把这份 token 写进一个**一次性的**
 * DSH 配置目录。同学不碰任何配置文件。
 *
 * 三条设计口径（都是被前面对话逼出来的，改之前先读）：
 *   1. 密码只出现在一次请求里 —— 发完就丢，不落盘、不进日志、不进 argv（ps 看得见）。
 *   2. 换的是**设备 token**，不是 pk_ 钥匙。pk_ 一生成就轮换，会把同学自己机器上的钥匙踢下线。
 *   3. 配置写在临时目录里，退出时删掉目录 + 让服务器把那把 token 作废。
 *      只删本地文件不算销毁 —— 盘上删掉的东西能恢复，服务器那边作废才算数。
 *
 * 用法：
 *   node login.mjs --url https://平台域名
 *   DSH_HOME=<它打印的目录> dsh --patch <目录>/club.patch.yml
 *   node login.mjs --logout --dir <那个目录>
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import readline from 'node:readline'

const TOKEN_ENV = 'CLUB_PLATFORM_KEY'
const MODEL_ROUTE = 'platform'
const CONTEXT_WINDOW = 300000

function die(msg) { console.error('❌ ' + msg); process.exit(1) }

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=')
      out[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true)
    } else out._.push(a)
  }
  return out
}

// 非交互（管道）时把 stdin 一次读完再按行分 —— 每问一次新建一个 readline 会把
// 后面的行连同缓冲区一起丢掉（实测：第一次问完就卡在第二次）。
let pipedLines = null
function readPiped() {
  if (!pipedLines) {
    pipedLines = new Promise((resolve) => {
      let s = ''
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', (c) => { s += c })
      process.stdin.on('end', () => resolve(s.split(/\r?\n/)))
    })
  }
  return pipedLines
}

/** 读一行。hidden 时打星号 —— 密码不该出现在屏幕上，公用电脑上尤其。 */
async function ask(question, { hidden = false } = {}) {
  const stdin = process.stdin, stdout = process.stdout
  if (!stdin.isTTY) { const lines = await readPiped(); return lines.shift() ?? '' }
  return new Promise((resolve) => {
    stdout.write(question)
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8')
    let buf = ''
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData)
        stdout.write('\n'); resolve(buf)
      } else if (ch === '\u0003') {
        stdout.write('\n'); process.exit(130)
      } else if (ch === '\u007f' || ch === '\b') {
        if (buf) { buf = buf.slice(0, -1); stdout.write('\b \b') }
      } else {
        buf += ch
        stdout.write(hidden ? '*' : ch)
      }
    }
    stdin.on('data', onData)
  })
}

async function call(base, p, { method = 'POST', body, cookie, bearer } = {}) {
  const headers = {}
  if (body) headers['content-type'] = 'application/json'
  if (cookie) headers.cookie = cookie
  if (bearer) headers.authorization = 'Bearer ' + bearer
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let j = null
  try { j = JSON.parse(text) } catch {}
  const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : []
  return { r, j, setCookie }
}

async function login(args) {
  const base = String(args.url || process.env.PLATFORM_URL || '').replace(/\/+$/, '')
  if (!base) die('要给平台地址：--url https://平时打开平台的那个地址')

  const dir = String(args.dir || path.join(os.tmpdir(), 'club-dsh-' + crypto.randomBytes(4).toString('hex')))
  const name = String(args.name || os.hostname() || '社团电脑').slice(0, 40)

  console.log('\n登录平台（' + base + '）')
  const username = (await ask('账号 : ')).trim()
  let password = await ask('密码 : ', { hidden: true })
  if (!username || !password) die('账号和密码都要填')

  // ── 1. 用密码换一次登录态。这是唯一一次接触明文密码 ──
  const lr = await call(base, '/api/login', { body: { username, password } })
  password = ''                     // 立刻丢掉引用（JS 清不掉内存，只能做到"不再持有"）
  if (!lr.r.ok) die(lr.j?.error || ('登录失败 ' + lr.r.status))
  const cookie = lr.setCookie.map((c) => c.split(';')[0]).join('; ')
  if (!cookie) die('登录成功但没拿到登录态，平台那边可能改过接口')

  // ── 2. 换设备 token：要码 → 用登录态确认 → 取 token ──
  const dc = await call(base, '/api/mcp/device/code', { body: { name } })
  if (!dc.j?.device_code) die(dc.j?.error || '拿不到授权代码')

  const ap = await call(base, '/api/mcp/device/approve', { body: { user_code: dc.j.user_code, name }, cookie })
  if (!ap.r.ok) die(ap.j?.error || ('授权失败 ' + ap.r.status))

  const tk = await call(base, '/api/mcp/device/token', { body: { device_code: dc.j.device_code } })
  if (!tk.j?.access_token) die(tk.j?.error || '拿不到设备 token')

  const token = tk.j.access_token
  const scopes = String(tk.j.scope || '').split(/\s+/)
  if (!scopes.includes('model:chat')) {
    die('这把 token 没有模型权限（平台版本太旧？scopes=' + scopes.join(',') + '）')
  }

  writeProfile(dir, { base, token, username: tk.j.user || username, name: tk.j.name || name, tokenId: tk.j.token_id })
  report(dir, { user: tk.j.user || username, name: tk.j.name || name })
}

function writeProfile(dir, { base, token, username, name, tokenId }) {
  fs.mkdirSync(dir, { recursive: true })
  const settings = [
    'llm-pi-ai:',
    '  providers:',
    '    ' + MODEL_ROUTE + ':',
    '      apiKeyEnv: ' + TOKEN_ENV,
    '      displayName: "平台"',
    '      api: openai-completions',
    '      baseURL: ' + base + '/v1',
    '      models:',
    '        - id: pool',
    '          name: "免费模式（只用免费通道 · 不会用付费模型）"',
    '          reasoningEfforts: false',
    '          contextWindow: ' + CONTEXT_WINDOW,
    '          maxTokens: 384000',
    '          input: [text, image]',
    '        - id: pool-paid',
    '          name: "稳定模式（DeepSeek V4.1 · 每天有额度）"',
    '          reasoningEfforts: false',
    '          contextWindow: ' + CONTEXT_WINDOW,
    '          maxTokens: 384000',
    '          input: [text, image]',
    'agent-default-model:',
    '  provider: ' + MODEL_ROUTE,
    '  model: pool',
    'ui-theme:',
    '  preference: dark',
    '  fontSize: 15',
    'locale:',
    '  preference: zh',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'settings.yaml'), settings)

  fs.writeFileSync(
    path.join(dir, '.credentials.yaml'),
    'version: 1\nrefs:\n  ' + TOKEN_ENV + ': ' + token + '\n',
    { mode: 0o600 },
  )

  const patch = [
    '- insert:',
    '    - id: mcp-platform-remote',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: platform',
    '        transport: streamable-http',
    '        url: ' + base + '/mcp',
    '        headers:',
    "          Authorization: 'Bearer " + token + "'",
    '',
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'club.patch.yml'), patch, { mode: 0o600 })

  fs.writeFileSync(
    path.join(dir, 'club.json'),
    JSON.stringify({ base, token, tokenId, username, name, at: Date.now() }, null, 2),
    { mode: 0o600 },
  )
}

function report(dir, { user, name }) {
  console.log('\n✅ 已登录：' + user + '（这台电脑叫「' + name + '」）')
  console.log('\n启动：')
  console.log('  DSH_HOME=' + dir + ' dsh --patch ' + path.join(dir, 'club.patch.yml'))
  console.log('\n用完退出登录：')
  console.log('  node ' + path.basename(process.argv[1]) + ' --logout --dir ' + dir)
  console.log('\n⚠️ 这个目录里有你这把钥匙。别拷走、别留下 —— 退出登录会连同服务器的授权一起作废。\n')
}

async function logout(args) {
  if (!args.dir) die('要给配置目录：--logout --dir <登录时打印的那个目录>')
  const dir = path.resolve(String(args.dir))
  let meta = null
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'club.json'), 'utf8')) } catch {}
  if (!meta?.token) die('这个目录里没有登录记录（' + dir + '）')

  // 先让服务器作废，再删本地 —— 顺序反过来的话，文件没了但那把钥匙在服务器上还活着。
  let ok = false
  try {
    const r = await fetch(meta.base + '/api/mcp/device/revoke-self', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + meta.token, 'content-type': 'application/json' },
      body: '{}',
    })
    ok = r.ok
  } catch {}

  console.log(ok ? '✅ 服务器已作废这把钥匙' : '⚠️ 服务器没确认作废（可能已失效，或断网）—— 本地照样删')
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('✅ 本地配置目录已删除：' + dir)
}

const args = parseArgs(process.argv.slice(2))
if (args.logout) await logout(args)
else await login(args)
