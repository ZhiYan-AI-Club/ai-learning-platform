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

export const ROUTE = 'platform'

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

export const MODELS = [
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

export class PlatformAdapter {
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

export function toOpenAiMessages(messages, system) {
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
