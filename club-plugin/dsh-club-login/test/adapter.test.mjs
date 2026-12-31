/**
 * 回归：工具结果的 tool_call_id 不能丢。
 *
 * 2026-11-01 真机 400：
 *   gpt-luna → Missing parameter 'tool_call_id': messages with role 'tool' must have a 'tool_call_id'
 * 原因：dsh 把工具结果发成**单独一条 role:"tool" 的消息**（id 在 message.toolCallId /
 * message.source.callId），而这里以前只认"消息里的 tool-result 块"，于是 role 原样透传、
 * tool_call_id 却是空的 —— 只要历史里出现过一次工具调用，这个会话的每次请求都会 400。
 *
 * 跑：node test/adapter.test.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { PlatformAdapter, toOpenAiMessages } from '../src/adapter.js'

// ── 1. 真实形状：tool 是单独一条消息 ──
const real = [
  { role: 'user', content: [{ type: 'text', text: '查一下' }] },
  { role: 'assistant', content: [
    { type: 'reasoning', text: '想' },
    { type: 'tool-call', id: 'call_abc', name: 'bash', arguments: '{"command":"ls"}' },
  ] },
  { role: 'tool', toolCallId: 'call_abc', source: { kind: 'tool', callId: 'call_abc' }, content: [{ type: 'text', text: 'a\nb' }] },
]
const a = toOpenAiMessages(real, 'sys')
assert.equal(a[2].tool_calls[0].id, 'call_abc')
assert.deepEqual(a[3], { role: 'tool', tool_call_id: 'call_abc', content: 'a\nb' })

// ── 2. 旧形状：tool-result 块嵌在消息里 ──
const legacy = [
  { role: 'assistant', content: [{ type: 'tool-call', id: 'x1', name: 't', arguments: '{}' }] },
  { role: 'user', content: [{ type: 'tool-result', callId: 'x1', content: [{ type: 'text', text: 'ok' }] }] },
]
assert.deepEqual(toOpenAiMessages(legacy, '')[1], { role: 'tool', tool_call_id: 'x1', content: 'ok' })

// ── 3. 两边都没 id：assistant 造一个，tool 按顺序配回去 ──
const noId = [
  { role: 'assistant', content: [{ type: 'tool-call', name: 't', arguments: '{}' }] },
  { role: 'tool', content: [{ type: 'text', text: '42' }] },
]
const c = toOpenAiMessages(noId, '')
assert.ok(c[0].tool_calls[0].id !== '')
assert.equal(c[1].tool_call_id, c[0].tool_calls[0].id)

// ── 4. 多个调用：按顺序配对（上游换了 id 也能对上）──
const multi = [
  { role: 'assistant', content: [
    { type: 'tool-call', id: 'id1', name: 'a', arguments: '{}' },
    { type: 'tool-call', id: 'id2', name: 'b', arguments: '{}' },
  ] },
  { role: 'tool', toolCallId: 'other', content: [{ type: 'text', text: 'r1' }] },
  { role: 'tool', content: [{ type: 'text', text: 'r2' }] },
]
const d = toOpenAiMessages(multi, '')
assert.equal(d[1].tool_call_id, 'id1')
assert.equal(d[2].tool_call_id, 'id2')

// ── 5. 历史被裁剪：前面没有 assistant 的孤儿 tool 结果，不能发成非法 role ──
assert.equal(toOpenAiMessages([{ role: 'tool', toolCallId: 'gone', content: [{ type: 'text', text: '残留' }] }], '')[0].role, 'user')

// ── 6. 走一遍真正的 fetch 路径，确认线上抓到的请求体里带 id ──
const captured = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => body += chunk)
  req.on('end', () => {
    captured.push({ headers: req.headers, body: JSON.parse(body) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n')
    res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n')
    res.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const adapter = new PlatformAdapter({ session: () => ({ base: 'http://127.0.0.1:' + server.address().port, token: 't' }) })
const call = await adapter.prepareCall('platform', 'ch:gpt-luna')
const chunks = []
for await (const chunk of call.stream({
  model: 'ch:gpt-luna', sessionId: 'session-one', messages: real, system: 'sys',
  tools: [{ function: { name: 'bash', inputSchema: { type: 'object' } } }], maxTokens: 100,
})) chunks.push(chunk)
assert.equal(captured[0].body.messages[3].tool_call_id, 'call_abc')
assert.equal(captured[0].headers['commandcode-session-id'], 'session-one')
assert.ok(chunks.some((chunk) => chunk.type === 'finish'))

const sessionCall = await adapter.prepareCall('platform', 'ch:gpt-luna')
for await (const _ of sessionCall.stream({ model: 'ch:gpt-luna', sessionId: 'session-one', messages: real })) {}
for await (const _ of sessionCall.stream({ model: 'ch:gpt-luna', sessionId: 'session-two', messages: real })) {}
for await (const _ of sessionCall.stream({ model: 'ch:gpt-luna', messages: real })) {}
assert.equal(captured[1].headers['commandcode-session-id'], 'session-one')
assert.equal(captured[2].headers['commandcode-session-id'], 'session-two')
assert.equal(captured[3].headers['commandcode-session-id'], undefined)
for await (const _ of sessionCall.stream({ model: 'ch:gpt-luna', sessionId: 'session-one', messages: real })) {}
assert.equal(captured[4].headers['commandcode-session-id'], 'session-one')
server.close()

console.log('adapter tool_call_id: 6/6 ok')
console.log('adapter session header: 4/4 ok')

// ── 7. 模型清单按账号现拉（/v1/models），不预设 ──
const calls = []
const srv = http.createServer((req, res) => {
  calls.push(req.url)
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [
      { id: 'pool', object: 'model', owned_by: 'platform' },
      { id: 'api', object: 'model', owned_by: 'platform' },
      { id: 'api-light', object: 'model', owned_by: 'platform' },
      { id: 'ch:agnes', object: 'model', name: 'Agnes 3.0 Flash（免费 · 能看图）', owned_by: 'free' },
      { id: 'ch:test-nemotron', object: 'model', name: '🧪 测试', owned_by: 'test' },
      { id: 'pool-luna', object: 'model', owned_by: 'platform' },
    ] }))
    return
  }
  res.writeHead(404); res.end('{}')
})
await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
const listModels = async (token) => {
  const adapter2 = new PlatformAdapter({ session: () => ({ base: 'http://127.0.0.1:' + srv.address().port, token }) })
  return adapter2.listModels('platform')
}
const got = await listModels('t-models-1')
assert.deepEqual(got.map((m) => m.id), ['pool', 'api', 'ch:agnes', 'pool-luna'])
assert.equal(got[0].name, '免费模式（只用免费通道 · 不会用付费模型）')
assert.equal(got[2].name, 'Agnes 3.0 Flash（免费 · 能看图）')

// ── 8. 换账号必须重新拉（不能把上一个人的清单端出来）──
await listModels('t-models-2')
assert.equal(calls.filter((u) => u === '/v1/models').length, 2)

// ── 9. 老服务器没有 /v1/models：退回 /v1/pool 的 namedChannels ──
const srv2 = http.createServer((req, res) => {
  if (req.url === '/v1/models') { res.writeHead(404); res.end('{}'); return }
  if (req.url === '/v1/pool') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      routes: { pool: ['free', 'paid'], 'pool-paid': ['paid'], api: ['api'], 'pool-test': ['test'], auto: ['free', 'paid'] },
      namedChannels: [
        { model: 'ch:agnes', label: 'Agnes', kind: 'free' },
        { model: 'ch:deepseek', label: 'DeepSeek V4.1', kind: 'paid' },
        { model: 'ch:groq', label: 'Groq', kind: 'api' },
        { model: 'ch:test-nemotron', label: '🧪 测试', kind: 'test' },
      ],
    }))
    return
  }
  res.writeHead(404); res.end('{}')
})
await new Promise((resolve) => srv2.listen(0, '127.0.0.1', resolve))
const old = new PlatformAdapter({ session: () => ({ base: 'http://127.0.0.1:' + srv2.address().port, token: 't-old-1' }) })
const got2 = await old.listModels('platform')
const ids2 = got2.map((m) => m.id)
assert.ok(ids2.includes('pool'))
assert.ok(ids2.includes('pool-paid'))
assert.ok(ids2.includes('api'))
assert.ok(ids2.includes('ch:agnes'))
assert.ok(ids2.includes('ch:groq'))
assert.ok(!ids2.includes('pool-test'))
assert.ok(!ids2.includes('ch:test-nemotron'))
assert.ok(!ids2.includes('auto'))

srv.close()
srv2.close()
console.log('adapter model list: 9/9 ok')
