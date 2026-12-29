import { selectedObservation } from './browserEvidence'
import { toolReceipt } from '../agent/core/receipt'

function pageFlags(value: Record<string, any> | undefined) {
  if (!value) return {}
  const flags = Object.fromEntries(['captcha', 'protectedSnapshot', 'sensitive', 'snapshotStale', 'busy', 'empty',
    'loading', 'tabChanged', 'dispatched', 'partial', 'framesCapped'].filter(key => typeof value[key] === 'boolean')
    .map(key => [key, value[key]]))
  if (value.snapshotError) flags.snapshotError = true
  if (Number.isInteger(value.httpStatus)) flags.httpStatus = value.httpStatus
  if (typeof value.browser_id === 'string') flags.browser_id = value.browser_id
  const popup = value.popupNavigation
  if (value.tabChanged && popup && [popup.from, popup.to, popup.call].every(id => typeof id === 'string' && id)) {
    flags.popupNavigation = { from: popup.from, to: popup.to, call: popup.call }
  }
  return flags
}

function wholeLines(snapshot: string, remaining: number) {
  const kept: string[] = []
  for (const line of snapshot.split('\n')) {
    const cost = JSON.stringify(line).length - 2 + (kept.length ? 2 : 0)
    if (cost > remaining) break
    remaining -= cost
    kept.push(line)
  }
  return kept.join('\n')
}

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
  if (data?.recovery?.code === 'no_progress' && typeof data.recovery.hint === 'string') {
    retained.recovery = { code: 'no_progress', hint: data.recovery.hint.slice(0, 200) }
  }
  for (const key of ['error', 'reason', 'summary', 'url', 'title']) {
    const value = typeof retained[key] === 'object' ? JSON.stringify(retained[key]) : retained[key]
    if (typeof value === 'string') retained[key] = value.length > 800 ? value.slice(0, 800) + '…' : value
  }
  if (Array.isArray(retained.pendingOperations)) retained.pendingOperations = retained.pendingOperations.slice(-80).map((item: any) => ({ id: item?.id, tool: item?.tool, browserId: item?.browserId }))
  const header = { ...retained, ...toolReceipt(data), ...pageFlags(data), truncated: true, originalChars: text.length,
    ...(reference ? { history_ref: reference, hint: '用 read_conversation_history 的 tool_call_id 读取完整记录；旧页面定位需重新读取快照。' } : {}) }
  // A clipped result may still drive validation or a follow-up action. Carry
  // identity and restrictions before spending any space on displayed text.
  const view = selectedObservation(data)
  if (view && view !== data) {
    const selectedPage = { ...toolReceipt(view), ...pageFlags(view), snapshotTruncated: true, snapshot: '' }
    if (typeof view.url === 'string' && view.url.length <= 800) Object.assign(selectedPage, { url: view.url })
    const page = { ...header, selectedPage }
    if (typeof view.snapshot === 'string' && JSON.stringify(page).length <= max) {
      selectedPage.snapshot = wholeLines(view.snapshot, max - JSON.stringify(page).length)
      return JSON.stringify(page)
    }
  }
  // A detached or mismatched child is never a fallback excerpt from the old tab.
  if (data?.tabChanged || data?.selectedPage) return JSON.stringify(header)
  if (typeof data?.snapshot === 'string' && data.snapshot.trim()) {
    const page = { ...header, snapshotTruncated: true, snapshot: '' }
    page.snapshot = wholeLines(data.snapshot, max - JSON.stringify(page).length)
    return JSON.stringify(page)
  }
  if (Array.isArray(data?.hits) && Number.isSafeInteger(data.matchCount)) {
    const page = { ...header, matchCount: data.matchCount, hits: [] as object[] }
    if (Number.isSafeInteger(data.nextOffset)) Object.assign(page, { nextOffset: data.nextOffset })
    if (Number.isSafeInteger(data.rowCount) && typeof data.lastRow === 'string' && data.lastRow.length <= 120) {
      const rows = { rowCount: data.rowCount, lastRow: data.lastRow }
      if (JSON.stringify({ ...page, ...rows }).length <= max) Object.assign(page, rows)
    }
    const last = data.lastMatch
    if (last?.text && Number.isSafeInteger(last.line)) {
      const lastMatch = { line: last.line, text: last.text }
      if (JSON.stringify({ ...page, lastMatch }).length <= max) Object.assign(page, { lastMatch })
    }
    let remaining = max - JSON.stringify(page).length
    for (const hit of data.hits) {
      if (typeof hit?.text !== 'string' || !Number.isSafeInteger(hit.line)) continue
      const row = { line: hit.line, text: hit.text, ...(hit.ref ? { ref: hit.ref } : {}) }
      const cost = JSON.stringify(row).length + (page.hits.length ? 1 : 0)
      if (cost > remaining) break
      remaining -= cost
      page.hits.push(row)
    }
    return JSON.stringify(page)
  }
  return JSON.stringify({ ...header, historyExcerpt: text.slice(0, Math.max(0, max - 512)) })
}
