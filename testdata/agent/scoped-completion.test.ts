import { expect, it } from 'vitest'
import { currentPageCitation } from '../../src/services/agent/pageCitation'
import { BROWSER_PRIMITIVE_TOOLS } from '../../src/services/agent/toolDefs/browserPrimitiveTools'
const url = 'https://example.test/course/chapter'
const now = 10_000
const read = (extra: Record<string, unknown> = {}) => ({ id: 'read', name: 'browser_get_page', status: 'done',
  result: JSON.stringify({ ok: true, observation_id: 'read', observed_browser_id: 'tab', observed_at: now, url,
    snapshot: '目录中的目标章节', ...extra }) })
const check = (steps = [read()], id = 'read') => currentPageCitation(steps, 'tab', url, id, now)

it('accepts a fresh host-stamped page or screenshot for any task, including a running finish step', () => {
  expect(check([read(), { id: 'finish', name: 'browser_finish', status: 'running', result: '{}' }])).toBe(true)
  expect(check([{ ...read(), name: 'browser_screenshot' }])).toBeTruthy()
  expect(check([{ ...read(), name: 'browser_todo' }])).toBe(false)
  expect(check([{ ...read(), name: 'browser_eval' }])).toBe(false)
})
it('使用宿主观察 ID，不要求模型猜测用户原文中的章节范围', () => {
  const finish = BROWSER_PRIMITIVE_TOOLS.find(item => item.function.name === 'browser_finish')!
  expect(finish.function.parameters.properties).not.toHaveProperty('completion')
  expect(finish.function.parameters.properties).toHaveProperty('observation_id')
  expect(check([read()], 'unknown')).toBe(false)
  expect(check([read()], '')).toBe(false)
})
it('rejects untrusted, expired, wrong-tab, wrong-page and failed observations', () => {
  for (const extra of [{ observation_id: 'forged' }, { observed_browser_id: 'other' }, { observed_at: now - 120_001 },
    { observed_at: now + 1 }, { observed_at: undefined }, { observed_browser_id: undefined }, { url: 'https://other.test' },
    { url: url + '#other' }, { url: undefined }, { busy: true }, { snapshotError: true }, { requiresRefresh: true },
    { loading: true }, { denied: true }, { resultUncertain: true }, { pendingOperations: ['unverified'] },
    { loginRequired: true }, { challenge: true }, { userTakeover: true }, { observed_at: String(now) },
    { ok: false }, { error: 'failed' }, { empty: true }, { snapshotStale: true }]) expect(check([read(extra)])).toBe(false)
  expect(check([{ ...read(), status: 'failed' }])).toBe(false)
  expect(check([read(), { ...read(), id: 'newer' }])).toBe(false)
})
it('invalidates a proof after actions, an impure eval, a failed read or a pending read', () => {
  for (const step of [
    { id: 'action', name: 'browser_click', status: 'done', result: '{}' },
    { id: 'action', name: 'browser_select_tab', status: 'done', result: '{}' },
    { id: 'action', name: 'browser_eval', status: 'done', arguments: ' {"script":"document.querySelector(\"button\").click()"}', result: '{}' },
    { id: 'wait', name: 'browser_wait', status: 'done', result: '{}' },
    { ...read(), id: 'failure', status: 'failed' }, { ...read(), id: 'pending', status: 'running' },
  ]) expect(check([read(), step])).toBe(false)
})
it('章节、版本号和模型自述都不能替代宿主观察', () => {
  for (const snapshot of ['完成 2.1、2.2，软件 v4.1', '完成整门课程，包括2.1、2.2', '只做2.1和2.2，不做整门课']) {
    expect(check([read({ snapshot, observation_id: undefined })])).toBe(false)
    expect(check([read({ snapshot })], snapshot)).toBe(false)
  }
})
