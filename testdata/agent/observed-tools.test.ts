import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { invalidatePageSnap, rememberPageSnap, PAGE_SNAP_FRESH_MS } from '../../src/services/browser/engine/pageSnap'

const browserId = 'observed'
const page = { url: 'https://example.org/list', title: '', snapshot: 'browser_wait browser_set_checked browser_hover', refs: [] }
const tools = ['browser_set_checked', 'browser_wait', 'browser_hover', 'browser_screenshot', 'browser_run_status', 'browser_verify_operation']
  .map(name => ({ function: { name } }))
const session = { browserId, messages: [{ role: 'user', content: '处理这条记录' }] } as AgentChatSession
const shown = (url = page.url, current = session, catalog = tools) =>
  modelAgentTools(catalog, current, undefined, undefined, url, true).map(t => t.function.name)
const ref = (role: string) => ({ id: 'e1', role, name: '选项', locator: { by: 'css' as const, value: '#choice' } })

afterEach(() => { invalidatePageSnap(browserId); vi.useRealTimers() })

it('只看宿主观察到的控件和当前加载状态，用户无需说出动作名', () => {
  vi.useFakeTimers()
  rememberPageSnap(browserId, page)
  expect(shown()).not.toContain('browser_wait')
  expect(shown()).not.toContain('browser_hover')
  expect(shown()).not.toContain('browser_set_checked')
  rememberPageSnap(browserId, { ...page, busy: true, refs: [ref('checkbox')] })
  expect(shown()).toContain('browser_wait')
  expect(shown()).not.toContain('browser_set_checked')
  rememberPageSnap(browserId, { ...page, refs: [{ ...ref('checkbox'), checked: false }, ref('menuitem')] })
  expect(shown()).toEqual(expect.arrayContaining(['browser_set_checked', 'browser_hover']))
  expect(shown()).not.toContain('browser_wait')
  expect(shown(page.url + '?other')).not.toContain('browser_hover')
  expect(shown(page.url, session, tools.slice(0, 1))).not.toContain('browser_hover')
  vi.advanceTimersByTime(PAGE_SNAP_FRESH_MS + 1)
  expect(shown()).not.toContain('browser_hover')
  for (const flags of [{ sensitive: true }, { captcha: true }, { protectedSnapshot: true }, { httpStatus: 403 as const }]) {
    rememberPageSnap(browserId, { ...page, refs: [ref('menuitem')], ...flags })
    expect(shown()).not.toContain('browser_hover')
  }
  rememberPageSnap(browserId, { ...page, refs: [{ ...ref('checkbox'), disabled: true, checked: false }] })
  expect(shown()).not.toContain('browser_set_checked')
})

it('恢复时用完整目标保留禁止截图的限制，未决写入直接提供核验所需的定义', () => {
  rememberPageSnap(browserId, { ...page, hasGraphics: true })
  const active = { role: 'assistant', id: 'a2', status: 'streaming', run: {
    goalMessageId: 'u1', recoveredFrom: 'a1', operations: [] as { state: string }[],
  }, steps: [] }
  const current = { browserId, messages: [
    { role: 'user', id: 'u1', content: '查询当前网页，不要截图' },
    { role: 'assistant', id: 'a1', run: { id: 'a1', goalMessageId: 'u1' }, steps: [] },
    { role: 'user', id: 'u2', content: '继续，快一点' }, active,
  ] } as unknown as AgentChatSession
  expect(shown(page.url, current)).not.toContain('browser_screenshot')
  active.run.operations.push({ state: 'uncertain' })
  expect(shown(page.url, current)).toEqual(expect.arrayContaining(['browser_verify_operation', 'browser_run_status']))
})
