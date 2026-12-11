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

/** 平台网关认的 model id（见 server/llm-gateway.mjs 的 routes）*/
export const MODELS = [
  { id: 'pool', name: '免费模式（只用免费通道 · 不会用付费模型）' },
  { id: 'pool-paid', name: '稳定模式（DeepSeek V4.1 · 每天有额度）' },
]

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
    return MODELS.map((m) => ({ provider, id: m.id, name: m.name, inputModalities: ['text'] }))
  }

  async resolveModel(provider, model) {
    const id = String(model)
    const known = MODELS.find((m) => m.id === id)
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
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session.token },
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
  for (const message of messages ?? []) {
    const blocks = Array.isArray(message?.content) ? message.content : (typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : [])
    const results = blocks.filter((b) => b?.type === 'tool-result')
    for (const r of results) {
      out.push({ role: 'tool', tool_call_id: r.callId ?? r.id ?? '', content: textOf(r.content) || '(no output)' })
    }
    const rest = blocks.filter((b) => b?.type !== 'tool-result')

    if (message.role === 'assistant') {
      const calls = rest.filter((b) => b?.type === 'tool-call')
      const text = textOf(rest)
      if (text === '' && calls.length === 0) continue
      out.push({
        role: 'assistant',
        ...(text === '' ? {} : { content: text }),
        ...(calls.length === 0 ? {} : {
          tool_calls: calls.map((c) => ({
            id: c.id ?? '', type: 'function',
            function: { name: c.name ?? '', arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) },
          })),
        }),
      })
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

  const open = new Map()      // index → 'text' | 'reasoning' | 'tool-call'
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
        yield { type: 'reasoning-delta', index: open.get('reasoning'), text: delta.reasoning_content }
      }

      if (typeof delta.content === 'string' && delta.content !== '') {
        if (!open.has('text')) {
          open.set('text', nextIndex(open))
          yield { type: 'block-start', index: open.get('text'), blockType: 'text' }
        }
        yield { type: 'text-delta', index: open.get('text'), text: delta.content }
      }

      for (const call of delta.tool_calls ?? []) {
        const key = 'tool-call:' + (call.index ?? 0)
        if (!open.has(key)) {
          open.set(key, nextIndex(open))
          yield { type: 'block-start', index: open.get(key), blockType: 'tool-call' }
        }
        const index = open.get(key)
        const name = call.function?.name
        yield {
          type: 'tool-call-delta',
          index,
          id: call.id ?? '',
          ...(typeof name === 'string' && name !== '' ? { name } : {}),
          argumentsDelta: call.function?.arguments ?? '',
        }
        open.set(key + ':args', (open.get(key + ':args') ?? '') + (call.function?.arguments ?? ''))
        if (typeof name === 'string' && name !== '') open.set(key + ':name', name)
        if (call.id) open.set(key + ':id', call.id)
      }

      if (choice.finish_reason) {
        finishKind = choice.finish_reason === 'length' ? 'max-tokens'
          : choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call' ? 'stop'
          : 'stop'
      }
    }
  }

  // 收尾：把所有开着的块关上（宿主靠 block-end 拿完整内容）
  for (const [key, index] of open) {
    if (key.includes(':')) continue          // 内部记账用的键
    if (key === 'text') {
      // 文本块的内容由宿主从 text-delta 累积，这里只需要收尾
      yield { type: 'block-end', index, block: { type: 'text', text: '' } }
    } else if (key === 'reasoning') {
      yield { type: 'block-end', index, block: { type: 'reasoning', text: '' } }
    } else if (key.startsWith('tool-call:')) {
      yield { type: 'block-end', index, block: {
        type: 'tool-call',
        id: open.get(key + ':id') ?? '',
        name: open.get(key + ':name') ?? '',
        arguments: open.get(key + ':args') === undefined || open.get(key + ':args') === '' ? '{}' : open.get(key + ':args'),
      } }
    }
  }

  if (usage) {
    const out = { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 }
    out.totalTokens = (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)
    yield { type: 'usage', usage: out }
  }
  yield { type: 'finish', reason: { kind: finishKind } }
}

function nextIndex(open) {
  let max = -1
  for (const [k, v] of open) { if (!k.includes(':') && v > max) max = v }
  return max + 1
}
