/**
 * 回归：设置页能渲染、能登录、能退出、失败有提示，四块（状态/额度/工具/自检）都有内容。
 *
 * 为什么要有这条：`settings.section` 注册成功只说明插槽收了这一项，
 * 组件本身炸没炸（React 版本差异、hook 顺序、fetch 形状）跑到设置页才看得见。
 * 这里用最小 React 桩把 client.js 里的组件真跑一遍，不依赖浏览器。
 *
 * 跑：node test/settings-page.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const CODE = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')

// ── 最小 React 桩：useState / useCallback / useEffect（按 deps 只跑一次）──
let states = []
let hook = 0
const depsByHook = new Map()
const cleanups = []
function useEffectWithDeps(fn, deps) {
  const index = hook++
  const prev = depsByHook.get(index)
  if (prev && deps && deps.every((d, i) => prev[i] === d)) return
  depsByHook.set(index, deps)
  const cleanup = fn()
  if (typeof cleanup === 'function') cleanups.push(cleanup)
}
const refs = []
const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState(init) {
    const i = hook++
    if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
    return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
  },
  useCallback(fn) { hook++; return fn },
  useRef(value) { const i = hook++; if (!(i in refs)) refs[i] = { current: value }; return refs[i] },
  useEffect(fn, deps) { useEffectWithDeps(fn, deps) },
}

// ── 假后端：形状照宿主那一半 ──
let loggedIn = false
let loginShouldFail = false
let quotaMissing = false
globalThis.fetch = async (path, init = {}) => {
  const reply = (body, ok = true, status = 200) => ({ ok, status, json: async () => body })
  if (path === '/club-login/api/status') {
    return reply(loggedIn
      ? { loggedIn: true, user: 'stu-42', name: '社团电脑', base: 'http://43.128.43.12.sslip.io',
          defaultUrl: 'http://43.128.43.12.sslip.io', models: ['免费模式', '稳定模式'], tools: 2,
          idleMinutes: 30, idleLeftSec: 1700 }
      : { loggedIn: false, defaultUrl: 'http://43.128.43.12.sslip.io', deviceName: '社团电脑', idleMinutes: 30 })
  }
  if (path === '/club-login/api/login') {
    const body = JSON.parse(init.body)
    if (!body.username || !body.password) return reply({ error: '缺字段' }, false, 400)
    if (loginShouldFail) return reply({ error: '账号或密码不对' }, false, 401)
    loggedIn = true
    return reply({ ok: true, user: 'stu-42', name: '社团电脑', tools: 2 })
  }
  if (path === '/club-login/api/logout') { loggedIn = false; return reply({ ok: true }) }
  if (path === '/club-login/api/tools') {
    return reply({ loggedIn, mounted: true, count: 2, tools: [
      { name: 'quota', description: '看额度' },
      { name: 'workspace_list', description: '列出平台工作区里的文件和文件夹' },
    ] })
  }
  if (path === '/club-login/api/quota') {
    if (quotaMissing) return reply({ available: false, reason: '没有这个工具：quota' })
    return reply({ available: true, quota: {
      user: 'stu-42', tokensToday: 1200, capTokens: 10000000, leftTokens: 9998800,
      exhausted: false, hint: null, resetAt: '第二天早上 8 点额度自动恢复', quotaNote: '额度算在你自己的账号上',
    } })
  }
  if (path === '/club-login/api/probe') {
    return reply({ ok: true, warn: '平台走的是 HTTP，登录密码是明文过公网', steps: [
      { id: 'platform', label: '平台可达', ok: true, ms: 12, detail: 'http://43.128.43.12.sslip.io' },
      { id: 'token', label: '登录态有效', ok: true, ms: 40, detail: '可列 2 个模型' },
      { id: 'mcp', label: '平台工具可用', ok: true, ms: 31, detail: '2 个工具' },
      { id: 'adapter', label: '模型通道已注册', ok: true, ms: 0, detail: 'provider platform · 2 条' },
    ] })
  }
  if (path === '/club-login/api/remount') return reply({ ok: true, count: 2, tools: [{ name: 'quota', description: '看额度' }] })
  throw new Error('意外的请求 ' + path)
}

const fakeWindow = { addEventListener() {}, removeEventListener() {} }
const fakeDocument = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
let mod
fakeWindow.__ModuleLoader__ = { load: ({ factory }) => { mod = factory(() => React) } }
new Function('window', 'navigator', 'document', 'fetch', CODE)(
  fakeWindow, { language: 'zh-CN' }, fakeDocument, globalThis.fetch)

// ── 跑 apply()，收集注册 ──
const registered = []
mod.apply({
  effect(fn) { fn() },
  slots: { inject: (name, fn) => fn(), register: (options, component) => { registered.push({ options, component }) } },
})
const section = registered.find(r => r.options.name === 'settings.section')
const icon = registered.find(r => r.options.name === 'settings.section.icon')
assert.ok(section, '没有注册 settings.section')
assert.equal(section.options.id, 'club-login')
assert.equal(section.options.label(), '平台账号')
assert.ok(icon && icon.options.id === 'club-login', '图标 id 必须与 section 相同')
assert.ok(!registered.some(r => r.options.name === 'conversation.input.dock'), 'dock 卡片应已撤掉')

const Page = section.component
const render = () => { hook = 0; return Page({ close() {} }) }
const text = tree => !tree ? '' : typeof tree === 'string' || typeof tree === 'number' ? String(tree)
  : Array.isArray(tree) ? tree.map(text).join('')
  : (tree.children || []).map(text).join('')
const find = (tree, pred, out = []) => {
  if (!tree || typeof tree !== 'object') return out
  if (Array.isArray(tree)) { tree.forEach(t => find(t, pred, out)); return out }
  if (pred(tree)) out.push(tree)
  ;(tree.children || []).forEach(t => find(t, pred, out))
  return out
}
const btn = (tree, label) => find(tree, n => n.type === 'button' && text(n) === label)[0]
const flush = () => new Promise(r => setTimeout(r, 0))

// 1) 首次渲染是 loading
assert.match(text(render()), /正在读取登录状态/)

// 2) 未登录：三个输入框（账号/密码/设备名），配了地址就不许再露地址输入框
await flush()
let tree = render()
assert.match(text(tree), /平台账号/)
assert.equal(find(tree, n => n.type === 'input').length, 3, '应只有账号/密码/设备名三个输入框')
assert.match(text(tree), /43\.128\.43\.12\.sslip\.io/)
assert.match(text(tree), /设备名/)

// 3) 登录 → 四块都在
find(tree, n => n.type === 'input')[0].props.onChange({ target: { value: 'stu-42' } })
tree = render()
find(tree, n => n.type === 'input')[1].props.onChange({ target: { value: 'hunter2' } })
tree = render()
btn(tree, '登录').props.onClick()
await flush(); await flush(); await flush()
tree = render()
let t = text(tree)
assert.match(t, /已登录 stu-42/)
assert.match(t, /社团电脑/)
assert.match(t, /今日额度/)
assert.match(t, /999\.9 万 token/, '额度数字没渲染出来')
assert.match(t, /平台工具/)
assert.match(t, /workspace_list/)
assert.match(t, /连接自检/)
assert.match(t, /闲置/)

// 4) 检查连接 → 四项结果 + HTTP 警告
btn(tree, '检查连接').props.onClick()
await flush(); await flush()
tree = render()
t = text(tree)
assert.match(t, /平台可达/)
assert.match(t, /登录态有效/)
assert.match(t, /模型通道已注册/)
assert.match(t, /明文过公网/)

// 5) 重新挂载 → 有反馈
btn(tree, '重新挂载').props.onClick()
await flush(); await flush()
assert.match(text(render()), /重新挂载完成/)

// 6) 退出 → 回到表单
btn(tree, '退出登录').props.onClick()
await flush(); await flush()
tree = render()
assert.doesNotMatch(text(tree), /已登录/)

// 7) 登录失败 → 提示必须可见（否则按钮像没反应）
loginShouldFail = true
find(tree, n => n.type === 'input')[0].props.onChange({ target: { value: 'stu-42' } })
tree = render()
find(tree, n => n.type === 'input')[1].props.onChange({ target: { value: 'bad' } })
tree = render()
btn(tree, '登录').props.onClick()
await flush(); await flush()
assert.match(text(render()), /账号或密码不对/)

// 8) 平台还没有 quota 工具时，页面要说清原因而不是空白
loginShouldFail = false
quotaMissing = true
find(render(), n => n.type === 'input')[0].props.onChange({ target: { value: 'stu-42' } })
tree = render()
find(tree, n => n.type === 'input')[1].props.onChange({ target: { value: 'ok' } })
tree = render()
btn(tree, '登录').props.onClick()
await flush(); await flush(); await flush()
assert.match(text(render()), /还读不到：没有这个工具：quota/)

// 9) 图标是 svg，size 跟随 shell
const svg = icon.component({ size: 20, active: true })
assert.equal(svg.type, 'svg')
assert.equal(svg.props.width, 20)

cleanups.forEach(fn => { try { fn() } catch {} })
console.log('settings-page: 全部通过')
