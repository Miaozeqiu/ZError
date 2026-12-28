import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImportTaskStep } from '../../src/services/app/importTasks'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { reviewEvidence } from '../../src/services/agent/observationReview'
import { canReviewFinalReply } from '../../src/services/agent/taskCompletion'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: () => undefined }))

const tab = 'list'
const url = 'https://example.org/list'
const goalText = '只核对网页上的取件位置，不做修改。'
const snapshot = '- text "取件位置 西门"'
const page = { snapshot, title: '', refs: [], url, documentStamp: 100 }
const read = (result: object = {}) => ({ ok: true, url, snapshot, ...result })
const step = (id: string, name: string, result: string): ImportTaskStep => ({
  id, name, result, kind: 'tool', label: '', status: 'done', startedAt: Date.now(),
})

async function scroll(patch: { before?: object; after?: object; result?: object; skip?: boolean; revision?: number; first?: object } = {}) {
  let revision = 1
  const run = createRunController({
    run: newRun('review'), readOnlyReview: true, browserId: () => tab, browserReadScope: () => ({ url, revision }),
    signal: new AbortController().signal, changed: () => {}, checkpoint: async () => {},
  })
  run.state('running')
  const execute = async (id: string, name: string, action: () => object) =>
    step(id, name, await run.execute({ id, name, arguments: '{}' }, async () => JSON.stringify(action())))
  const first = await execute('page', 'browser_get_page', () => {
    rememberPageSnap(tab, { ...page, ...patch.before })
    return read(patch.first)
  })
  const second = await execute('move', 'browser_scroll', () => {
    revision = patch.revision ?? revision
    if (!patch.skip) rememberPageSnap(tab, { ...page, ...patch.after })
    return read({ deltaX: 0, deltaY: 0, scrolled: false,
      stationaryReview: { call: 'move', page: 'page', browserId: tab }, ...patch.result })
  })
  run.dispose()
  return [first, second]
}

afterEach(() => invalidatePageSnap(tab))

describe('只读页与滚动后的快照', () => {
  it('同一文档的滚动未移动且正文没变，保留本轮已核实的读页，不新增写入证据', async () => {
    const steps = await scroll()
    const receipt = JSON.parse(steps[1].result!)
    expect(receipt.stationaryReview).toEqual({ call: 'move', page: 'page', browserId: tab })
    expect(receipt.observation_id).toBeUndefined()
    expect(receipt.hint || '').not.toContain('用 browser_get_page')
    const state = reviewEvidence(goalText, steps, tab, url)
    expect(state.reviewObservationId).toBe('page')
    expect(canReviewFinalReply({ ...state, goalText, steps, todos: [], browserId: tab, url })).toBe(true)
    expect(reviewEvidence(goalText, steps.slice(1), tab, url).reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goalText, steps, 'another', url).reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goalText, steps, tab, url + '/changed').reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goalText, [steps[0], { ...steps[1], id: 'other' }], tab, url).reviewObservationId).toBeUndefined()
  })

  it.each([
    { result: { deltaY: 20 } }, { result: { deltaX: -10 } }, { result: { scrolled: true } },
    { before: { documentStamp: undefined } }, { after: { documentStamp: 200 } }, { after: { url: url + '/changed' } },
    { after: { busy: true } }, { after: { framesCapped: true } }, { after: { sensitive: true } },
    { before: { captcha: true } }, { before: { protectedSnapshot: true } }, { after: { textTruncated: true } },
    { after: { snapshot: '已变更' }, result: { snapshot: '已变更' } }, { result: { snapshot: '不匹配' } },
    { first: { snapshot: '旧内容' } }, { skip: true }, { revision: 2 }, { result: { snapshotStale: true } },
    { result: { pendingOperations: [{}] } }, { result: { snapshotError: true } }, { result: { requiresRefresh: true } },
  ])('滚动前后文档、控制权或内容不一致时，伪造的回执不能替代新读页 %#', async patch => {
    const steps = await scroll(patch)
    if (!('first' in patch)) expect(JSON.parse(steps[1].result!).hint).toContain('用 browser_get_page')
    expect(reviewEvidence(goalText, steps, tab, url).reviewObservationId).toBeUndefined()
    const fresh = step('new', 'browser_get_page', JSON.stringify(read({
      observed_at: Date.now(), observation_id: 'new', observed_browser_id: tab,
    })))
    expect(reviewEvidence(goalText, [...steps, fresh], tab, url).reviewObservationId).toBe('new')
  })
})
