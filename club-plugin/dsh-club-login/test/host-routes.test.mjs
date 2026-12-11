/**
 * 回归：宿主那几条接口（登录 / 状态 / 工具清单 / 重挂 / 自检 / 额度 / 闲置退出）。
 *
 * 为什么要有：这些路由只有真跑起来才知道 body 形状对不对，而宿主插件改了**必须重启 dsh**，
 * 靠"装上去看一眼"验一轮太慢、也太重。这里用假 ctx + 假 fetch 把整条链跑一遍。
 *
 * 跑：node test/host-routes.test.mjs
 */
import assert from 'node:assert/strict'
import { apply } from '../dist/index.js'

const BASE = 'https://platform.test'

// ── 假平台 ──
const MODELS = { data: [{ id: 'pool', name: '免费模式' }, { id: 'pool-paid', name: '稳定模式' }] }
const TOOL_LIST = [
  { name: 'quota', description: '看额度' },
  { name: 'workspace_list', description: '列工作区' },
]
const calls = []
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  calls.push((init.method || 'GET') + ' ' + u.replace(BASE, ''))
  if (u.endsWith('/api/login')) return text(JSON.stringify({ ok: true }), { 'set-cookie': ['sid=abc; Path=/'] })
  if (u.endsWith('/api/mcp/device/code')) return json({ device_code: 'dc', user_code: 'UC' })
  if (u.endsWith('/api/mcp/device/approve')) return json({ ok: true })
  if (u.endsWith('/api/mcp/device/token')) {
    return json({ access_token: 'mcp_live', scope: 'workspace:read model:chat', user: 'stu-42', name: '社团电脑' })
  }
  if (u.endsWith('/api/mcp/device/revoke-self')) return json({ ok: true })
  if (u.endsWith('/api/me')) return json({ user: null })
  if (u.endsWith('/v1/models')) return json(MODELS)
  if (u.endsWith('/mcp')) {
    const body = JSON.parse(init.body)
    if (body.method === 'initialize') return json({ jsonrpc: '2.0', id: body.id, result: { instructions: '平台说明' } })
    if (body.method === 'tools/list') return json({ jsonrpc: '2.0', id: body.id, result: { tools: TOOL_LIST } })
    if (body.method === 'tools/call') {
      if (body.params.name !== 'quota') throw new Error('意外的工具 ' + body.params.name)
      return json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({
        user: 'stu-42', tokensToday: 1200, capTokens: 10000000, leftTokens: 9998800,
        exhausted: false, hint: null, resetAt: '第二天早上 8 点额度自动恢复',
      }) }] } })
    }
  }
  throw new Error('未预期的请求 ' + u)
}
function json(value) {
  const body = JSON.stringify(value)
  return { ok: true, status: 200, async text() { return body }, async json() { return value },
    headers: { getSetCookie: () => [] }, body: null }
}
function text(body, headers = {}) {
  return { ok: true, status: 200, async text() { return body }, async json() { return JSON.parse(body) },
    headers: { getSetCookie: () => headers['set-cookie'] || [] }, body: null }
}

// ── 假 ctx ──
let idleTick = null
const realSetInterval = globalThis.setInterval
globalThis.setInterval = (fn) => { idleTick = fn; return { unref() {} } }
globalThis.clearInterval = () => {}

const routes = new Map()
let adapter = null
const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  llm: { registerAdapter(_list, a) { adapter = a } },
  tools: { register() { return () => {} } },
  get() { return null },
  effect(fn) { const d = fn(); return d },
  webServer: {
    register(route) { routes.set(route.path, route.handler); return () => {} },
    getOrigin() { return 'http://127.0.0.1:1234' },
  },
}
apply(ctx, { url: BASE, name: '社团2号机', idleMinutes: 0.005 })

const hit = async (path, { method = 'GET', body } = {}) => {
  const handler = routes.get(path)
  assert.ok(handler, '没有注册 ' + path)
  const req = { method, url: path, headers: {}, on(ev, cb) {
    if (ev === 'data') cb(Buffer.from(JSON.stringify(body ?? {})))
    if (ev === 'end') cb()
    return req
  } }
  let payload = ''
  const res = { writeHead() { return res }, end(chunk) { payload = String(chunk ?? '') }, setHeader() {} }
  await handler(req, res)
  return JSON.parse(payload)
}

// 1) 未登录
let s = await hit('/club-login/api/status')
assert.equal(s.loggedIn, false)
assert.equal(s.deviceName, '社团2号机')

// 2) 登录（密码不留在任何地方，这里只看结果）
let r = await hit('/club-login/api/login', { method: 'POST', body: { username: 'stu-42', password: 'pw' } })
assert.equal(r.ok, true)
assert.equal(r.tools, 2, '登录后应挂上 2 个工具')

// 3) 状态：模型清单来自平台、工具数、闲置倒计时都在
s = await hit('/club-login/api/status')
assert.equal(s.loggedIn, true)
assert.deepEqual(s.models, ['免费模式', '稳定模式'])
assert.equal(s.tools, 2)
assert.equal(typeof s.idleLeftSec, 'number')

// 4) 工具清单
const t = await hit('/club-login/api/tools')
assert.equal(t.count, 2)
assert.deepEqual(t.tools.map(x => x.name), ['quota', 'workspace_list'])

// 5) 自检：四项全绿，https 不该出现明文警告
const p = await hit('/club-login/api/probe')
assert.equal(p.ok, true)
assert.deepEqual(p.steps.map(x => x.id), ['platform', 'token', 'mcp', 'adapter'])
assert.equal(p.warn, '')

// 6) 额度（走 MCP 的 quota 工具）
const q = await hit('/club-login/api/quota')
assert.equal(q.available, true)
assert.equal(q.quota.leftTokens, 9998800)

// 7) 重新挂载
const re = await hit('/club-login/api/remount', { method: 'POST' })
assert.equal(re.count, 2)

// 8) 闲置自动退出：时间到就没了，且**通知了服务器**
await new Promise(r => setTimeout(r, 600))
assert.ok(idleTick, '没有装上闲置定时器')
await idleTick()
await new Promise(r => setTimeout(r, 20))
s = await hit('/club-login/api/status')
assert.equal(s.loggedIn, false, '闲置到点应自动退出')
assert.ok(calls.includes('POST /api/mcp/device/revoke-self'), '退出必须让服务器那把作废')

// 9) 退出后再自检：平台可达，但登录态/工具两项应当明确报错
const p2 = await hit('/club-login/api/probe')
assert.equal(p2.ok, false)
assert.deepEqual(p2.steps.filter(x => !x.ok).map(x => x.id), ['token', 'mcp'])

globalThis.setInterval = realSetInterval
console.log('host-routes: 全部通过')
