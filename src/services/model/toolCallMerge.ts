/** 流式工具参数拼接。delta 是逐片追加；snapshot 才按累计全文取更长的那份。 */

export type ToolArgMode = 'delta' | 'snapshot'

const mergeJsonObjects = (left: string, right: string) => {
  const tryParse = (value: string) => {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  const a = tryParse(left)
  const b = tryParse(right)
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    return JSON.stringify({ ...a, ...b })
  }
  const glued = `${left}${right}`.replace(/}\s*{/g, ',')
  if (tryParse(glued)) return glued
  return null
}

export const mergeToolArgs = (prev: string, next: string, mode: ToolArgMode = 'snapshot') => {
  if (!next) return prev
  if (!prev) return next
  if (mode === 'delta') {
    // Anthropic 的 content_block_start 会先给一个空对象，后面才是真正的增量。
    if (!prev.trim() || prev.trim() === '{}') return next
    return `${prev}${next}`
  }
  if (next === prev) return prev
  if (!prev.trim() || prev.trim() === '{}') return next
  if (!next.trim() || next.trim() === '{}') return prev
  if (next.startsWith(prev)) return next
  if (prev.startsWith(next)) return prev
  return mergeJsonObjects(prev, next) || `${prev}${next}`
}

export const mergeToolCalls = (existing: any[], incoming: any[], mode: ToolArgMode = 'snapshot') => {
  for (const [position, tc] of (incoming || []).entries()) {
    const incomingId = tc.id || tc.tool_call_id || ''
    // 部分流式网关只在同一帧里按位置返回并行分片，不提供 index。
    const incomingIndex = tc.index != null && Number.isFinite(Number(tc.index))
      ? Number(tc.index) : mode === 'delta' && incoming.length > 1 ? position : undefined
    const incomingName = tc.function?.name || tc.name || ''
    // 只按协议标识合并分片。不同文件可同轮调用相同工具，参数相同也可能是两次独立调用。
    let found = incomingId ? existing.find(item => item.id === incomingId) : undefined
    if (!found && incomingIndex != null) {
      found = existing.find(item => item.index === incomingIndex && (!incomingId || !item.id))
    }
    if (!found && mode === 'delta' && incomingIndex == null) {
      const last = existing.at(-1)
      if (last && (!incomingId || !last.id) && (!incomingName || !last.function.name || last.function.name === incomingName)) found = last
    }
    if (found) {
      if (incomingId) found.id = incomingId
      if (incomingIndex != null) found.index = incomingIndex
      if (incomingName) found.function.name = incomingName
      found.function.arguments = mergeToolArgs(found.function.arguments || '', tc.function?.arguments || '', mode)
      continue
    }
    // 缺少 ID 的分片先按序号拼接，完整响应交给 runner 统一生成 ID。
    existing.push({
      id: incomingId,
      index: incomingIndex,
      type: tc.type || 'function',
      function: {
        name: incomingName,
        arguments: tc.function?.arguments || '',
      },
    })
  }
}
