import { describe, expect, it, vi } from 'vitest'
import { canReviewFinalReply, createTaskCompletionCheck, currentTaskFinish } from '../../src/services/agent/taskCompletion'
import { collectFinishEvidence, judgeFinish } from '../../src/services/agent/finishGate'
import type { ImportTaskStep } from '../../src/services/app/importTasks'
import { toolReceipt } from '../../src/services/agent/core/receipt'

vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => 'https://example.org/list' }))
vi.mock('../../src/services/platform/panelAccess', () => ({ videoWatchFor: () => null }))
vi.mock('../../src/services/agent/browserLoop', () => ({ classifyBrowserPage: () => 'unknown' }))
vi.mock('../../src/services/browser/coursePlan', () => ({ coursePlanFor: () => undefined }))
vi.mock('../../src/services/agent/websiteRepository', () => ({
  installedWebsiteRuntimeTool: (name: string) => name === 'browser_site_demo__list'
    ? { siteId: 'demo', revision: 'v1', runtime: { bundle: { sha256: 'abc' } } } : undefined,
}))

const step = (id: string, name: string, result: object): ImportTaskStep => ({
  id, kind: 'tool', label: name, status: 'done', name, startedAt: 1,
  result: JSON.stringify(result), receipt: toolReceipt(result),
})
const read = (patch: object = {}) => step('read', 'browser_site_demo__list', {
  ok: true, read_only: true, observed: true, observed_at: Date.now(), observed_browser_id: 'tab', observation_id: 'read',
  repository: { id: 'demo', revision: 'v1', sha256: 'abc' }, result: { items: [1, 2] }, ...patch,
})
const goalText = '只查看网页上的作业清单，不要提交'
const inspect = async (steps: ImportTaskStep[]) => {
  const evidence = await collectFinishEvidence('tab', 'chat', { steps, goalText })
  return { ...evidence, browserId: 'tab', goalText, steps, todos: [] }
}
const done = step('end', 'browser_finish', { ok: true, finished: true, status: 'done' })

describe('显式收尾、宿主代收尾和直接回答共享验收依据', () => {
  it('当前标签的只读适配包已返回新证据，直接回答即可，无需另一次收尾', async () => {
    const state = await inspect([read()])
    expect(state.reviewObservationId).toBe('read')
    expect(judgeFinish('done', '共两项。', state).ok).toBe(true)
    expect(canReviewFinalReply(state)).toBe(false)
    const check = createTaskCompletionCheck(() => state)
    expect(check.beforeComplete(0)).toBeUndefined()
    expect(check.outcome).toBe('completed')
  })

  it.each([
    { observed_browser_id: 'other' }, { observed_at: 1 }, { observation_id: 'wrong' },
    { read_only: false }, { observed: false }, { repository: { id: 'demo', revision: 'v2', sha256: 'abc' } },
    { result: { challenge: true, loggedIn: false } }, { result: { noProgress: true } },
    { loading: true }, { requiresRefresh: true }, { snapshotError: true }, { pendingOperations: [{}] },
    { result: { pageLoadTimedOut: true } }, { result: { status: 'pending' } }, { result: { watching: true } },
    { result: { loading: true } }, { pageLoadTimedOut: true }, { status: 'pending' }, { watching: true },
    { result: { challenge: true } }, { result: { loginRequired: true } }, { result: { ok: false } },
  ])('失效、错站、写入或未确认的凭据不能证明只读任务完成 — %j', async patch => {
    const state = await inspect([read(patch)])
    expect(judgeFinish('done', '共两项。', state).ok).toBe(false)
    expect(canReviewFinalReply(state)).toBe(false)
    expect(currentTaskFinish({ ...state, steps: [...state.steps, done] })).toBeUndefined()
    const check = createTaskCompletionCheck(() => state)
    expect(check.beforeComplete(4)).toBeUndefined()
    expect(check.outcome).toMatch(/blocked|incomplete/)
  })

  it('任务本身的待办状态可以查询，未完成的读取不能代替结果，刷新后允许恢复', async () => {
    const pending = read({ result: { status: 'pending' } })
    const fresh = step('new', 'browser_site_demo__list', {
      ...JSON.parse(read().result!), observation_id: 'new', result: { complete: false, items: [{ status: 'pending' }] },
    })
    const state = await inspect([pending, fresh])
    expect(state.reviewObservationId).toBe('new')
    expect(judgeFinish('done', '所有任务已完成。', state).ok).toBe(false)
    expect(judgeFinish('done', '有一项未完成。', { ...state, reportOnly: true }).ok).toBe(true)
    expect(currentTaskFinish({ ...state, steps: [...state.steps, done] })).toBeUndefined()
    const report = step('report', 'browser_finish', { ok: true, status: 'done', finished: true, report_only: true })
    expect(currentTaskFinish({ ...state, steps: [...state.steps, report] })).toBe('done')
    const update = await inspect([fresh, pending])
    expect(judgeFinish('done', '有一项未完成。', { ...update, reportOnly: true }).ok).toBe(false)
    expect(update.reviewObservationId).toBeUndefined()
    expect(canReviewFinalReply(update)).toBe(false)
  })

  it.each([{ watching: true }, { playing: true }, { planTotal: 2, planComplete: false }])(
    '监控和计划尚未收尾时不能走只读捷径 — %j', async active => {
      const state = { ...await inspect([read()]), ...active }
      expect(judgeFinish('done', '已完成', state).ok).toBe(false)
      expect(currentTaskFinish({ ...state, steps: [...state.steps, done] })).toBeUndefined()
      const check = createTaskCompletionCheck(() => state)
      expect(check.beforeComplete(2)).toBeUndefined()
      expect(check.outcome).toBe('incomplete')
    },
  )

  it('不同意协议后显式 done 和自然语言均不能报成功', async () => {
    const steps = [step('denied', 'browser_click', { ok: false, reason: 'agreement_declined' })]
    const state = { ...await collectFinishEvidence('tab', 'chat', { steps }), steps, todos: [] }
    expect(judgeFinish('done', '已经完成', state).ok).toBe(false)
    expect(judgeFinish('blocked', '用户已拒绝协议', state).ok).toBe(true)
    const check = createTaskCompletionCheck(() => state)
    expect(check.beforeComplete(3)).toBeUndefined()
    expect(check.outcome).toBe('blocked')
  })
})
