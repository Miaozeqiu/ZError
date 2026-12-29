import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImportTaskStep } from '../../src/services/app/importTasks'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { reviewEvidence } from '../../src/services/agent/observationReview'
import { canReviewFinalReply } from '../../src/services/agent/taskCompletion'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { linkDestinations, type PageRef } from '../../src/services/browser/engine/refs'

vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: () => undefined }))

const id = 'notice'
const goal = '只查看周末通知，告诉我发车时间。不要报名。'
const from = 'https://fixture.example/list'
const to = 'https://fixture.example/event/2'
const body = '- heading "通知" [ref=e1]\n- text "发车时间：08:12"'

async function click(patch: Record<string, any> = {}) {
  const link: PageRef = { id: 'e3', role: 'link', name: '周末', locator: { by: 'role', value: 'link', name: '周末' }, ...patch.link }
  const destination = patch.href || to
  if (!patch.unknown) linkDestinations.set(link, destination)
  rememberPageSnap(id, { url: from, refs: [link], title: '', snapshot: '- link "周末" [ref=e3]', navigationStamp: 42, ...patch.before })
  let scope = { url: patch.start || from, revision: 4 }
  let active = id
  const run = newRun('check')
  const controller = createRunController({ run, browserId: () => active, browserReadScope: () => scope,
    checkpoint: async () => {}, changed: () => {}, signal: new AbortController().signal })
  controller.state('running')
  const call = { id: 'open', name: patch.tool || 'browser_click', arguments: JSON.stringify({ ref: 'e3', ...patch.args }) }
  const result = await controller.execute(call, async () => {
    scope = { url: destination, revision: 4, ...patch.scope }
    active = patch.tab || id
    rememberPageSnap(id, { url: destination, title: '', refs: [], snapshot: body, navigationStamp: 67, ...patch.after })
    return JSON.stringify({ ok: true, url: destination, navigated: true, snapshot: body,
      linkNavigation: { call: 'fake', ref: 'e3', browserId: id, at: Date.now(), revealed: true }, ...patch.result })
  })
  controller.dispose()
  return { ...call, kind: 'tool', label: '', status: 'done', startedAt: Date.now(), result } as ImportTaskStep
}
const read = (step: ImportTaskStep): ImportTaskStep => ({ ...step, id: 'observed', name: 'browser_get_page', result: JSON.stringify({
  url: to, snapshot: body, observed_browser_id: id, observation_id: 'observed', observed_at: Date.now(),
}) })

afterEach(() => invalidatePageSnap(id))
describe('只读任务通过同标签的普通链接进入详情', () => {
  it('只认可宿主生成的证据，不授予写入回执或改变完成其他任务的条件', async () => {
    const step = await click({ args: { effect: 'interact', button: 'left', click_count: 1 } })
    const result = JSON.parse(step.result!)
    expect(result.hint).toContain('snapshot 第 2 行')
    expect(result.hint).not.toContain('08:12')
    expect(result.linkNavigation).toEqual({ browserId: id, call: step.id, ref: 'e3', at: expect.any(Number), revealed: true })
    expect(result).not.toHaveProperty('observation_id')
    const evidence = reviewEvidence(goal, [step], id, to)
    expect(evidence).toEqual({ reviewRequested: true, reviewObservationId: step.id })
    expect(canReviewFinalReply({ ...evidence, goalText: goal, steps: [step], todos: [] })).toBe(true)
    expect(reviewEvidence(goal, [step, read(step)], id, to).reviewObservationId).toBe('observed')
    for (const restriction of ['不要点击', '不要跳转', '禁止换页', '请勿打开链接', '不允许点击',
      '只看当前页', '然后提交', '再填写资料', '并帮我预约', '然后报名']) {
      expect(reviewEvidence(goal + restriction, [step], id, to).reviewObservationId).toBeUndefined()
    }
    expect(reviewEvidence(goal, [step], 'other', to).reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goal, [step], id, from).reviewObservationId).toBeUndefined()
    for (const invalid of [{ id: 'other' }, { arguments: '{"ref":"e9"}' }, { status: 'failed' as const },
      { result: JSON.stringify({ ...result, navigated: false }) },
      { result: JSON.stringify({ ...result, linkNavigation: { ...result.linkNavigation, at: Date.now() - 121_000 } }) }]) {
      expect(reviewEvidence(goal, [{ ...step, ...invalid }], id, to).reviewObservationId).toBeUndefined()
    }
  })
  it('仅有标题、嵌套框或截断时需要之后的独立观察', async () => {
    for (const [snapshot, truncated] of [['- heading "详情"', false], ['  - text "嵌套"', false], [body, true]]) {
      const step = await click({ after: { snapshot }, result: { snapshot, snapshotTruncated: truncated } })
      expect(JSON.parse(step.result!).linkNavigation?.revealed).toBe(false)
      expect(JSON.parse(step.result!).hint).toBeUndefined()
      expect(reviewEvidence(goal, [step], id, to).reviewObservationId).toBeUndefined()
      expect(reviewEvidence(goal, [step, read(step)], id, to).reviewObservationId).toBe('observed')
    }
  })
  it.each([
    { unknown: true }, { tool: 'browser_click_text' }, { link: { role: 'button' } }, { link: { name: '立即报名' } },
    { link: { disabled: true } }, { link: { opensTab: true } }, { link: { framePath: '0' } },
    { href: from + '#details' }, { href: from }, { href: 'https://other.example/page' },
    { href: 'https://me@fixture.example/file' }, { href: 'https://fixture.example/logout' }, { href: to + '?action=delete' },
    { start: to }, { before: { navigationStamp: undefined } }, { before: { sensitive: true } },
    { after: { navigationStamp: 42 } }, { after: { navigationStamp: undefined } }, { after: { url: from } },
    { after: { httpStatus: 403 } }, { after: { busy: true } }, { after: { captcha: true } }, { after: { sensitive: true } },
    { tab: 'other' }, { scope: { url: from } }, { scope: { revision: 5 } }, { result: { snapshotStale: true } },
    { result: { navigated: false } }, { result: { challenge: true } }, { result: { dispatched: false } },
    { result: { snapshot: 'unrelated' } }, { result: { resultUncertain: true } }, { result: { url: from } },
    { args: { effect: 'submit' } }, { args: { button: 'right' } }, { args: { click_count: 2 } }, { args: { selector: 'a' } },
  ])('不接受错误目标、动作、陈旧页面和调用方提供的导航声明 %#', async patch => {
    const step = await click(patch)
    expect(JSON.parse(step.result!)).not.toHaveProperty('linkNavigation')
    expect(reviewEvidence(goal, [step, read(step)], id, to).reviewObservationId).toBeUndefined()
  })
})
