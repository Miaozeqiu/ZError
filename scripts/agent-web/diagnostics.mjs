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

export function describeTurn(message) {
  const counts = message.run?.usage || {}
  const usage = Object.fromEntries(counters.filter(k => Number.isFinite(counts[k])).map(k => [k, counts[k]]))
  const diagnostics = []
  const steps = (message.steps || []).map(({ name, status, result }, index) => {
    const r = receipt(result)
    const recovery = r.recovery?.code
    const action = name === 'browser_click' || name === 'browser_click_text'
    if (action || status === 'failed' || status === 'running' || r.resultUncertain === true || recoveries.has(recovery)) {
      const detail = { step: index + 1 }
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
