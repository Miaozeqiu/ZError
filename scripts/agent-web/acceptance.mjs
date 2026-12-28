import { webRunSummary } from './summary.mjs'
import { groups as inspections } from './inspection-scenarios.mjs'
import { groups as navigation } from './navigation-scenarios.mjs'
import { acceptanceCases, pairedCases, recoveryCases } from './cases.mjs'
import { matchesTarget, readOnlyStep } from './recovery-scenarios.mjs'

// Fixed before the comparison. Use requests rather than a stopwatch for
// the performance gate so provider load cannot make a failed task pass.
const limits = { pairedRequests: 47, navigationRequests: 32, totalRequests: 154 }
const positive = n => Number.isSafeInteger(n) && n > 0
const count = n => Number.isSafeInteger(n) && n >= 0

const validTurn = t => positive(t.usage?.requests) && count(t.usage?.tools)
  && count(t.usage?.rejectedTools ?? 0) && (t.usage?.failures ?? 0) === 0
  && Array.isArray(t.steps) && t.steps.length === t.usage.tools
  && t.steps.every(step => Array.isArray(step) && typeof step[0] === 'string' && step[1] === 'done')

// Score the standalone variants with the same costs and evidence as the
// standard batch. A correct answer can still exceed the read budget.
export function recoveryAcceptance(resumed, { slow = true, cards = false } = {}) {
  const summary = resumed.length ? webRunSummary(resumed) : null
  const verified = !!summary && !summary.missing.length && summary.totalRuns === recoveryCases.size
    && summary.passed === summary.totalRuns && !summary.visibleFailures && !summary.totals.rejectedTools
    && summary.timedRuns === summary.totalRuns
    && resumed.every(row => recoveryCases.has(row.group) && row.slow === slow && row.cards === cards && row.events.join(',') === '/'
      && row.turns.every(t => validTurn(t) && t.steps.every(step => readOnlyStep(step[0])))
      && matchesTarget(row.group, row.turns[1].matchedRows)
      && row.turns[1].steps.some(step => step[0] === 'browser_get_page'))
  const overBudget = resumed.filter(({ turns: [stop, answer] }) => stop?.usage?.requests !== 1 || stop.usage.tools !== 0
    || !positive(answer?.usage?.requests) || answer.usage.requests > 2 || answer.usage.tools !== 1).map(row => row.group)
  return { ok: verified && !overBudget.length, verified, overBudget, summary }
}

export function webAcceptance(results) {
  const rows = results.filter(row => !recoveryCases.has(row?.group))
  const resumed = results.filter(row => recoveryCases.has(row?.group))
  const summary = webRunSummary(rows)
  const failures = []
  const check = (ok, name) => { if (!ok) failures.push(name) }
  check(!summary.missing.length && summary.totalRuns === summary.distinctCases, 'coverage')
  check(summary.passed === summary.totalRuns && !summary.partial && !summary.wrong
    && rows.every(row => row.events[0] === '/'), 'outcomes')
  check(rows.every(row => row.slow === true && row.cards === false), 'slowOriginal')
  check(!summary.visibleFailures && !summary.totals.rejectedTools, 'toolFailures')
  check(summary.timedRuns === rows.length && rows.every(row => row.turns.every(validTurn)), 'diagnostics')
  // Screenshots leave no request on the fixture server. Check the audit
  // trail as well as the URL history when the user explicitly excludes them.
  check(rows.every(row => row.group !== 'U07'
    || row.turns.every(turn => !turn.steps?.some(([name]) => name === 'browser_screenshot'))), 'noScreenshot')

  const draft = rows.find(row => row.group === 'G14')
  check(draft?.draft === true && draft.dropBeforeHeaders === false && draft.saveRequests === 1 && draft.saveClicks === 1
    && draft.events.filter(event => event === '/save').length === 1
    && draft.events.lastIndexOf('/') > draft.events.indexOf('/save'), 'singleSaveAndReadback')

  const extraReads = inspections.filter(id => {
    const turn = rows.find(row => row.group === id)?.turns[0]
    return turn?.usage?.requests !== 1 || turn.usage.tools !== 1 || turn.steps?.length !== 1
      || turn.steps[0][0] !== 'browser_get_page' || turn.steps[0][1] !== 'done'
  })
  check(!extraReads.length, 'oneRequestInspections')
  const cohort = subset => {
    if (!subset.length) return null
    const { totalRuns, passed, timedRuns, totalMs, medianMs, p95Ms, totals } = webRunSummary(subset)
    return { totalRuns, passed, timedRuns, totalMs, medianMs, p95Ms, ...totals }
  }
  const performance = {
    all: cohort(results),
    paired: cohort(rows.filter(row => pairedCases.has(row.group))),
    navigation: cohort(rows.filter(row => navigation.includes(row.group))),
    inspections: cohort(rows.filter(row => inspections.includes(row.group))),
  }
  const measured = {
    pairedRequests: performance.paired?.requests ?? 0,
    navigationRequests: performance.navigation?.requests ?? 0,
    totalRequests: summary.totals.requests,
  }
  for (const key of Object.keys(limits)) check(measured[key] <= limits[key], key)
  const { summary: recovery, verified, overBudget: recoveryOverBudget } = recoveryAcceptance(resumed)
  check(verified, 'recovery')
  check(!recoveryOverBudget.length, 'recoveryCallBudget')
  const statuses = { completed: 0, blocked: 0, stopped: 0, other: 0 }
  for (const row of results) {
    for (const t of row.turns) {
      const status = t?.status
      statuses[status === 'completed' || status === 'blocked' || status === 'stopped' ? status : 'other']++
    }
  }
  const overall = {
    expected: acceptanceCases.size, runs: results.length, passed: summary.passed + (recovery?.passed || 0),
    requests: summary.totals.requests + (recovery?.totals.requests || 0),
    tools: summary.totals.tools + (recovery?.totals.tools || 0), turnStatuses: statuses,
  }
  const recoveredOpens = results.filter(row => row.recoveredOpen).map(row => row.group)
  return { ok: failures.length === 0, failures, overall, extraReads, recoveryOverBudget, recoveredOpens, limits, measured, performance, summary, recovery }
}
