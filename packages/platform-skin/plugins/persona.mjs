/**
 * platform-persona —— 把平台人设注册成一段系统提示（每次请求都带上）。
 *
 * 文案不写在这里：平台起实例时由 server/instances.mjs 的 writeSkinPatch() 通过
 * patch 的 config.text 传进来（保持"一处来源"）。
 *
 * 为什么不用 dsh 的 system-prompt 行（persona 槽位）：
 *   2026-11-01 评估 0.2.1 时发现，0.2.x 的 standard preset 自带 @deepseek-ai/dsh-persona，
 *   它会**遮蔽**部署级 persona —— 我们原来写在 system-prompt 里的「中文思维链 + 精简」
 *   会静默失效。systemPrompt.section 是普通段落，preset 遮蔽不到，0.1.5 / 0.2.1 都生效。
 *
 * 注册失败不能拖住工作台启动：少这段人设，AI 照样能用。
 */
export const name = 'platform-persona'

export const inject = ['systemPrompt']

export function apply(ctx, config) {
  const text = String(config?.text ?? '').trim()
  if (text === '') return
  try {
    // order 1：排在部署/preset 的 persona（order 0）之后、第一方工具指导之前。
    // 名字带 platform 前缀，和 dsh 自己的段落不会撞。
    ctx.systemPrompt.section({ name: 'platform:persona', order: 1, text })
  } catch (error) {
    try { ctx.logger?.warn?.('[platform-persona] 注册失败（不影响启动）：' + String(error?.message ?? error)) } catch {}
  }
}
