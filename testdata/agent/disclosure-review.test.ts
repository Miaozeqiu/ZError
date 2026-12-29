import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { reviewEvidence } from '../../src/services/agent/observationReview'
import { canReviewFinalReply } from '../../src/services/agent/taskCompletion'
import { ACTION_SNAPSHOT_HINT, invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { disclosureDocuments, type PageRef } from '../../src/services/browser/engine/refs'
import type { ImportTaskStep } from '../../src/services/app/importTasks'

vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: () => undefined }))

const id = 'board'
const url = 'https://example.org/board'
const goal = '只看节假日，列出发船时间'
const after = '- button "假日" [ref=e1] [expanded=true]\n- text "10:30"'
const before = '- button "假日" [ref=e1] [expanded=false]'
function page(expanded: boolean, patch: Record<string, any> = {}) {
  const ref: PageRef = { id: 'e1', name: '假日', role: 'button', locator: { by: 'css', value: '#choice>summary' }, expanded, ...patch.ref }
  if (patch.native !== false) disclosureDocuments.set(ref, { origin: patch.document || 1234, hasBody: expanded && patch.body !== false })
  rememberPageSnap(id, { url: patch.url || url, title: '', refs: [ref], snapshot: patch.snapshot || (expanded ? after : before), ...patch.flags })
}

async function execute(patch: Record<string, any> = {}) {
  let active = id, revision = 'a'
  const run = newRun('run')
  const c = createRunController({ run, changed: () => {}, checkpoint: async () => {}, browserId: () => active,
    browserReadScope: () => ({ revision: revision === 'a' ? 1 : 2, url }), signal: new AbortController().signal })
  c.state('running')
  page(false, patch.before)
  const call = { id: 'open', name: 'browser_click', arguments: JSON.stringify({ ref: 'e1', ...patch.args }) }
  const result = await c.execute(call, async () => {
    active = patch.tab || id
    revision = patch.revision || 'a'
    page(true, patch.after)
    return JSON.stringify({ ok: true, url, snapshot: after, domChanged: true,
      disclosure: { call: 'open', browserId: id, ref: 'e1', at: Date.now(), revealed: true }, ...patch.result })
  })
  return { ...call, kind: 'tool', label: '', status: 'done', startedAt: Date.now(), result } as ImportTaskStep
}

afterEach(() => invalidatePageSnap(id))
describe('只读核对中的原生详情展开', () => {
  it('核对同一控件和文档，只有新正文能直接用于只读收尾', async () => {
    const first = '- button "二级菜单" [ref=e2]'
    const group = await execute({ after: { snapshot: first }, result: { snapshot: first } })
    expect(JSON.parse(group.result!).disclosure).toMatchObject({ revealed: false })
    expect(JSON.parse(group.result!).hint).toBeUndefined()
    expect(reviewEvidence(goal, [group], id, url).reviewObservationId).toBeUndefined()
    const unrelated = await execute({ after: { body: false } })
    expect(reviewEvidence(goal, [unrelated], id, url).reviewObservationId).toBeUndefined()
    const click = await execute({ args: { effect: 'interact' }, result: { hint: '同页内容已变化。' + ACTION_SNAPSHOT_HINT } })
    expect(JSON.parse(click.result!).hint).toContain('同页内容已变化')
    expect(JSON.parse(click.result!).hint).not.toContain(ACTION_SNAPSHOT_HINT)
    expect(JSON.parse(click.result!).hint).toContain('snapshot 第 2 行')
    expect(JSON.parse(click.result!).hint).not.toContain('10:30')
    const proof = reviewEvidence(goal, [click], id, url)
    expect(proof).toEqual({ reviewRequested: true, reviewObservationId: 'open' })
    expect(canReviewFinalReply({ ...proof, goalText: goal, steps: [click], todos: [] })).toBe(true)
    expect(reviewEvidence(goal, [group, click], id, url).reviewObservationId).toBe('open')
    expect(reviewEvidence(goal, [click], 'other', url).reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goal, [click], id, url + '?new').reviewObservationId).toBeUndefined()
    expect(reviewEvidence(goal + '不要点击', [click], id, url).reviewObservationId).toBeUndefined()
    const stale = JSON.parse(click.result!)
    stale.disclosure.at -= 121_000
    for (const different of [{ ...click, id: 'other' }, { ...click, arguments: '{"ref":"e2"}' },
      { ...click, result: JSON.stringify(stale) }]) {
      expect(reviewEvidence(goal, [different], id, url).reviewObservationId).toBeUndefined()
    }
  })
  it.each([
    { before: { native: false } }, { after: { native: false } }, { after: { document: 999 } },
    { before: { ref: { disabled: true } } }, { after: { ref: { expanded: false } } },
    { after: { ref: { name: '其他' } } }, { after: { ref: { framePath: '0' } } },
    { after: { ref: { locator: { by: 'css', value: 'button' } } } },
    { tab: 'other' }, { revision: 'next' }, { result: { navigated: true } },
    { result: { busy: true } }, { result: { snapshotStale: true } }, { result: { requiresRefresh: true } },
    { result: { snapshot: '另一页' } }, { after: { url: url + '?next' } }, { before: { flags: { busy: true } } },
    { after: { flags: { sensitive: true } } }, { before: { flags: { protectedSnapshot: true } } },
    { args: { button: 'right' } }, { args: { selector: 'button' } }, { args: { nth: 2 } },
    { args: { effect: 'submit' } }, { args: { effect: 'accept_terms' } }, { args: { click_count: 2 } },
  ])('换文档、非折叠或陈旧的操作不能伪造证据 %#', async patch => {
    const click = await execute(patch)
    expect(JSON.parse(click.result!)).not.toHaveProperty('disclosure')
    const read = { ...click, id: 'read', name: 'browser_get_page', result: JSON.stringify({
      ok: true, observation_id: 'read', observed_at: Date.now(), observed_browser_id: id, url,
    }) }
    expect(reviewEvidence(goal, [click, read], id, url).reviewObservationId).toBeUndefined()
  })
})
