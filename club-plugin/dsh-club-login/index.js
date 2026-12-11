/**
 * dsh-club-login —— 社团公用电脑的登录插件。
 *
 * 装上之后：用平台账号登录一次，dsh 里立刻多出「平台」这一组模型（不用重启），
 * 退出登录就把服务器上那把钥匙作废。
 *
 * 三个刻意的决定：
 *   1. **token 主要留在内存里。** 不写 settings.yaml；唯一落盘的是 qiao 的
 *      `~/.config/qiao/credentials.json`（让命令行也能直接用），**退出登录会删**，
 *      dsh 进程正常退出也会删。公用电脑上仍然是"用完即走"。
 *   2. **登录请求由宿主发，不由浏览器发。** 浏览器直接打平台接口会撞 CORS，
 *      而且密码不该经过页面。
 *   3. **登录页面是插件自己发的**（GET /club-login），界面挂进 dsh 的设置页
 *      （客户端那一半，见 client.js）—— 宿主这边只发接口和兜底页面。
 */
import { PlatformAdapter, ROUTE, MODELS } from './src/adapter.js'
import { loginToPlatform, logoutFromPlatform, json } from './src/platform.js'
import { renderPage } from './src/page.js'
import { mountMcpTools, callMcpTool } from './src/mcp.js'

export const name = 'club-login'

/** llm：注册模型通道；webServer：发登录页面和几个接口；tools：挂平台的 MCP 工具 */
export const inject = ['llm', 'webServer', 'tools']

export function apply(ctx, config) {
  // 插件**不许**把 dsh 弄挂：任何一步注册失败都只记一条日志就收手。
  //
  // 为什么这条这么硬（2026-10-30 实测）：入口 import/注册一旦抛错，dsh 会判定
  // 「web boot: 1 entry did not activate」= 启动失败，然后走 sanitizeProfile()——
  // 把**整份** cordis.patch.yml 改名移走、按"恢复用 bundles"重写。
  // 也就是说：插件的一个小错，代价是用户整个 profile 配置被换掉。
  try {
    applyInner(ctx, config)
  } catch (error) {
    try { ctx.logger?.error?.('[club-login] 加载失败（dsh 本身照常跑）：' + String(error?.message ?? error)) } catch {}
  }
}

function applyInner(ctx, config) {
  // 会话只在内存里。**故意不持久化**：落盘就等于在公用电脑上留了一把不会自己消失的钥匙。
  let session = null
  // 最后一次"真的在用"的时刻：只有调模型算（见 adapter 的 onUse）。
  // 为什么不算翻设置页：公用电脑的闲置是"没人用 AI"，不是"没人点界面"。
  let lastUse = Date.now()

  const defaultUrl = String(config?.url ?? '').replace(/\/+$/, '')
  const deviceName = String(config?.name ?? '社团电脑').slice(0, 40)
  const idleMinutes = Math.max(0, Number(config?.idleMinutes ?? 30) || 0)

  const adapter = new PlatformAdapter({
    session: () => session,
    onUse: () => { lastUse = Date.now() },
  })
  ctx.llm.registerAdapter([ROUTE], adapter)

  // 平台 MCP 工具：登录后挂上，退出登录就摘掉（摘干净，否则下一个同学的会话里
  // 还留着上一个人的工具和它背后的 token）。
  let mcp = null
  let mcpTools = []
  const dropMcp = () => {
    if (mcp === null) return
    try { mcp.dispose() } catch {}
    mcp = null
    mcpTools = []
  }
  const syncMcp = async () => {
    dropMcp()
    if (session === null) return 0
    try {
      mcp = await mountMcpTools(ctx, () => session)
      mcpTools = mcp.tools ?? []
      ctx.logger?.info?.('[club-login] 平台工具已挂上：' + mcp.count + ' 个')
      return mcp.count
    } catch (error) {
      // 挂不上不影响模型：少几个工具，也比整个登录失败强
      ctx.logger?.warn?.('[club-login] 平台工具没挂上（模型照样能用）：' + String(error?.message ?? error))
      return 0
    }
  }

  /** 退出：先让服务器作废，再把内存里的丢掉（顺序反了，本地没了但服务器上那把还活着）。 */
  const doLogout = async () => {
    const was = session
    session = null
    dropMcp()
    if (was) await clearQiaoCred(was.token)
    if (was) await logoutFromPlatform(was)
    return was !== null
  }

  /**
   * 登录时顺手把 qiao 也登了（写在 ~/.config/qiao/credentials.json，0600）。
   * 为什么要破一次"token 只在内存里"：同学装完插件还想用命令行建仓库/传作品，
   * 不该再让他去浏览器走一遍设备码。**退出登录会删这份文件**（只删插件自己写的）；
   * dsh 进程正常退出也会删（公用电脑不能把钥匙留给下一个人）。
   * 如果本机原来就有一份 qiao 登录（不是插件写的），保留它、不覆盖。
   */
  let qiaoFile = null
  let qiaoToken = null
  let exitHooked = false
  const qiaoCredFile = async () => {
    const os = await import('node:os')
    const path = await import('node:path')
    return path.join(os.homedir(), '.config', 'qiao', 'credentials.json')
  }
  const hookExit = async () => {
    if (exitHooked) return
    exitHooked = true
    try {
      const fs = await import('node:fs')
      process.on('exit', () => {
        try {
          if (!qiaoFile || !qiaoToken) return
          const old = JSON.parse(fs.readFileSync(qiaoFile, 'utf8'))
          if (old?.writtenBy === 'dsh-club-login' && old?.token === qiaoToken) fs.rmSync(qiaoFile, { force: true })
        } catch {}
      })
    } catch {}
  }
  const writeQiaoCred = async (s) => {
    try {
      const fs = await import('node:fs/promises')
      const path = await import('node:path')
      const file = await qiaoCredFile()
      let old = null
      try { old = JSON.parse(await fs.readFile(file, 'utf8')) } catch {}
      if (old?.token && old?.writtenBy !== 'dsh-club-login') {
        ctx.logger?.info?.('[club-login] 本机已有 qiao 登录，保留原来的（不覆盖）')
        return
      }
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await fs.writeFile(file, JSON.stringify({
        base: s.base, token: s.token, user: s.user, name: s.name, writtenBy: 'dsh-club-login',
      }, null, 2), { mode: 0o600 })
      try { await fs.chmod(file, 0o600) } catch {}
      qiaoFile = file
      qiaoToken = s.token
      await hookExit()
      ctx.logger?.info?.('[club-login] qiao 也登录好了：' + file)
    } catch (error) {
      ctx.logger?.warn?.('[club-login] 写 qiao 登录态失败（不影响插件）：' + String(error?.message ?? error))
    }
  }
  const clearQiaoCred = async (token) => {
    try {
      const fs = await import('node:fs/promises')
      const file = await qiaoCredFile()
      let old = null
      try { old = JSON.parse(await fs.readFile(file, 'utf8')) } catch { return }
      if (old?.writtenBy === 'dsh-club-login' && old?.token === token) await fs.rm(file, { force: true })
      qiaoFile = null
      qiaoToken = null
    } catch {}
  }

  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > 64 * 1024) { reject(new Error('请求体太大')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { resolve({}) }
    })
    req.on('error', reject)
  })

  const STATUS_PATH = '/club-login/api/status'
  const LOGIN_PATH = '/club-login/api/login'
  const LOGOUT_PATH = '/club-login/api/logout'
  const TOOLS_PATH = '/club-login/api/tools'
  const REMOUNT_PATH = '/club-login/api/remount'
  const PROBE_PATH = '/club-login/api/probe'
  const QUOTA_PATH = '/club-login/api/quota'

  const idleLeftSec = () => idleMinutes <= 0 ? null
    : Math.max(0, Math.round(idleMinutes * 60 - (Date.now() - lastUse) / 1000))

  // 模型清单以**平台当场返回的**为准（adapter 会去 /v1/models 拉，拉不到退 MODELS）——
  // 平台加/关一条通道，这里显示的下拉项跟着变，不用改插件。
  const modelNames = async () => {
    try {
      const list = await adapter.listModels(ROUTE)
      if (Array.isArray(list) && list.length > 0) return list.map((m) => m.name ?? m.id)
    } catch {}
    return MODELS.map((m) => m.name)
  }

  ctx.webServer.register({
    kind: 'exact',
    path: STATUS_PATH,
    handler: async (req, res) => {
      if (session === null) return json(res, 200, { loggedIn: false, defaultUrl, deviceName, idleMinutes })
      return json(res, 200, {
        loggedIn: true, user: session.user, name: session.name, base: session.base,
        models: await modelNames(), tools: mcp?.count ?? 0,
        defaultUrl, deviceName, idleMinutes, idleLeftSec: idleLeftSec(),
      })
    },
  })

  ctx.webServer.register({
    kind: 'exact',
    path: LOGIN_PATH,
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' })
      let body = {}
      try { body = await readBody(req) } catch { return json(res, 400, { error: '请求体不对' }) }
      const base = String(body.base || defaultUrl || '').trim()
      const username = String(body.username || '').trim()
      // 必须是 let：下面要把它清空。写成 const 再赋值会抛 TypeError，
      // 处理函数一抛错，dsh 的 webserver 就回 400 空响应，页面只能显示"连不上 dsh"。
      let password = String(body.password || '')
      if (base === '' || username === '' || password === '') return json(res, 400, { error: '地址、账号、密码都要填' })

      try {
        const name = String(body.name || deviceName).slice(0, 40)
        session = await loginToPlatform({ base, username, password, name })
        password = ''
        lastUse = Date.now()
        ctx.logger?.info?.('[club-login] 已登录：' + session.user)
        const tools = await syncMcp()
        await writeQiaoCred(session)
        return json(res, 200, { ok: true, user: session.user, name: session.name, tools })
      } catch (error) {
        password = ''
        return json(res, 401, { error: String(error?.message ?? error) })
      }
    },
  })

  ctx.webServer.register({
    kind: 'exact',
    path: LOGOUT_PATH,
    handler: async (req, res) => {
      await doLogout()
      return json(res, 200, { ok: true })
    },
  })

  // ── 工具清单 / 重新挂载 ────────────────────────────────────────────────
  // 为什么要单独一条：挂载失败（平台抖一下、token 刚撤）以前只能靠"重新登录"救，
  // 而重新登录意味着密码再输一遍。重挂只重拉工具清单，不动登录态。
  ctx.webServer.register({
    kind: 'exact',
    path: TOOLS_PATH,
    handler: (req, res) => {
      json(res, 200, {
        loggedIn: session !== null,
        mounted: mcp !== null,
        count: mcpTools.length,
        tools: mcpTools.map((t) => ({ name: t.name, description: t.description })),
      })
    },
  })

  ctx.webServer.register({
    kind: 'exact',
    path: REMOUNT_PATH,
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' })
      if (session === null) return json(res, 401, { error: '还没登录' })
      const count = await syncMcp()
      lastUse = Date.now()
      return json(res, 200, {
        ok: mcp !== null, count,
        tools: mcpTools.map((t) => ({ name: t.name, description: t.description })),
      })
    },
  })

  // ── 连接自检 ──────────────────────────────────────────────────────────
  // "登录成功但发消息没反应"有五个断点，让同学猜等于让他去找管理员。
  // 这里按链路顺序各探一次，每一项都带回原文，谁的问题一眼能看出来。
  ctx.webServer.register({
    kind: 'exact',
    path: PROBE_PATH,
    handler: async (req, res) => {
      const steps = []
      const timed = async (id, label, fn) => {
        const t0 = Date.now()
        try {
          const detail = await fn()
          steps.push({ id, label, ok: true, ms: Date.now() - t0, detail })
        } catch (error) {
          steps.push({ id, label, ok: false, ms: Date.now() - t0, detail: String(error?.message ?? error) })
        }
      }
      const base = session?.base || defaultUrl
      const timeout = (ms) => AbortSignal.timeout(ms)

      await timed('platform', '平台可达', async () => {
        if (base === '') throw new Error('没配平台地址')
        const r = await fetch(base + '/api/me', { signal: timeout(8000) })
        if (!r.ok) throw new Error('平台返回 ' + r.status)
        return base
      })

      await timed('token', '登录态有效', async () => {
        if (session === null) throw new Error('还没登录')
        const r = await fetch(session.base + '/v1/models', {
          headers: { authorization: 'Bearer ' + session.token },
          signal: timeout(8000),
        })
        if (r.status === 401) throw new Error('令牌被平台拒绝（可能已在别处撤销）')
        if (!r.ok) throw new Error('网关返回 ' + r.status)
        const j = await r.json().catch(() => ({}))
        const n = Array.isArray(j?.data) ? j.data.length : 0
        return '可列 ' + n + ' 个模型'
      })

      await timed('mcp', '平台工具可用', async () => {
        if (session === null) throw new Error('还没登录')
        if (mcp === null) throw new Error('工具没挂上（可以点「重新挂载」）')
        return mcp.count + ' 个工具'
      })

      await timed('adapter', '模型通道已注册', async () => {
        const list = await modelNames()
        return 'provider ' + ROUTE + ' · ' + list.length + ' 条'
      })

      // 不是故障，但每次都要说：HTTP 下密码是明文过公网
      const warn = base.startsWith('http://')
        ? '平台走的是 HTTP，登录密码是明文过公网'
        : ''
      return json(res, 200, { ok: steps.every((s) => s.ok), warn, steps })
    },
  })

  // ── 今日额度 ──────────────────────────────────────────────────────────
  // 数据来自平台 MCP 的 quota 工具（设备 token 现在只被网关接受，
  // /api/quota 只认浏览器 cookie —— 为了这一行数字在内存里留一张完整会话不划算）。
  ctx.webServer.register({
    kind: 'exact',
    path: QUOTA_PATH,
    handler: async (req, res) => {
      if (session === null) return json(res, 401, { available: false, reason: '还没登录' })
      try {
        const quota = await callMcpTool(session, 'quota', {})
        return json(res, 200, { available: true, quota })
      } catch (error) {
        // 平台还没上线这条工具时，页面上要能说清"为什么没有"，而不是空白
        return json(res, 200, { available: false, reason: String(error?.message ?? error) })
      }
    },
  })

  ctx.webServer.register({
    kind: 'prefix',
    path: '/club-login',
    handler: async (req, res) => {
      const url = new URL(req.url, 'http://x')
      // 插件里自带一份 qiao CLI（build.mjs 从 web/cli/qiao.mjs 复制到 dist/），装了插件就不用再单独下载
      if (url.pathname === '/club-login/qiao.mjs') {
        try {
          const { readFile } = await import('node:fs/promises')
          const buf = await readFile(new URL('./qiao.mjs', import.meta.url))
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'content-disposition': 'attachment; filename="qiao.mjs"',
            'cache-control': 'no-store',
          })
          res.end(buf)
        } catch {
          json(res, 404, { error: '这个版本没带 qiao.mjs，去平台的 /cli/qiao.mjs 下载' })
        }
        return
      }
      if (url.pathname !== '/club-login' && url.pathname !== '/club-login/') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('没有这个页面')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(renderPage({ defaultUrl }))
    },
  })

  // ── 闲置自动退出（公用电脑场景）────────────────────────────────────────
  // "上一个人忘了退"是这类电脑最现实的风险。判断依据是**最后一次调模型**的时间，
  // 所以有人在用不会被打断；没人用满 idleMinutes 就撤掉本地 token 并让服务器作废。
  if (idleMinutes > 0) {
    const timer = setInterval(() => {
      if (session === null) return
      if (idleLeftSec() > 0) return
      ctx.logger?.info?.(`[club-login] 闲置 ${idleMinutes} 分钟，自动退出`)
      void doLogout()
    }, 30_000)
    try { timer.unref?.() } catch {}
    try {
      ctx.effect?.(() => () => { try { clearInterval(timer) } catch {} })
    } catch {}
  }

  // 没登录时在启动日志里给一条可点的地址 —— 否则同学根本不知道去哪登录。
  try {
    const origin = ctx.webServer.getOrigin?.()
    if (origin) ctx.logger?.info?.('[club-login] 登录页面：' + origin + '/club-login')
  } catch {}
}
