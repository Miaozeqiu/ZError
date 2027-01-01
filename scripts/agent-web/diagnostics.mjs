const reasons = new Set([
  'not_found', 'hidden', 'covered', 'disabled', 'readonly', 'unstable', 'ambiguous',
  'timeout', 'invalid', 'stale', 'denied', 'permission_denied', 'verification_required',
])
const failures = new Set([
  'cancelled', 'credentials', 'credit', 'rate_limit', 'network', 'service_error', 'stale_target', 'loading',
  'budget', 'unknown',
])
const recoveries = new Set([...failures, 'no_progress', 'repeated_observation'])
const counters = [
  'requests', 'inputTokens', 'outputTokens', 'reportedRequests', 'reportedInputTokens',
  'modelMs', 'toolMs', 'userWaitMs', 'videoWaitMs', 'tools', 'hostCommands', 'rejectedTools',
  'repeatedReads', 'repeatedObservations', 'failures', 'noProgress', 'compactions',
  'contextBefore', 'contextAfter', 'actionCheckpoints', 'actionCheckpointMs',
]

// The CLI shows up to 20 steps with at most 4000 characters of each receipt.
// Never guess the rest of a clipped receipt or keep an error, hint, ID or page.
function receipt(text) {
  if (typeof text === 'string') {
    try {
      const value = JSON.parse(text)
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch { /* Truncated or plain text. */ }
  }
  return {}
}

export function describeApproval(state) {
  if (!state.awaitingApproval || !['agreement', 'submit', 'write_skill', 'delete_folder', 'delete_subject'].includes(state.approvalKind)) return {}
  const result = { approvalKind: state.approvalKind }
  if (state.approvalKind === 'submit' && ['declared', 'target', 'both'].includes(state.submissionTrigger)) {
    result.submissionTrigger = state.submissionTrigger
  }
  return result
}

// The runner returns argument validation errors as text. Only recognize
// complete host messages. Keep user values, schema keys and URLs out of logs.
export function validationHint(result) {
  if (typeof result !== 'string' || !result.startsWith('Error: ')) return
  if (result === 'Error: 当前页面、会话或权限下无此工具，请使用最新工具列表。') return 'unavailable'
  const end = result.indexOf('。本次工具调用未执行。请按本工具的参数定义修正后再调用。')
  if (end < 0) return
  const issue = result.slice('Error: '.length, end)
  if (issue === '工具参数不是合法 JSON' || issue === '工具参数不是合法 JSON 对象') return 'invalid_json'
  if (!/^参数[. ]/.test(issue)) return
  if (issue.endsWith(' 缺失')) return 'missing_field'
  if (/ 不在允许值中(?:，可选 \[.*\])?$/.test(issue)) return 'invalid_choice'
  if (issue.endsWith(' 未声明')) return 'undeclared_field'
  if (/ 必须是(?:对象|数组|字符串|布尔值|有效数字| null)$/.test(issue)) return 'invalid_type'
}

export function describeTurn(message) {
  const counts = message.run?.usage || {}
  const usage = Object.fromEntries(counters.filter(k => Number.isFinite(counts[k])).map(k => [k, counts[k]]))
  const diagnostics = []
  const steps = (message.steps || []).map(({ name, status, result }, index) => {
    const r = receipt(result)
    const recovery = r.recovery?.code
    const action = name === 'browser_click' || name === 'browser_click_text'
    const snapshotRetry = name === 'browser_get_page' && ['queue', 'evaluation'].includes(r.snapshotRetry) ? r.snapshotRetry : undefined
    if (snapshotRetry || action || status === 'failed' || status === 'running' || r.resultUncertain === true || recoveries.has(recovery)) {
      const detail = { step: index + 1 }
      if (snapshotRetry) detail.snapshotRetry = snapshotRetry
      if ((name === 'browser_get_page' || name === 'browser_find') && ['queue', 'evaluation'].includes(r.snapshotTimeout)) {
        detail.snapshotTimeout = r.snapshotTimeout
      }
      if (status === 'failed' && usage.rejectedTools > 0) {
        const hint = validationHint(result)
        if (hint) detail.validationHint = hint
      }
      if (reasons.has(r.reason)) detail.reason = r.reason
      else if (status === 'failed') detail.reason = 'unknown'
      if (recoveries.has(recovery)) detail.recovery = recovery
      if (action || status !== 'done' || r.resultUncertain === true) {
        detail.dispatch = r.dispatched === true || r.clickDispatched === true ? 'sent'
          : r.dispatched === false || r.clickDispatched === false ? 'not_sent' : 'unknown'
      }
      for (const key of ['domChanged', 'navigated', 'snapshotStale', 'busyCleared', 'resultUncertain']) {
        if (typeof r[key] === 'boolean') detail[key] = r[key]
      }
      diagnostics.push(detail)
    }
    return [name, status]
  })
  const failure = message.run?.failure
  return { usage, steps, diagnostics, ...(failures.has(failure) ? { failure } : {}) }
}
