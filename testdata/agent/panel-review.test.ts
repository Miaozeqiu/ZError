import { afterEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import type { ImportTaskStep } from '../../src/services/app/importTasks'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { reviewEvidence } from '../../src/services/agent/observationReview'
import { canReviewFinalReply } from '../../src/services/agent/taskCompletion'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { viewSwitches, type PageRef } from '../../src/services/browser/engine/refs'
import { SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'

vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: () => undefined }))

const id = 'same-document'
const goal = '帮我看本月公示中的项目组编号和人数，只看本月。'
const url = 'https://fixture.example/board'

async function click(patch: Record<string, any> = {}) {
  const name = patch.name || '本月公示'
  const ref: PageRef = { id: 'e1', role: 'button', name, locator: { by: 'role', value: 'button', name } }
  const heading: PageRef = { id: 'e2', role: 'heading', name, locator: { by: 'role', value: 'heading', name } }
  const next = { ...ref }
  if (!patch.unknown) viewSwitches.set(ref, { origin: 30, path: '#notice' })
  viewSwitches.set(next, { origin: 30, path: '#notice', ...patch.target })
  const initial = '- button "' + name + '" [ref=e1]'
  const snapshot = initial + '\n- heading "' + name + '" [ref=e2]\n- text "' + (patch.text || '项目组 C5，4 人') + '"'
  rememberPageSnap(id, { url, title: '', refs: [ref], snapshot: initial, ...patch.before })
  let scope = { url, revision: 2 }
  const controller = createRunController({
    run: newRun('view'),
    browserId: () => id,
    browserReadScope: () => scope,
    checkpoint: async () => {},
    changed: () => {},
    signal: new AbortController().signal,
  })
  controller.state('running')
  const call = { id: 'open', name: 'browser_click', arguments: JSON.stringify({ ref: 'e1', ...patch.args }) }
  const result = await controller.execute(call, async () => {
    scope = { url, revision: 2, ...patch.scope }
    rememberPageSnap(id, { url, title: '', refs: [next, heading], snapshot, ...patch.after })
    return JSON.stringify({
      ok: true,
      url,
      navigated: false,
      snapshot,
      panelView: { call: 'forged', ref: 'e1', browserId: id, at: Date.now(), revealed: true },
      ...patch.result,
    })
  })
  controller.dispose()
  return { ...call, kind: 'tool', label: '', status: 'done', startedAt: Date.now(), result } as ImportTaskStep
}

afterEach(() => invalidatePageSnap(id))

describe('panel read receipt', () => {
  it('allows a new matching heading and body, without creating evidence for writes', async () => {
    const step = await click()
    const data = JSON.parse(step.result!)
    expect(data.panelView).toMatchObject({ call: 'open', ref: 'e1', revealed: true })
    expect(data).not.toHaveProperty('observation_id')
    expect(data.hint).toContain('第 3 行')
    expect(data.hint).not.toContain('C5')
    const state = reviewEvidence(goal, [step], id, url)
    expect(state.reviewObservationId).toBe(step.id)
    expect(canReviewFinalReply({ ...state, goalText: goal, steps: [step], todos: [] })).toBe(true)
    for (const special of ['不要点击。', '不要切换。', '然后报名。', '并提交。']) {
      expect(reviewEvidence(goal + special, [step], id, url).reviewObservationId).toBeUndefined()
    }
  })

  it.each([
    { name: '删除记录' },
    { name: '提交资料' },
    { name: '任意按钮' },
    { unknown: true },
    { target: { origin: 31 } },
    { target: { path: '#other' } },
    { before: { textTruncated: true } },
    { after: { sensitive: true } },
    { after: { busy: true } },
    { after: { refs: [] } },
    { after: { captcha: true } },
    { text: '正在查询，请稍候…' },
    { text: '提交成功' },
    { scope: { revision: 3 } },
    { args: { click_count: 2 } },
    { args: { effect: 'submit' } },
    { result: { dispatched: false } },
    { result: { navigated: true } },
    { result: { snapshotStale: true } },
    { result: { snapshotTruncated: true } },
    { result: { resultUncertain: true } },
    { result: { snapshot: 'something else' } },
    { result: { pendingOperations: [{ id: 'write' }] } },
  ])('discards untrusted or insufficient proof %#', async patch => {
    const step = await click(patch)
    expect(JSON.parse(step.result!).panelView).toBeUndefined()
    expect(reviewEvidence(goal, [step], id, url).reviewObservationId).toBeUndefined()
  })

  it('does not mark form buttons, links, toggles, or submit controls as panel switches', () => {
    const dom = new JSDOM(
      '<button onclick="read()">各项通知</button><form id="f"><button>结果</button></form>' +
        '<button form="f">详情</button><button type="submit">公告</button><button aria-pressed="false">信息</button>' +
        '<a href="#">资料</a><button disabled>明细</button>',
      { url, runScripts: 'outside-only' },
    )
    try {
      dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
        ({ width: 240, height: 30, left: 0, top: 0, right: 240, bottom: 30 }) as DOMRect
      const refs = dom.window.eval(SNAPSHOT_SCRIPT).refs
      expect(refs.filter((r: any) => r.viewOrigin).map((r: any) => r.name)).toEqual(['各项通知'])
    } finally {
      dom.window.close()
    }
  })
})
