/** 步骤、回执和归档按宿主 ID 索引。模型可能每轮都从 call_0 开始编号。 */
export function createToolStepIds(independent: boolean, history: { tool_call_id?: string }[] = []) {
  const latest = new Map<string, string>()
  const protocol = new Map<string, string>()
  const reserved = new Set(history.map(item => item.tool_call_id).filter(Boolean))
  return {
    allocate(value: unknown) {
      const original = String(value || '')
      const id = independent || !original || latest.has(original) || reserved.has(original) ? 'tool_' + crypto.randomUUID() : original
      if (original) {
        const previous = latest.get(original)
        if (previous) protocol.delete(previous)
        latest.set(original, id)
        if (independent && !reserved.has(original)) protocol.set(id, original)
      }
      return id
    },
    // 仅出站副本恢复最近一次的协议编号。旧轮使用独立 ID，避免在同一请求中生成重复的配对。
    forProvider(message: any) {
      if (protocol.size === 0) return message
      if (message.role === 'tool' && protocol.has(message.tool_call_id)) {
        return { ...message, tool_call_id: protocol.get(message.tool_call_id) }
      }
      if (message.role === 'assistant' && message.tool_calls?.length) {
        return { ...message, tool_calls: message.tool_calls.map((call: any) =>
          protocol.has(call.id) ? { ...call, id: protocol.get(call.id) } : call) }
      }
      return message
    },
  }
}
