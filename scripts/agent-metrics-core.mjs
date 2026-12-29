/** 从对话事件里数 eval、语法错，以及挂上监控之后又问了几轮。 */

import { validationHint } from './agent-web/diagnostics.mjs'

// Tool availability depends on the active page and installed repositories.
// A model request, website text or stale static list is not a failure receipt.
export function browserToolSignal(row) {
  if (row?.type !== 'tool_end' || !/^browser_[a-z0-9_]{1,120}$/.test(row.name)) return
  let result = row.result
  if (typeof result === 'string') {
    try { result = JSON.parse(result) } catch { result = null }
  }
  const unavailable = validationHint(row.result) === 'unavailable' ||
    (typeof row.error === 'string' && validationHint('Error: ' + row.error) === 'unavailable')
  const failed = Boolean(unavailable || row.status === 'failed' || row.error || result?.ok === false ||
    result?.error || result?.denied || (row.name.startsWith('browser_site_') && result?.result?.ok === false))
  const outcome = !failed && row.name === 'browser_finish' && result?.ok === true && result?.finished === true &&
    ['done', 'blocked'].includes(result.status) ? result.status : undefined
  return { name: row.name, failed, unavailable, outcome }
}

const toolNames = (row) => {
  const calls = row.toolCalls || row.tool_calls || []
  return (Array.isArray(calls) ? calls : []).map((call) => String(call?.name || call?.function?.name || '')).filter(Boolean)
}

export const createAgentMetrics = () => ({
  evalCalls: 0,
  browserCalls: 0,
  syntaxErrors: 0,
  usedCoursePlan: false,
  watchRounds: [],
  sessions: new Map(),
})

export const noteAgentRow = (metrics, row, source = 'session') => {
  const id = String(row.sessionId || row.session || source)
  const bucket = metrics.sessions.get(id) || { watching: false, watchRounds: 0 }
  if (row.kind === 'model_request') {
    if (bucket.watching) bucket.watchRounds += 1
  }
  const names = toolNames(row)
  if (row.type === 'tool_start') names.push(String(row.name || ''))
  for (const name of names) {
    if (name.startsWith('browser_')) metrics.browserCalls += 1
    if (name === 'browser_eval') metrics.evalCalls += 1
    if (name === 'browser_course_plan') metrics.usedCoursePlan = true
  }
  const blob = JSON.stringify(row.result || row.error || '')
  if (row.type === 'tool_end' && /SyntaxError/.test(blob)) metrics.syntaxErrors += 1
  if (row.kind === 'model_response' || row.type === 'tool_end') {
    if (names.includes('browser_watch') || row.name === 'browser_watch') bucket.watching = true
    if (names.includes('browser_finish') || row.name === 'browser_finish') {
      if (bucket.watching) metrics.watchRounds.push(bucket.watchRounds || 0)
      bucket.watching = false
      bucket.watchRounds = 0
    }
  }
  metrics.sessions.set(id, bucket)
}

export const finishAgentMetrics = (metrics) => {
  const watchRounds = metrics.watchRounds.slice()
  for (const bucket of metrics.sessions.values()) {
    if (bucket.watching) watchRounds.push(bucket.watchRounds || 0)
  }
  const { evalCalls, browserCalls } = metrics
  return {
    evalCalls,
    browserCalls,
    evalShare: browserCalls ? Number((evalCalls / browserCalls).toFixed(3)) : 0,
    syntaxErrors: metrics.syntaxErrors,
    usedCoursePlan: metrics.usedCoursePlan,
    watchRounds,
    maxWatchRounds: watchRounds.length ? Math.max(...watchRounds) : 0,
  }
}

export const countAgentSignals = (rows) => {
  const metrics = createAgentMetrics()
  for (const row of rows) noteAgentRow(metrics, row)
  return finishAgentMetrics(metrics)
}

export const gradeCourseRun = (signals) => {
  const problems = []
  if (signals.missingToolCalls > 0) problems.push('有当前不可用的工具调用')
  if (signals.evalCalls > 2) problems.push('eval 超过 2 次')
  if (signals.syntaxErrors) problems.push('有 SyntaxError')
  // A site package or a direct page read can supply the course list.
  // Keep usedCoursePlan as a diagnostic only, not a required tool sequence.
  if (signals.maxWatchRounds > 3) problems.push('看视频期间轮次超过 3')
  return { ok: problems.length === 0, problems }
}
