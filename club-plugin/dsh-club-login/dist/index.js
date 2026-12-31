// ── 自动生成，别手改：改 src/ 或 index.js 后跑 node build.mjs ──
/**
 * 平台模型通道：把 dsh 的请求转成 OpenAI 格式，打到平台网关。
 *
 * 只做一件事——转发。不做多通道、不做降级、不做重试（那是网关那边的事），
 * 因为平台网关本身已经是「免费优先 → 付费兜底」的池子，我们再包一层只会把
 * 失败原因藏起来。
 *
 * 分片词汇照抄 dsh 的约定（见 @deepseek-ai/dsh-llm 的说明）：
 *   block-start / text-delta / reasoning-delta / tool-call-delta / block-end / usage / finish
 * 每个流必须以一个 finish 收尾，否则宿主那边会一直等。
 *
 * ⚠️ 这个文件没有在真机上跑过 —— 分片形状是从宿主文档和参考实现读出来的，
 *    第一次装起来必须真发一句话 + 让它调一个工具，两样都过了才算数。
 */

const ROUTE = 'platform'

/**
 * 模型清单**不预设**：登录后以平台当场返回的为准（2026-11-01 他要求
 * 「抓当前账号在平台有哪些可用模型，而不是提前预设」）。
 *
 * 数据源是 GET /v1/models（服务端按这个账号过滤过）：
 *   · 路线名（pool / api / pool-luna …）—— 只有"这个账号真的有对应通道"时才列；
 *   · `ch:<通道 id>` —— 点名某一家（2026-10-04 加），平台加/关一条通道，下拉框自己跟着变。
 * 下面这份 MODELS 只是**兜底**（没登录，或连的老服务器还没有 /v1/models）。
 */
const ROUTE_NAMES = {
  pool: '免费模式（只用免费通道 · 不会用付费模型）',
  'pool-free': '免费模式 · 只用免费通道',
  'pool-paid': '稳定模式（DeepSeek V4.1 · 每天有额度）',
  'pool-paid-think': '稳定模式 · 深度思考（慢一点，想得更久）',
  api: 'API 池（日常问答 · 给小程序用）',
  'api-light': 'API 池（日常问答 · 小脚本）',
  'pool-luna': 'GPT-6 Luna（实验）',
}

const MODELS = [
  { id: 'pool', name: ROUTE_NAMES.pool },
  { id: 'pool-paid', name: ROUTE_NAMES['pool-paid'] },
  { id: 'pool-paid-think', name: ROUTE_NAMES['pool-paid-think'] },
  { id: 'auto', name: '自动（免费优先，不够再兜）' },
]

// 清单缓存：5 分钟。key 里带 token —— 换个人登录（或换账号）必须重新拉。
let channelCache = { token: '', at: 0, list: [] }
const CHANNEL_TTL_MS = 5 * 60 * 1000

// GenerateOptions.sessionId 是 DSH 为当前会话提供的稳定标识。
// 不对它做有损归一化，非法值由网关替换成兼容回退值。
function commandCodeSessionId(options) {
  const value = options?.sessionId
  if (typeof value === 'string' && /^[\x20-\x7e]{1,256}$/.test(value)) return value
  return null
}

/** 新路：/v1/models（按账号过滤好的 OpenAI 兼容清单）。失败返回 null，交给兜底。 */
async function fetchFromV1Models(session) {
  try {
    const res = await fetch(session.base + '/v1/models', { headers: { authorization: 'Bearer ' + session.token } })
    if (!res.ok) return null
    const j = await res.json()
    if (!Array.isArray(j?.data)) return null
    const hasApi = j.data.some((m) => m?.id === 'api')
    const list = []
    for (const m of j.data) {
      const id = String(m?.id ?? '')
      if (id === '') continue
      // 测试通道（🧪）不进公用电脑的下拉框：它不是给学生日常用的
      if (m?.owned_by === 'test') continue
      // api / api-light 是同一个池子的两个名字，只留一个（两个都列像两种不同的东西）
      if (id === 'api-light' && hasApi) continue
      list.push({ id, name: String(m?.name || ROUTE_NAMES[id] || id) })
    }
    return list.length > 0 ? list : null
  } catch {
    return null
  }
}

/** 老路：早于 2026-11-01 的服务器没有 /v1/models，退回 /v1/pool（同样按账号过滤）。 */
async function fetchFromV1Pool(session) {
  try {
    const res = await fetch(session.base + '/v1/pool', { headers: { authorization: 'Bearer ' + session.token } })
    if (!res.ok) return null
    const j = await res.json()
    const named = (Array.isArray(j.namedChannels) ? j.namedChannels : []).filter((c) => c?.kind !== 'test')
    const liveKinds = new Set(named.map((c) => String(c.kind ?? '')))
    // 路线也从服务端给的 routes 里挑（只留"这个账号真有对应通道"的），不再写死四条。
    // test / auto / api-light 不进公用电脑的下拉框：前两个没有实际用途，后者是 api 的别名。
    const hasApiRoute = Object.prototype.hasOwnProperty.call(j.routes ?? {}, 'api')
    const skip = new Set(['test', 'pool-test', 'auto', ...(hasApiRoute ? ['api-light'] : [])])
    const routes = Object.keys(j.routes ?? {})
      .filter((id) => !skip.has(id))
      .filter((id) => Array.isArray(j.routes[id]) && j.routes[id].some((k) => liveKinds.has(k)))
      .map((id) => ({ id, name: ROUTE_NAMES[id] ?? id }))
    const channels = named.map((c) => ({ id: String(c.model), name: String(c.label ?? c.id) }))
    const seen = new Set(routes.map((m) => m.id))
    return [...routes, ...channels.filter((m) => !seen.has(m.id))]
  } catch {
    return null
  }
}

async function fetchModels(session) {
  if (channelCache.token === session.token && Date.now() - channelCache.at < CHANNEL_TTL_MS) return channelCache.list
  const fresh = (await fetchFromV1Models(session)) ?? (await fetchFromV1Pool(session))
  if (fresh !== null && fresh.length > 0) {
    channelCache = { token: session.token, at: Date.now(), list: fresh }
    return fresh
  }
  // 拉不到：只认**同一个 token** 的旧缓存；换账号时绝不把上一个人的清单端出来。
  const cached = channelCache.token === session.token ? channelCache.list : []
  return cached.length > 0 ? cached : MODELS
}

const MAX_TOKENS = 384000
const CONTEXT_WINDOW = 300000

class PlatformAdapter {
  /** @param {{ session: () => ({base:string, token:string}|null), log?: (m:string)=>void }} deps */
  constructor(deps) {
    this.deps = deps
  }

  providerInfo(provider) {
    return { id: provider, name: '平台' }
  }

  providerRetryPolicy() {
    // 只重试「网络抖了一下」这种；额度/鉴权失败重试只会多花一次时间。
    return Object.freeze({
      mode: 'normal',
      maxRetries: 2,
      retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'SERVER', 'TIMEOUT', 'TRANSPORT']),
      initialDelayMs: 700,
      maxDelayMs: 8000,
      jitterRatio: 0.2,
    })
  }

  async listModels(provider) {
    const session = this.deps.session()
    const list = session === null ? MODELS : await fetchModels(session)
    return list.map((m) => ({ provider, id: m.id, name: m.name, inputModalities: ['text'] }))
  }

  async resolveModel(provider, model) {
    const id = String(model)
    const known = channelCache.list.find((m) => m.id === id) ?? MODELS.find((m) => m.id === id)
    return {
      provider,
      id,
      name: known?.name ?? id,
      inputModalities: ['text'],
      context: { contextWindow: CONTEXT_WINDOW },
      defaultMaxTokens: MAX_TOKENS,
    }
  }

  async prepareCall(provider, model) {
    return {
      model: await this.resolveModel(provider, model),
      stream: (options) => this.stream(options),
    }
  }

  /** 不包装 abort：原生 async generator 的 return/throw 已经能停。 */
  stream(options) {
    return this.run(options)
  }

  async * run(options) {
    const session = this.deps.session()
    if (session === null) {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        message: '还没登录平台。在浏览器打开本机的 /club-login 登录一次（或点侧栏的「登录平台」）。',
        code: 'MISSING_CREDENTIAL',
      } } }
      return
    }

    let res
    try {
      // 记一次"真的在用"：设置页的闲置自动退出按这个时间算，
      // 所以翻设置页不会把倒计时刷掉，只有真的调模型才会。
      try { this.deps.onUse?.() } catch {}
      res = await fetch(session.base + '/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + session.token,
          ...(commandCodeSessionId(options)
            ? { 'CommandCode-Session-Id': commandCodeSessionId(options) }
            : {}),
        },
        body: JSON.stringify({
          model: String(options.model),
          messages: toOpenAiMessages(options.messages, options.system),
          ...(options.tools?.length ? { tools: toOpenAiTools(options.tools), tool_choice: 'auto' } : {}),
          max_tokens: options.maxTokens ?? MAX_TOKENS,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: options.signal,
      })
    } catch (error) {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        message: '连不上平台网关：' + String(error?.message ?? error),
        code: 'TRANSPORT',
      } } }
      return
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      yield { type: 'finish', reason: { kind: 'error', failure: {
        message: '平台网关返回 ' + res.status + '：' + text.slice(0, 300),
        code: res.status === 401 ? 'AUTH' : res.status === 429 ? 'RATE_LIMIT' : 'SERVER',
      } } }
      return
    }

    yield * readOpenAiStream(res.body, options.signal)
  }
}

// ── 请求：dsh 的规范消息 → OpenAI ──────────────────────────────────────
// 只覆盖实际会用到的几类块：文本、工具调用、工具结果。
// **不声明图片**（resolveModel 里 inputModalities 只有 text），所以这里不用处理 image。

function textOf(blocks) {
  return (blocks ?? []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('')
}

function toOpenAiMessages(messages, system) {
  const out = []
  if (typeof system === 'string' && system.trim() !== '') out.push({ role: 'system', content: system })
  // 上一条 assistant 声明的 tool_call id（按顺序）。OpenAI 要求 role:"tool" 必须带
  // tool_call_id，且要与紧挨着的前一条 assistant.tool_calls 对得上 —— 空串同样 400。
  let pendingCallIds = []
  let synthSeq = 0

  // 工具结果发成 role:"tool"；找不到能对上的 id 时**当普通文本发**，
  // 宁可丢关系也别发一条必然 400 的请求（历史被裁剪后会出现这种残片）。
  const emitToolResult = (ownId, text) => {
    if (pendingCallIds.length > 0) {
      const at = ownId === '' ? -1 : pendingCallIds.indexOf(ownId)
      const id = at >= 0 ? pendingCallIds.splice(at, 1)[0] : pendingCallIds.shift()
      out.push({ role: 'tool', tool_call_id: String(id), content: text })
    } else {
      out.push({ role: 'user', content: text })
    }
  }

  for (const message of messages ?? []) {
    const blocks = Array.isArray(message?.content) ? message.content : (typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : [])
    const results = blocks.filter((b) => b?.type === 'tool-result')
    for (const r of results) {
      emitToolResult(r.callId ?? r.id ?? '', textOf(r.content) || '(no output)')
    }
    const rest = blocks.filter((b) => b?.type !== 'tool-result')

    if (message.role === 'assistant') {
      const calls = rest.filter((b) => b?.type === 'tool-call')
      const text = textOf(rest)
      if (text === '' && calls.length === 0) continue
      // id 为空也要造一个：上游同样 400，而且后面那条工具结果要靠它对上。
      const ids = calls.map((c) => (typeof c.id === 'string' && c.id !== '' ? c.id : 'club-call-' + (++synthSeq)))
      out.push({
        role: 'assistant',
        ...(text === '' ? {} : { content: text }),
        ...(calls.length === 0 ? {} : {
          tool_calls: calls.map((c, i) => ({
            id: ids[i], type: 'function',
            function: { name: c.name ?? '', arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) },
          })),
        }),
      })
      pendingCallIds = ids
      continue
    }

    // dsh 把工具结果发成**单独一条 role:"tool" 的消息**（id 在 message.toolCallId /
    // message.source.callId），不是塞在普通消息里的 tool-result 块。
    // 少了这一支，工具结果会掉到最后那个"按 role 原样转发"的分支 —— role 是 "tool"、
    // tool_call_id 却是空的 → 上游 400 "messages with role 'tool' must have a 'tool_call_id'"
    // （2026-11-01 真机，gpt-luna 第一条带历史的请求就撞上）。
    if (message.role === 'tool') {
      const own = message.toolCallId ?? message.source?.callId ?? ''
      emitToolResult(own, textOf(rest) || '(no output)')
      continue
    }

    const text = textOf(rest)
    if (text === '') continue
    out.push({ role: message.role === 'developer' ? 'system' : (message.role ?? 'user'), content: text })
  }
  return out
}

function toOpenAiTools(tools) {
  return tools.map((t) => {
    const fn = t?.function ?? t
    return {
      type: 'function',
      function: {
        name: fn.name,
        ...(fn.description ? { description: fn.description } : {}),
        parameters: fn.inputSchema ?? fn.parameters ?? { type: 'object', properties: {} },
      },
    }
  })
}

// ── 响应：OpenAI SSE → dsh 分片 ─────────────────────────────────────────
async function * readOpenAiStream(body, signal) {
  if (!body) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: '网关没有返回内容', code: 'EMPTY_RESPONSE' } } }
    return
  }

  const open = new Map()      // 块 → 分片 index（外加 :id/:name/:args 记账键）
  const toolSlots = []        // 工具调用块，见 pickToolSlot
  let usage = null
  let finishKind = 'stop'
  let buffer = ''

  const decoder = new TextDecoder()
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') continue

      let evt
      try { evt = JSON.parse(payload) } catch { continue }
      if (evt.usage) usage = evt.usage

      const choice = evt.choices?.[0]
      if (!choice) continue
      const delta = choice.delta ?? {}

      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') {
        if (!open.has('reasoning')) {
          open.set('reasoning', nextIndex(open))
          yield { type: 'block-start', index: open.get('reasoning'), blockType: 'reasoning' }
        }
        open.set('reasoning:text', (open.get('reasoning:text') ?? '') + delta.reasoning_content)
        yield { type: 'reasoning-delta', index: open.get('reasoning'), text: delta.reasoning_content }
      }

      if (typeof delta.content === 'string' && delta.content !== '') {
        if (!open.has('text')) {
          open.set('text', nextIndex(open))
          yield { type: 'block-start', index: open.get('text'), blockType: 'text' }
        }
        open.set('text:text', (open.get('text:text') ?? '') + delta.content)
        yield { type: 'text-delta', index: open.get('text'), text: delta.content }
      }

      for (const call of delta.tool_calls ?? []) {
        const name = typeof call.function?.name === 'string' ? call.function.name : ''
        const args = call.function?.arguments ?? ''
        const slot = pickToolSlot(toolSlots, call, name)
        if (slot.created) {
          slot.created = false
          open.set(slot.key, nextIndex(open))
          open.set(slot.key + ':id', slot.id)
          yield { type: 'block-start', index: open.get(slot.key), blockType: 'tool-call' }
        }
        if (call.id && typeof call.id === 'string' && call.id !== '') {
          slot.id = call.id
          open.set(slot.key + ':id', call.id)
        }
        if (name !== '') { slot.name = name; open.set(slot.key + ':name', name) }
        open.set(slot.key + ':args', (open.get(slot.key + ':args') ?? '') + args)
        yield {
          type: 'tool-call-delta',
          index: open.get(slot.key),
          id: open.get(slot.key + ':id') ?? slot.id,
          ...(name !== '' ? { name } : {}),
          argumentsDelta: args,
        }
      }

      if (choice.finish_reason) {
        finishKind = choice.finish_reason === 'length' ? 'max-tokens'
          : choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call' ? 'tool-calls'
          : 'stop'
      }
    }
  }

  // 收尾：**block-end 里必须带整块内容**。
  // 宿主拿的是这一份（不是靠 delta 自己攒）—— 只发 delta、这里给空串，
  // 最终消息就是空的（2026-10-31 真机踩到：界面上「什么都没输出」）。
  // 顺带修掉一个旧 bug：原来用 key.includes(':') 跳内部记账键，把 'tool-call:0' 也跳掉了，
  // 工具调用的块永远不关 —— 宿主的 blocks() 会抛错。
  const isBookkeeping = isInternalKey
  for (const [key, index] of open) {
    if (isBookkeeping(key)) continue
    if (key === 'text') {
      yield { type: 'block-end', index, block: { type: 'text', text: open.get('text:text') ?? '' } }
    } else if (key === 'reasoning') {
      yield { type: 'block-end', index, block: { type: 'reasoning', text: open.get('reasoning:text') ?? '' } }
    } else if (key.startsWith('tool-call:')) {
      const args = open.get(key + ':args')
      yield { type: 'block-end', index, block: {
        type: 'tool-call',
        id: open.get(key + ':id') ?? '',
        name: open.get(key + ':name') ?? '',
        arguments: args === undefined || args === '' ? '{}' : args,
      } }
    }
  }

  // 有工具调用就必须把结束原因报成 tool-calls，否则宿主不会去执行工具
  const realKeys = [...open.keys()].filter((k) => !isBookkeeping(k))
  if (finishKind === 'stop' && realKeys.some((k) => k.startsWith('tool-call:'))) {
    finishKind = 'tool-calls'
  }

  // 一个字都没有就明说，别让界面安静地空着（2026-10-31：用户看到的正是"什么都没输出"）
  if (realKeys.length === 0) {
    yield { type: 'finish', reason: { kind: 'error', failure: {
      message: '平台网关返回了空内容（模型没吐字）。再发一次试试；一直这样的话看网关日志。',
      code: 'EMPTY_RESPONSE',
    } } }
    return
  }

  if (usage) {
    const out = { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 }
    out.totalTokens = (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)
    yield { type: 'usage', usage: out }
  }
  yield { type: 'finish', reason: { kind: finishKind } }
}

/** 记账用的辅助键（'text:text'、'tool-call:0:args' …）—— 它们不是块本身。 */
const isInternalKey = (key) => /:(id|name|args|text)$/.test(key)

function nextIndex(open) {
  let max = -1
  for (const [k, v] of open) { if (!isInternalKey(k) && v > max) max = v }
  return max + 1
}

/**
 * 给一次 tool_call 增量找它属于哪个块。
 *
 * 为什么不能直接用 `call.index` 当 key（2026-10-31 真机踩到）：
 * 有的上游**每个工具调用都发 index: 0**、甚至根本不发 id，于是两次调用被
 * 拼进同一个块 —— 参数串在一起、id 是空串，最后会话里报
 * "tool/result 的 toolCallId 对不上它的 tool 来源"。
 *
 * 判据按可靠性排序：同一个 id → 同一个块；同一个 index → 同一个块；
 * 已经开了名字、又来一个**不同名字且参数为空**的 → 这是新的一次调用。
 */
function pickToolSlot(slots, call, name) {
  const wire = call.index
  const id = typeof call.id === 'string' && call.id !== '' ? call.id : ''
  const last = slots[slots.length - 1]
  if (last !== undefined) {
    if (id !== '' && last.id === id) return last
    if (wire !== undefined && last.wire !== undefined && wire === last.wire && !(name !== '' && last.name !== '' && name !== last.name)) return last
    if (id === '' && wire === undefined && !(name !== '' && last.name !== '' && name !== last.name)) return last
    if (id !== '' && last.id.startsWith('club-call-')) { last.id = id; return last }
  }
  // 上游没给 id 就自己造一个：dsh 要拿它把 tool/result 对回来，空串必炸
  const slot = { key: 'tool-call:' + slots.length, wire, id: id || ('club-call-' + (slots.length + 1)), name: '', created: true }
  slots.push(slot)
  return slot
}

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

async function loginToPlatform({ base, username, password, name }) {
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

async function logoutFromPlatform(session) {
  try {
    await fetch(session.base + '/api/mcp/device/revoke-self', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
      body: '{}',
    })
  } catch {}
}

/**
 * 登录页面。**不走 dsh 的设计系统**：这是个独立小页面，用自己的一点点内联样式。
 *
 * 平台地址**不让同学填**：它在安装时由管理员写进插件配置（cordis patch 的 config.url），
 * 页面上只留账号和密码。没配置时才退化成"地址也要填"——那是给排障用的，不是给学生用的。
 */
function renderPage({ defaultUrl }) {
  const fixed = String(defaultUrl ?? '').trim()
  const hasUrl = fixed !== ''
  const shown = escapeHtml(fixed)

  const addressBlock = hasUrl
    ? '<p class="platform">平台：' + shown + '</p>'
    : '<label for="base">平台地址</label><input id="base" placeholder="https://你的平台域名" autocomplete="off">'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录平台 · 社团电脑</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #0b0f17; color: #e6edf7;
    font: 14px/1.7 -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  .card { width: min(420px, calc(100vw - 32px)); background: #141b26; border: 1px solid #243044;
    border-radius: 14px; padding: 26px 24px; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  p.hint { color: #8b9bb4; font-size: 12.5px; margin: 0 0 18px; }
  p.platform { color: #b6c2d4; font-size: 12.5px; margin: 0 0 16px;
    padding: 7px 10px; background: #0f1520; border: 1px solid #243044; border-radius: 8px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  label { display: block; font-size: 12.5px; color: #b6c2d4; margin: 0 0 6px; }
  input { width: 100%; padding: 10px 12px; margin-bottom: 14px; border-radius: 9px;
    border: 1px solid #2e3b52; background: #0f1520; color: #e6edf7; font: inherit;
    transition: border-color .15s ease; }
  input:focus { outline: none; border-color: #4d8dff; }
  button { width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid #4d8dff;
    background: #4d8dff; color: #0b0f17; font: inherit; font-weight: 600; cursor: pointer;
    transition: filter .15s ease; }
  button:hover { filter: brightness(1.08); }
  button:disabled { opacity: .55; cursor: default; }
  button.ghost { background: transparent; color: #e6edf7; border-color: #2e3b52; font-weight: 400; }
  .msg { margin: 12px 0 0; font-size: 12.5px; min-height: 20px; }
  .err { color: #ff7b72; } .ok { color: #3fb950; }
  .done { display: none; }
  .done.on { display: block; }
  .row { display: flex; gap: 10px; margin-top: 6px; }
</style>
</head>
<body>
<div class="card">
  <div id="form">
    <h1>登录平台</h1>
    <p class="hint">用你的平台账号登录。登录后 dsh 里马上就能用平台的模型。</p>
    ${addressBlock}
    <label for="username">账号</label>
    <input id="username" placeholder="登录名，或者你填过的名字" autocomplete="username">
    <label for="password">密码</label>
    <input id="password" type="password" autocomplete="current-password">
    <div class="row">
      <button id="go">登录</button>
    </div>
    <p class="msg" id="msg"></p>
  </div>
  <div id="done" class="done">
    <h1>已经登录</h1>
    <p class="hint" id="who"></p>
    <p class="hint">回到 dsh，模型选择里就能看到「平台」这一组。用完在这里退出，服务器上那把钥匙会一起作废。</p>
    <p class="hint">命令行工具也在插件里：<a href="/club-login/qiao.mjs" download>下载 qiao.mjs</a>。建仓库、推代码、传作品都能用（用法见插件 README）。</p>
    <button class="ghost" id="out">退出登录</button>
    <p class="msg" id="msg2"></p>
  </div>
</div>
<script>
  var $ = function (id) { return document.getElementById(id) }
  var FIXED_BASE = ${JSON.stringify(hasUrl ? fixed : '')}
  function say(el, text, kind) { el.className = 'msg ' + (kind || ''); el.textContent = text }
  function baseValue() { var el = $('base'); return el ? el.value.trim() : FIXED_BASE }

  function showStatus(s) {
    if (s.loggedIn) {
      $('form').style.display = 'none'; $('done').classList.add('on')
      $('who').textContent = '当前账号：' + s.user + '（这台电脑叫「' + s.name + '」）'
    } else {
      $('done').classList.remove('on'); $('form').style.display = 'block'
    }
  }

  fetch('/club-login/api/status', { cache: 'no-store' })
    .then(function (r) { return r.json() }).then(showStatus).catch(function () {})

  $('go').onclick = function () {
    var base = baseValue(), username = $('username').value.trim(), password = $('password').value
    if (!base) { say($('msg'), '这台机器还没配平台地址，找管理员', 'err'); return }
    if (!username || !password) { say($('msg'), '账号和密码都要填', 'err'); return }
    $('go').disabled = true; say($('msg'), '正在登录…')
    fetch('/club-login/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ base: base, username: username, password: password })
    }).then(function (r) {
      // 用 text 再自己 parse：后端一抛错，dsh 的 webserver 回的是 400 **空响应**，
      // 直接 r.json() 会 reject，页面就只能说"连不上 dsh"——真正的原因被吞掉了。
      return r.text().then(function (t) {
        var j = null
        try { j = JSON.parse(t) } catch (e) {}
        return { ok: r.ok, status: r.status, j: j || {} }
      })
    })
      .then(function (o) {
        $('go').disabled = false
        $('password').value = ''
        if (!o.ok) { say($('msg'), o.j.error || ('登录失败（HTTP ' + o.status + '）'), 'err'); return }
        say($('msg'), '登录成功' + (o.j.tools ? '（挂上 ' + o.j.tools + ' 个平台工具）' : ''), 'ok')
        setTimeout(function () {
          fetch('/club-login/api/status', { cache: 'no-store' }).then(function (r) { return r.json() }).then(showStatus)
        }, 300)
      })
      .catch(function () { $('go').disabled = false; say($('msg'), '连不上 dsh，重开一次页面试试', 'err') })
  }

  $('out').onclick = function () {
    fetch('/club-login/api/logout', { method: 'POST' })
      .then(function (r) { return r.json() })
      .then(function () { say($('msg2'), '', ''); $('username').value = ''; showStatus({ loggedIn: false }) })
      .catch(function () { say($('msg2'), '退出失败，重开一次页面试试', 'err') })
  }
</script>
</body>
</html>`
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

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
async function listMcpTools(session) {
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
async function callMcpTool(session, name, args = {}) {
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
function toToolDefinition(tool, bound) {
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
async function mountMcpTools(ctx, sessionOf) {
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
