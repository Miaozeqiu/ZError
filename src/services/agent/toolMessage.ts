import type { AgentChatMessage } from './chatTypes'
import { describeActivity } from './activity'

/** Older CLI calls stored their receipts as assistant prose. Project them without
 * changing the durable receipt or treating ordinary model JSON as tool output. */
export function normalizeToolMessage(message: AgentChatMessage): AgentChatMessage {
  if (message.kind === 'tool' || message.role !== 'assistant' || message.steps?.length || message.transcript?.length
    || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(message.id)
    || message.run?.id !== message.id || message.run.usage.requests !== 0) return message
  let result: Record<string, unknown>
  try {
    result = JSON.parse(message.content)
    if (!result || typeof result !== 'object' || Array.isArray(result)) return message
  } catch { return message }
  // Completed CLI runs may carry an earlier call's trace. Only use the tool
  // recorded after this call entered running, never guess from pending actions.
  const trace = message.run.trace || []
  let start = -1
  trace.forEach((item, index) => { if (item.event === 'state' && item.code === 'running') start = index })
  const tool = trace.slice(start + 1).find(item => item.event === 'tool')
  const name = tool?.tool || 'external_tool'
  const failed = message.status === 'failed' || result.ok === false || Boolean(result.error) || result.denied === true
  const status = message.status === 'streaming' ? 'running' : failed || message.status === 'stopped' ? 'failed' : 'done'
  const activity = name === 'external_tool'
    ? { label: status === 'failed' ? '外部工具调用未完成' : '外部工具回执', target: undefined }
    : describeActivity(name, {}, status, result)
  return {
    ...message, kind: 'tool', content: '', steps: [{
      id: `${message.id}-tool`, kind: 'tool', name, ...activity, status,
      startedAt: trace[start]?.at || message.run.updatedAt,
      arguments: JSON.stringify({ history_ref: message.id, arguments_unavailable: true }),
      result: message.content,
      detail: message.error || (typeof result.error === 'string' ? result.error : undefined),
    }],
  }
}
