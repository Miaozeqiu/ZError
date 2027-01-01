import { afterEach, describe, expect, it } from 'vitest'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

const url = 'https://demo.example/board'
const browserId = 'board'
const catalog = ['browser_screenshot', 'browser_get_page', 'browser_find'].map(name => ({
  function: { name, description: '原始说明' },
}))
const page = { title: '看板', url, snapshot: '今日记录', refs: [] }
const step = (name: string, result: object = {}) => ({
  name, kind: 'tool', status: 'done', result: JSON.stringify({ url, ...result }),
})
const read = step('browser_get_page', { ...page, observed_browser_id: browserId })
const miss = step('browser_find', { ok: true, hits: [] })
function hint(steps: any[] = [], opts: Record<string, any> = {}) {
  const active = { role: 'assistant', status: 'streaming', steps, run: { operations: [], ...opts.run } }
  const session = { browserId, messages: [{ role: 'user', content: opts.text || '查今日记录' }, active] } as any
  const tools = modelAgentTools(opts.tools || catalog, session, undefined, undefined, opts.url || url, opts.vision ?? true)
  return tools.find(t => t.function.name === 'browser_screenshot')?.function.description
}
afterEach(() => invalidatePageSnap(browserId))
describe('按本轮的可用证据切换网页观察方式', () => {
  it('当前页面有图形时一次提供视觉工具定义，保留原始工具表，不自动调用', () => {
    rememberPageSnap(browserId, { ...page, hasGraphics: true })
    expect(hint()).toContain('图形')
    expect(hint([step('browser_screenshot')])).toBe('原始说明')
    expect(hint([], { tools: catalog.slice(1) })).toBeUndefined()
    expect(catalog[0].function.description).toBe('原始说明')
    expect(hint([], { tools: [...catalog, { function: { name: 'browser_site_demo__read' } }] })).toBeUndefined()
    expect(hint([], { url: url + '?later' })).toBeUndefined()
  })
  it('同页两次查找落空、重复读同一页时才建议换方法', () => {
    rememberPageSnap(browserId, page)
    expect(hint([miss])).toBeUndefined()
    expect(hint([miss, miss])).toContain('未获得新证据')
    expect(hint([read, read])).toContain('未获得新证据')
    expect(hint([read, miss, read])).toContain('未获得新证据')
    expect(hint([read, step('browser_get_page', { snapshot: '新证据' })])).toBeUndefined()
    expect(hint([miss, step('browser_find', { ok: true, hits: [], domHits: [{ text: '找到了' }] })])).toBeUndefined()
    expect(hint([miss, step('browser_click'), miss])).toBeUndefined()
    expect(hint([miss, step('browser_select_tab'), miss])).toBeUndefined()
    expect(hint([miss, step('browser_find', { ok: true, hits: [], url: url + '/next' })])).toBeUndefined()
    expect(hint([read, step('browser_get_page', { ...page, observed_browser_id: 'other' })])).toBeUndefined()
    expect(hint([read, step('browser_get_page', { ...page, snapshotStale: true })])).toBeUndefined()
    expect(hint([read, step('browser_get_page', { ...page, busy: true })])).toBeUndefined()
  })
  it('受保护、尚未稳定或存在未核实操作的页面不做主动视觉建议', () => {
    for (const flag of ['busy', 'sensitive', 'captcha', 'protectedSnapshot', 'loginInput']) {
      rememberPageSnap(browserId, { ...page, hasGraphics: true, [flag]: true })
      expect(hint([miss, miss]), flag).toBeUndefined()
    }
    rememberPageSnap(browserId, { ...page, hasGraphics: true })
    for (const text of ['不要截图', '只读文字', '不允许截屏', 'no screenshots', 'do not take a screenshot']) {
      expect(hint([], { text }), text).toBeUndefined()
    }
    expect(hint([], { vision: false })).toBeUndefined()
    expect(hint([], { run: { operations: [{ state: 'uncertain' }] } })).toBeUndefined()
    expect(hint([], { run: { operations: [{ state: 'pending' }] } })).toBeUndefined()
    expect(hint([], { run: { needsObservation: true } })).toBeUndefined()
    for (const address of [url + '/login', url + '?access_token=test', url + '#/sign-in',
      url + '?api%5fkey=test', 'https://name:pass@example.test/', url + '?next=%2Fcaptcha']) {
      rememberPageSnap(browserId, { ...page, url: address, hasGraphics: true })
      expect(hint([], { url: address })).toBeUndefined()
    }
  })
  it('换了搜索词但仍只找到同一行旧信息时才建议换方法，不把新行和新上下文当成重复', () => {
    rememberPageSnap(browserId, page)
    const hit = (query: string, line = 5, context = '上一位') => step('browser_find',
      { ok: true, query, hits: [{ line, text: '窗口编号', context }] })
    expect(hint([hit('编号'), hit('窗口')])).toContain('未获得新证据')
    expect(hint([hit('编号'), hit('窗口', 6)])).toBeUndefined()
    expect(hint([hit('编号'), hit('窗口', 5, '当前')])).toBeUndefined()
    expect(hint([miss, hit('编号')])).toBeUndefined()
    expect(hint([hit('编号'), step('browser_scroll'), hit('编号')])).toBeUndefined()
    expect(hint([hit('编号'), hit('窗口')], { text: '不要截屏' })).toBeUndefined()
  })
})
