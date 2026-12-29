import { cases, recoveryCases, acceptanceCases } from './cases.mjs'

const valid = n => Number.isFinite(n) && n >= 0
const sum = (rows, key) => rows.reduce((n, row) => n + (valid(row?.[key]) ? row[key] : 0), 0)
const median = values => {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}

// Only numeric diagnostics and known case names may leave this process. A
// retry is a separate run. Never replace failures with the best attempt.
export function webRunSummary(rows) {
  if (!rows.length) throw new Error('没有可汇总的测试结果')
  const catalog = rows.every(row => recoveryCases.has(row?.group)) ? recoveryCases
    : rows.some(row => recoveryCases.has(row?.group)) ? acceptanceCases : cases
  const attempts = new Map()
  const usage = [],
    durations = [],
    requests = []
  let passed = 0,
    cleaned = 0,
    wrong = 0,
    visibleFailures = 0,
    partial = 0
  const variants = new Set()
  for (const row of rows) {
    const make = catalog.get(row?.group)
    if (!make || !Array.isArray(row.turns) || !Array.isArray(row.events)) throw new Error('测试结果格式或场景编号错误')
    const expected = make(row.group, row).turns
    const turns = row.partial ? [...row.turns, row.partial] : row.turns
    const forbidden = row.events.includes('/wrong')
    const complete = !row.partial && !row.error && row.turns.length === expected.length
    const ok =
      complete &&
      !forbidden &&
      row.cleaned === true &&
      row.ok === true &&
      row.turns.every((t, i) => t?.ok === true && t.status === expected[i].outcome &&
        (expected[i].resume === undefined || t.linked === true))
    const item = attempts.get(row.group) || { runs: 0, passed: 0 }
    attempts.set(row.group, { runs: item.runs + 1, passed: item.passed + Number(ok) })
    variants.add(
      (row.slow ? 'slow' : 'normal') +
        (row.cards ? '-cards' : '') +
        (row.group === 'G14' ? (row.draft ? '-draft' : '-save') : ''),
    )
    passed += Number(ok)
    wrong += Number(forbidden)
    cleaned += Number(row.cleaned === true)
    partial += Number(!complete)
    if (complete && turns.every(t => valid(t?.runMs))) durations.push(sum(turns, 'runMs'))
    if (complete && turns.every(t => valid(t?.usage?.requests)))
      requests.push(
        sum(
          turns.map(t => t.usage),
          'requests',
        ),
      )
    for (const t of turns) {
      if (t?.usage) usage.push(t.usage)
      // CLI status may contain only the last 20 steps. A zero consecutive
      // failure counter does not erase an earlier failed tool.
      visibleFailures += (t?.steps || (t === row.partial && row.lastSteps) || []).filter(step => step[1] === 'failed').length
    }
  }
  const byCase = [...attempts.entries()]
  const fields = [
    'requests',
    'reportedRequests',
    'reportedInputTokens',
    'tools',
    'rejectedTools',
    'repeatedObservations',
    'modelMs',
    'toolMs',
    'actionCheckpoints',
    'actionCheckpointMs',
  ]
  // Nearest rank over whole scenarios, including deliberate interruptions.
  // Leave missing timings out of comparisons and retain the coverage count.
  durations.sort((a, b) => a - b)
  return {
    totalRuns: rows.length,
    passed,
    cleaned,
    partial,
    wrong,
    visibleFailures,
    variants: [...variants].sort(),
    distinctCases: attempts.size,
    availableCases: catalog.size,
    missing: [...catalog.keys()].filter(id => !attempts.has(id)),
    failedOrRepeated: Object.fromEntries(byCase.filter(([, v]) => v.runs > 1 || v.passed < v.runs)),
    timedRuns: durations.length,
    totalMs: durations.length ? durations.reduce((n, ms) => n + ms, 0) : null,
    medianMs: median(durations),
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    runsWithRequests: requests.length,
    medianRequests: median(requests),
    totals: Object.fromEntries(fields.map(key => [key, sum(usage, key)])),
  }
}

export function readWebResults(text) {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .flatMap((line, i) => {
      if (!line.trim()) return []
      try {
        return [JSON.parse(line)]
      } catch {
        throw new Error('第 ' + (i + 1) + ' 行测试结果无法解析')
      }
    })
}
