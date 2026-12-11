/**
 * 平台 MCP 桥：把平台 /mcp 上的工具接成 dsh 的工具。
 *
 * 为什么不直接用官方 `@deepseek-ai/dsh-mcp-client`（2026-10-31 调研结论）：
 *   官方那套是「一个 MCP server = 一个 cordis 插件实例」，配置和 Authorization
 *   **都是静态的**，写进 cordis.patch.yml 就等于把 token 落盘 —— 和公用电脑
 *   "用完即走"直接冲突。它支持运行时 `ctx.plugin()`，但要从 asar 里按包名
 *   import，profile 插件能不能解析到**没实测**；一旦解析失败，整个插件起不来。
 *   平台的 MCP 只是 POST + JSON 两下，自己发就够了。
 *
 * 命名照官方约定：`mcp__<server>__<tool>`，server 固定叫 platform。
 */

const SERVER = 'platform'
let seq = 0

/** 一次 JSON-RPC 调用。平台是 POST-only、回普通 JSON（不是 SSE），读一次就完。 */
async function rpc(session, method, params) {
  const res = await fetch(session.base + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: 'Bearer ' + session.token,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error('平台 MCP 返回 ' + res.status + '：' + t.slice(0, 200))
  }
  const msg = await res.json()
  if (msg.error) throw new Error(String(msg.error.message ?? 'MCP 调用失败'))
  return msg.result
}

/** 拿工具清单，顺带把服务器自己的使用说明（initialize.instructions）带回来。 */
export async function listMcpTools(session) {
  const init = await rpc(session, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'dsh-club-login', version: '1.0.0' },
  })
  const out = await rpc(session, 'tools/list', {})
  return {
    tools: Array.isArray(out?.tools) ? out.tools : [],
    instructions: typeof init?.instructions === 'string' ? init.instructions : '',
  }
}

const mcpTextOf = (content) => (Array.isArray(content) ? content : [])
  .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
  .map((c) => c.text)
  .join('\n')

/**
 * 直接调一个平台工具，把文本结果按 JSON 解出来（解不开就原样回文本）。
 * 设置页用这条读 quota —— 不走模型那条路，但用的是同一把 token、同一个 /mcp。
 */
export async function callMcpTool(session, name, args = {}) {
  const out = await rpc(session, 'tools/call', { name, arguments: args })
  const text = mcpTextOf(out?.content)
  if (out?.isError === true) throw new Error(text || '平台工具执行失败')
  try { return JSON.parse(text) } catch { return { text } }
}

/**
 * 平台工具 → ctx.tools.register() 认的定义。
 * 形状照 `dsh-mcp-client` 抄（它也是直接 register，不走 defineTool）：
 * name / description / parameters(JSON Schema) / output / execute。
 *
 * `bound` 是**挂载那一刻**的登录态。为什么不在每次执行时现取当前 session：
 * 公用电脑上 A 同学的工具挂在那儿，B 同学登录后 session 就变成 B 了 ——
 * 现取等于让 A 正在跑的会话悄悄用 B 的额度。所以要认「挂的时候是谁」。
 */
export function toToolDefinition(tool, bound) {
  const publicName = 'mcp__' + SERVER + '__' + String(tool.name).replace(/[^A-Za-z0-9_-]/g, '_')
  const rawName = tool.name
  return {
    name: publicName,
    description: String(tool.description ?? ''),
    parameters: tool.inputSchema && typeof tool.inputSchema === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} },
    output: {
      schema: { type: 'object', properties: { content: { type: 'array', items: {} } }, required: ['content'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: mcpTextOf(value?.content) }],
    },
    async execute(args) {
      const session = bound.sessionOf()
      if (session === null) throw new Error('还没登录平台。先在登录卡片（或 /club-login）登录一次。')
      if (session.token !== bound.token) {
        throw new Error('这台电脑上已经换人登录了，这个工具属于上一位同学 —— 请把这个请求重新发一次。')
      }
      const out = await rpc(session, 'tools/call', {
        name: rawName,
        arguments: args && typeof args === 'object' ? args : {},
      })
      if (out?.isError === true) throw new Error(mcpTextOf(out.content) || '平台工具执行失败')
      return { content: Array.isArray(out?.content) ? out.content : [] }
    },
  }
}

/**
 * 挂上平台工具，返回 { count, dispose }。每次登录调一次，旧的先 dispose。
 *
 * 失败不抛给调用方要处理：挂不上只是少几个工具，模型照样能用。
 */
export async function mountMcpTools(ctx, sessionOf) {
  const session = sessionOf()
  const { tools, instructions } = await listMcpTools(session)
  const bound = { sessionOf, token: session.token }

  const disposers = []
  for (const t of tools) {
    try {
      disposers.push(ctx.tools.register(toToolDefinition(t, bound)))
    } catch (error) {
      ctx.logger?.error?.('[club-login] 工具 ' + t.name + ' 挂不上：' + String(error?.message ?? error))
    }
  }

  // 服务器的使用说明要进系统提示，否则"下载大文件用 workspace_download 拿链接再 curl"
  // 这条只有工具描述里那句，模型很容易漏。
  if (instructions !== '') {
    try {
      const sp = ctx.get('systemPrompt')
      if (sp && typeof sp.section === 'function') {
        let order = 500
        try { order = sp.getSectionOrder('TOOL_MCP') ?? 500 } catch {}
        disposers.push(sp.section({ name: 'mcp:platform', order, text: instructions }))
      }
    } catch (error) {
      ctx.logger?.warn?.('[club-login] 平台工具说明没进系统提示：' + String(error?.message ?? error))
    }
  }

  return {
    count: tools.length,
    // 设置页要列"连上了什么"。名字保持平台原名（不带 mcp__platform__ 前缀），
    // 页面上只是给人看的，不参与模型那边的分派。
    tools: tools.map((t) => ({ name: String(t.name ?? ''), description: String(t.description ?? '') })),
    dispose: () => { for (const d of disposers) { try { d?.() } catch {} } },
  }
}
