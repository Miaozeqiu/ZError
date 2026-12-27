import { toolReceipt } from '../agent/core/receipt'

/** Full redacted text is archived separately; this projection always stays valid JSON. */
export const projectToolResult = (raw: unknown, max: number, reference?: string) => {
  const text = String(raw ?? '')
  if (text.length <= max) return text
  let data: any
  try { data = JSON.parse(text) } catch { /* plain text */ }
  const retained = data && typeof data === 'object' && !Array.isArray(data)
    ? Object.fromEntries(['ok', 'error', 'reason', 'denied', 'resultUncertain', 'operation_id', 'observation_id', 'pendingOperations', 'requiresRefresh', 'status', 'finished', 'summary', 'url', 'title', 'score', 'frameId', 'loaderId'].filter(key => data[key] !== undefined).map(key => [key, data[key]])) : {}
  // Error and summary strings themselves can be large. Opaque IDs are never cut.
  if (data?.recovery?.code === 'repeated_observation' && typeof data.recovery.hint === 'string') {
    retained.recovery = { code: 'repeated_observation', period: Number(data.recovery.period), hint: data.recovery.hint.slice(0, 200) }
  }
  for (const key of ['error', 'reason', 'summary', 'url', 'title']) {
    const value = typeof retained[key] === 'object' ? JSON.stringify(retained[key]) : retained[key]
    if (typeof value === 'string') retained[key] = value.length > 800 ? value.slice(0, 800) + '…' : value
  }
  if (Array.isArray(retained.pendingOperations)) retained.pendingOperations = retained.pendingOperations.slice(-80).map((item: any) => ({ id: item?.id, tool: item?.tool, browserId: item?.browserId }))
  const header = { ...retained, ...toolReceipt(data), truncated: true, originalChars: text.length,
    ...(reference ? { history_ref: reference, hint: '用 read_conversation_history 的 tool_call_id 读取完整记录；旧页面定位需重新读取快照。' } : {}) }
  // A page can serialize thousands of characters of frame metadata and raw
  // refs before the visible text. Keep whole snapshot lines in the budget.
  if (typeof data?.snapshot === 'string' && data.snapshot.trim()) {
    const flags = Object.fromEntries(['captcha', 'protectedSnapshot', 'snapshotStale', 'busy', 'empty', 'tabChanged', 'dispatched']
      .filter(key => typeof data[key] === 'boolean').map(key => [key, data[key]]))
    const page = { ...header, ...flags, snapshotTruncated: true, snapshot: '' }
    let remaining = max - JSON.stringify(page).length
    const kept: string[] = []
    for (const line of data.snapshot.split('\n')) {
      const cost = JSON.stringify(line).length - 2 + (kept.length ? 2 : 0)
      if (cost > remaining) break
      remaining -= cost
      kept.push(line)
    }
    if (kept.length) return JSON.stringify({ ...page, snapshot: kept.join('\n') })
  }
  return JSON.stringify({ ...header, historyExcerpt: text.slice(0, Math.max(0, max - 512)) })
}
