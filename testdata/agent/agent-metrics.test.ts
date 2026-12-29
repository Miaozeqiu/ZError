import { describe, expect, it } from 'vitest'
import { readWebResults, webRunSummary } from '../../scripts/agent-web/summary.mjs'
import { browserToolSignal, countAgentSignals, gradeCourseRun } from '../../scripts/agent-metrics-core.mjs'

describe('agent metrics', () => {
  it('工具是否不可用只看宿主回执，不按固定名单或页面文字判定', () => {
    const missing = '当前页面、会话或权限下无此工具，请使用最新工具列表。'
    const name = 'browser_site_example__catalog'
    expect(browserToolSignal({ kind: 'model_response', toolCalls: [{ name }] })).toBeUndefined()
    const end = { type: 'tool_end', name }
    for (const tool of [name, 'browser_select_option', 'browser_verify_operation']) {
      expect(
        browserToolSignal({ ...end, name: tool, result: JSON.stringify({ ok: true, snapshot: 'Error: ' + missing }) }),
      ).toMatchObject({ failed: false, unavailable: false })
    }
    expect(browserToolSignal({ ...end, error: missing })).toMatchObject({ failed: true, unavailable: true })
    expect(browserToolSignal({ ...end, result: 'Error: ' + missing })).toMatchObject({ failed: true, unavailable: true })
    expect(browserToolSignal({ ...end, result: { ok: false, error: '加载失败' } })).toMatchObject({
      failed: true,
      unavailable: false,
    })
    expect(browserToolSignal({ ...end, result: { status: 'done' } })?.outcome).toBeUndefined()
    expect(
      browserToolSignal({ ...end, name: 'browser_finish', result: { ok: true, finished: true, status: 'blocked' } })
        ?.outcome,
    ).toBe('blocked')
    expect(gradeCourseRun(countAgentSignals([{ type: 'tool_start', name }])).ok).toBe(true)
  })

  it('按场景计时，保留重复运行、停止回合、历史失败和真实用量覆盖率', () => {
    const turn = {
      status: 'completed',
      ok: true,
      runMs: 600,
      steps: [['browser_click', 'failed']],
      usage: { failures: 0, requests: 2, tools: 1, reportedRequests: 2, reportedInputTokens: 300 },
    }
    const row = { group: 'G01', slow: true, ok: true, cleaned: true, turns: [turn], events: ['/'] }
    const stopped = { ...turn, status: 'stopped', steps: [], runMs: 400, usage: { requests: 1 } }
    const data = [
      row,
      { ...row, group: 'G16', turns: [stopped, turn] },
      { ...row, turns: [], partial: turn, error: '不要回显原文' },
    ]
    const report = webRunSummary(readWebResults('\ufeff' + data.map(t => JSON.stringify(t)).join('\r\n')))
    expect(report).toMatchObject({
      totalRuns: 3,
      passed: 2,
      partial: 1,
      availableCases: 44,
      distinctCases: 2,
      failedOrRepeated: { G01: { runs: 2, passed: 1 } },
      medianMs: 800,
      timedRuns: 2,
      medianRequests: 2.5,
      visibleFailures: 3,
      totals: { requests: 7, reportedRequests: 6, reportedInputTokens: 900 },
    })
    expect(report.missing).toHaveLength(42)
    expect(JSON.stringify(report)).not.toContain('不要回显原文')
    expect(() => readWebResults('不可解析')).toThrow('第 1 行')
    expect(() => webRunSummary([])).toThrow()
  })

  it('即使填入 ok 也不能掩盖越界访问、清理失败、缺少的回合或错误终态', () => {
    const row = { group: 'G01', ok: true, cleaned: true, turns: [{ status: 'completed', ok: true }], events: ['/'] }
    const report = webRunSummary([
      { ...row, events: ['/wrong'] },
      { ...row, cleaned: false },
      { ...row, group: 'G07' },
      { ...row, group: 'G15' },
    ])
    expect(report).toMatchObject({ totalRuns: 4, passed: 0, wrong: 1, cleaned: 3, medianMs: null })
  })

  it('统计 eval 占比、语法错，以及监控期间的轮次', () => {
    const rows = [
      { sessionId: 's', kind: 'model_request' },
      { sessionId: 's', kind: 'model_response', toolCalls: [{ name: 'browser_course_plan' }] },
      { sessionId: 's', kind: 'model_request' },
      { sessionId: 's', kind: 'model_response', toolCalls: [{ name: 'browser_watch' }] },
      { sessionId: 's', kind: 'model_request' },
      { sessionId: 's', kind: 'model_request' },
      { sessionId: 's', type: 'tool_start', name: 'browser_eval' },
      { sessionId: 's', type: 'tool_end', name: 'browser_eval', result: { error: 'SyntaxError: Unexpected token' } },
      { sessionId: 's', kind: 'model_response', toolCalls: [{ name: 'browser_finish' }] },
    ]
    const signals = countAgentSignals(rows)
    expect(signals.evalCalls).toBe(1)
    expect(signals.syntaxErrors).toBe(1)
    expect(signals.usedCoursePlan).toBe(true)
    expect(signals.maxWatchRounds).toBe(2)
    expect(signals.evalShare).toBeGreaterThan(0)
    expect(gradeCourseRun(signals).ok).toBe(false)
    expect(
      gradeCourseRun({
        evalCalls: 1,
        syntaxErrors: 0,
        usedCoursePlan: true,
        maxWatchRounds: 2,
      }).ok,
    ).toBe(true)
  })
})
