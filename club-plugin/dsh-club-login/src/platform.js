/**
 * 平台登录：账号密码 → 设备 token。
 *
 * 和 club-plugin/login.mjs 是同一套流程，只是搬进了插件里：
 *   POST /api/login                  → 拿一次性的登录态（用完即弃）
 *   POST /api/mcp/device/code        → 要一个授权码
 *   POST /api/mcp/device/approve     → 用登录态确认（插件自己扮浏览器）
 *   POST /api/mcp/device/token       → 拿 mcp_…
 *
 * 为什么换设备 token 而不是 pk_ 钥匙：pk_ 一生成就轮换，会把同学自己机器上的
 * 钥匙踢下线。设备 token 每次独立、能单独撤销。
 */

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function post(url, body, cookie) {
  const headers = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body ?? {}) })
  const text = await r.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch {}
  const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : []
  return { ok: r.ok, status: r.status, body: parsed, cookies }
}

export async function loginToPlatform({ base, username, password, name }) {
  const root = String(base ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(root)) throw new Error('平台地址要写全，例如 https://你的域名')

  const lr = await post(root + '/api/login', { username, password })
  if (!lr.ok) throw new Error(lr.body?.error ?? ('登录失败（' + lr.status + '）'))
  const cookie = lr.cookies.map((c) => c.split(';')[0]).join('; ')
  if (cookie === '') throw new Error('登录成功但没拿到登录态，平台接口可能改过了')

  const dc = await post(root + '/api/mcp/device/code', { name: name || '社团电脑' })
  if (!dc.body?.device_code) throw new Error(dc.body?.error ?? '拿不到授权码')

  const ap = await post(root + '/api/mcp/device/approve', { user_code: dc.body.user_code, name: name || '社团电脑' }, cookie)
  if (!ap.ok) throw new Error(ap.body?.error ?? ('授权失败（' + ap.status + '）'))

  const tk = await post(root + '/api/mcp/device/token', { device_code: dc.body.device_code })
  if (!tk.body?.access_token) throw new Error(tk.body?.error ?? '拿不到设备 token')

  const scopes = String(tk.body.scope ?? '').split(/\s+/)
  if (!scopes.includes('model:chat')) {
    throw new Error('这把 token 没有模型权限（平台版本太旧？）；需要在 server/mcp-remote.mjs 的 SCOPES 里加 model:chat')
  }

  return { base: root, token: tk.body.access_token, user: tk.body.user ?? username, name: tk.body.name ?? name }
}

export async function logoutFromPlatform(session) {
  try {
    await fetch(session.base + '/api/mcp/device/revoke-self', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
      body: '{}',
    })
  } catch {}
}

export { json }
