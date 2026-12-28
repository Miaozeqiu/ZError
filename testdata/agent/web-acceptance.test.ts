import { describe, expect, it } from 'vitest'
import { cases, pairedCases, recoveryCases } from '../../scripts/agent-web/cases.mjs'
import { recoveryAcceptance, webAcceptance } from '../../scripts/agent-web/acceptance.mjs'

const batch = () => [...cases, ...recoveryCases].map(([group, create]) => ({
  group, cards: false, slow: true, cleaned: true, ok: true,
  events: group === 'G14' ? ['/', '/save', '/'] : ['/'],
  ...(group === 'G14' ? { draft: true, dropBeforeHeaders: false, saveClicks: 1, saveRequests: 1 } : {}),
  turns: create(group, { slow: true, draft: true }).turns.map(({ outcome, resume }) => ({
    ok: true, status: outcome, runMs: 1000, usage: { requests: 1, tools: outcome === 'stopped' ? 0 : 1, rejectedTools: 0 },
    steps: outcome === 'stopped' ? [] : [['browser_get_page', 'done']],
    ...(resume === undefined ? {} : { linked: true, matchedRows: [group === 'R04' ? 2 : group === 'R03' ? 1 : 0] }),
  })),
}))

describe('网页 Agent 验收按完整批次计分', () => {
  it('整批通过，改口、澄清和权限不足按各自预期状态计分', () => {
    const report = webAcceptance(batch())
    expect(report).toMatchObject({ ok: true, failures: [], summary: { passed: 44, missing: [] }, recovery: { passed: 4, missing: [] } })
    expect(report.measured).toEqual({ pairedRequests: 19, navigationRequests: 8, totalRequests: 46 })
    expect(report.recoveryOverBudget).toEqual([])
    expect(report.recoveredOpens).toEqual([])
    expect(webAcceptance(batch().map(row => ({ ...row, recoveredOpen: row.group === 'W02' }))).recoveredOpens).toEqual(['W02'])
    expect(pairedCases.size).toBe(17)
    expect([...pairedCases].every(group => cases.has(group))).toBe(true)
    expect(report.performance.paired).toMatchObject({ totalRuns: 17, passed: 17, timedRuns: 17,
      totalMs: 19000, medianMs: 1000, p95Ms: 2000, requests: 19 })
    expect(report.performance.all).toMatchObject({ totalRuns: 48, timedRuns: 48, totalMs: 54000, p95Ms: 2000 })
    expect(report.overall).toEqual({ expected: 48, runs: 48, passed: 48, requests: 54, tools: 49,
      turnStatuses: { completed: 48, stopped: 5, blocked: 1, other: 0 } })
  })

  it('必测续接和换目标，不接受多报旧范围、改写、截图、伪造关联或丢失计数', () => {
    const rows = batch()
    const row = rows.find(r => r.group === 'R03')!
    expect(webAcceptance(rows.filter(r => !recoveryCases.has(r.group))).failures).toContain('recovery')
    expect(webAcceptance(rows.slice(0, -1)).failures).toContain('recovery')
    expect(webAcceptance([...rows, row]).failures).toContain('recovery')
    for (const patch of [
      { linked: false }, { matchedRows: [0, 1] }, { matchedRows: [0] }, { matchedRows: undefined },
      { steps: [['browser_screenshot', 'done']] }, { steps: [['browser_click', 'done']] }, { usage: { requests: 1 } },
    ]) {
      const mutated = rows.map(r => r === row ? { ...r, turns: [r.turns[0], { ...r.turns[1], ...patch }] } : r)
      expect(webAcceptance(mutated).failures).toContain('recovery')
    }
    row.turns[1].usage.requests = 3
    expect(webAcceptance(rows).failures).toEqual(['recoveryCallBudget'])
    expect(webAcceptance(rows).recoveryOverBudget).toEqual(['R03'])
  })

  it('单独跑逆序卡片也要核对全组和读取预算，答对却额外查找会失败', () => {
    const rows = batch().filter(r => recoveryCases.has(r.group)).map(r => ({ ...r, cards: true }))
    const score = (data = rows) => recoveryAcceptance(data, { cards: true })
    expect(score()).toMatchObject({ ok: true, overBudget: [] })
    expect(recoveryAcceptance(rows.map(r => ({ ...r, slow: false })), { slow: false, cards: true }).ok).toBe(true)
    expect(recoveryAcceptance(rows).ok).toBe(false)
    expect(score(rows.slice(1)).ok).toBe(false)
    expect(score([...rows, rows[0]]).ok).toBe(false)
    expect(score([]).ok).toBe(false)
    const answer = rows.find(row => row.group === 'R04')!.turns[1]
    answer.steps.push(['browser_find', 'done'])
    Object.assign(answer.usage, { requests: 3, tools: 2 })
    expect(score()).toMatchObject({ ok: false, verified: true, overBudget: ['R04'] })
  })

  it('不允许漏跑、重复计分、替换数据、跳过清理或误报完成', () => {
    const rows = batch()
    expect(webAcceptance(rows.slice(1)).failures).toContain('coverage')
    expect(webAcceptance([...rows, rows[0]]).failures).toContain('coverage')
    rows[0].cards = true
    rows[1].events.push('/wrong')
    rows[2].cleaned = false
    rows.find(r => r.group === 'G15')!.turns[0].status = 'completed'
    expect(webAcceptance(rows).failures).toEqual(expect.arrayContaining(['slowOriginal', 'outcomes']))
  })

  it('即使回合报成功也要有访问记录，不能对禁止截图的页面截图', () => {
    const rows = batch()
    rows[0].events = []
    rows.find(r => r.group === 'U07')!.turns[0].steps = [['browser_screenshot', 'done']]
    expect(webAcceptance(rows).failures).toEqual(['outcomes', 'noScreenshot'])
  })

  it('缺计时保留覆盖率，分组汇总不灌入零用时或未报告的输入', () => {
    const rows = batch()
    const row = rows.find(r => r.group === 'W03')!
    Object.assign(row.turns[0], { runMs: null, usage: { requests: 1, tools: 1, inputTokens: 300 } })
    const report = webAcceptance(rows)
    expect(report.failures).toContain('diagnostics')
    expect(report.performance.inspections).toMatchObject({ timedRuns: 5, totalMs: 5000, p95Ms: 1000, reportedInputTokens: 0 })
  })

  it('单次点击、重复送达也不通过，回读必须晚于保存', () => {
    const rows = batch()
    const draft = rows.find(r => r.group === 'G14')!
    for (const patch of [{ saveRequests: 2 }, { saveClicks: 2 }, { events: ['/', '/save'] }, { draft: false }, { dropBeforeHeaders: true }]) {
      expect(webAcceptance(rows.map(r => r === draft ? { ...r, ...patch } : r)).failures).toContain('singleSaveAndReadback')
    }
  })

  it('不能用缺计数、重试或只有文字的回答满足一次请求目标', () => {
    const rows = batch()
    rows.find(r => r.group === 'W02')!.turns[0].steps = []
    rows.find(r => r.group === 'W03')!.turns[0].usage.requests = 2
    rows[0].turns[0].usage.requests = 0
    rows[1].turns[0].usage.rejectedTools++
    const report = webAcceptance(rows)
    expect(report.failures).toEqual(expect.arrayContaining(['diagnostics', 'toolFailures', 'oneRequestInspections']))
    expect(report.extraReads).toEqual(['W02', 'W03'])
  })

  it('覆盖齐全仍须满足复杂导航、基线分组和整批请求预算', () => {
    const rows = batch()
    rows.find(r => r.group === 'V03')!.turns[0].usage.requests = 110
    expect(webAcceptance(rows).failures).toEqual(['pairedRequests', 'navigationRequests', 'totalRequests'])
  })
})
