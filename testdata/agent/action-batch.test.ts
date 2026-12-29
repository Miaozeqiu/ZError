import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { linkDestinations, popupDestinations, type PageRef } from '../../src/services/browser/engine/refs'

const url = 'https://example.test/application'
const ref = (id: string, name: string): PageRef => ({ id, name, role: 'button', locator: { by: 'css', value: '#' + id } })
const initial = {
  title: '',
  url,
  snapshot: '- button "详情" [ref=e1]\n- button "展开" [ref=e2]',
  documentStamp: 100,
  refs: [ref('e1', '详情'), ref('e2', '展开')],
}
function setup(middleware?: () => void) {
  let current = 'one',
    scope = { url, revision: 2 }
  const execute = vi.fn(async () => '{"ok":true}')
  const run = createRunController({
    run: newRun('batch'),
    changed: vi.fn(),
    checkpoint: async () => {},
    browserId: () => current,
    browserReadScope: () => scope,
    signal: new AbortController().signal,
    middleware: middleware ? [{ before: middleware }] : [],
  })
  run.state('running')
  rememberPageSnap('one', initial)
  run.roundStart()
  const call = async (args: any, name = 'browser_click') =>
    JSON.parse(await run.execute({ id: 'act', name, arguments: JSON.stringify(args) }, execute))
  return { run, call, execute, setTab: (id: string) => (current = id), change: () => (scope = { ...scope, revision: 3 }) }
}
afterEach(() => {
  invalidatePageSnap('one')
  invalidatePageSnap('two')
})

describe('同轮浏览器操作必须仍指向原来的目标', () => {
  it.each(['scope', 'tab', 'url', 'missing', 'changed', 'frame', 'context', 'reloaded', 'busy', 'expired'])(
    '调用前已发生 %s，不能把拿到的旧 ref 派发到新目标',
    async type => {
      const { call, run, execute, setTab, change } = setup()
      const page = { ...initial, refs: initial.refs.map(o => ({ ...o, locator: { ...o.locator } })) }
      if (type === 'scope') change()
      if (type === 'tab') {
        rememberPageSnap('two', initial)
        setTab('two')
      }
      if (type === 'url') page.url += '/next'
      if (type === 'missing') page.refs.pop()
      if (type === 'changed') page.refs[1].name = '确认付款'
      if (type === 'frame') page.refs[1].locator.framePath = '1'
      if (type === 'context') page.refs[1].context = '另一张工单'
      if (type === 'reloaded') page.documentStamp = 101
      rememberPageSnap('one', { ...page, busy: type === 'busy' })
      if (type === 'expired') invalidatePageSnap('one')
      expect(await call({ ref: 'e2' })).toMatchObject({ ok: false, dispatched: false, reason: 'stale' })
      expect(execute).not.toHaveBeenCalled()
      run.dispose()
    },
  )

  it.each(['independent', 'options', 'value', 'multiple', 'truncated', 'removed'])(
    '更改第一个下拉框后，第二个下拉框的状态为 %s',
    async change => {
      const { run, call, execute } = setup()
      const field = (id: string) => ({
        ...ref(id, '筛选项' + id),
        role: 'combobox',
        value: '春季',
        nativeSelect: { multiple: false, options: ['春季', '夏季'], truncated: change === 'truncated' },
      })
      rememberPageSnap('one', { ...initial, refs: [field('e1'), field('e2')] })
      run.roundStart()
      execute.mockImplementationOnce(async () => {
        const second: PageRef = field('e2')
        if (change === 'options') second.nativeSelect!.options.push('秋季')
        if (change === 'value') second.value = '夏季'
        if (change === 'multiple') second.nativeSelect!.multiple = true
        if (change === 'removed') delete second.nativeSelect
        rememberPageSnap('one', { ...initial, refs: [{ ...field('e1'), value: '夏季' }, second] })
        return '{"ok":true}'
      })
      await call({ ref: 'e1', value: '夏季' }, 'browser_select_option')
      const result = await call({ ref: 'e2', value: '夏季' }, 'browser_select_option')
      if (change === 'independent') expect(result.ok).toBe(true)
      else expect(result).toMatchObject({ ok: false, dispatched: false, reason: 'stale' })
      expect(execute).toHaveBeenCalledTimes(change === 'independent' ? 2 : 1)
      run.dispose()
    },
  )

  it.each(['link', 'popup', 'field', 'row', 'text', 'selector', 'mixed'])(
    '同名控件原地复用时重新核对目标 %s',
    async mode => {
      const { run, call, execute } = setup()
      const old = ref('e2', '查看')
      const next = ref('e2', '查看')
      if (mode === 'popup' || mode === 'link') {
        old.role = next.role = 'link'
        old.opensTab = next.opensTab = mode === 'popup'
        const destinations = old.opensTab ? popupDestinations : linkDestinations
        destinations.set(old, url + '/a')
        destinations.set(next, url + '/b')
      } else if (mode === 'field') {
        old.role = next.role = 'textbox'
        next.value = '自动填充的内容'
      } else if (mode !== 'row') next.context = '不同条目'
      const rows = (n: number) => new Map([['e2', { key: ':' + n, text: '同一标题' }]])
      rememberPageSnap('one', { ...initial, refs: [initial.refs[0], old], sourceRows: rows(1) })
      run.roundStart()
      rememberPageSnap('one', { ...initial, refs: [initial.refs[0], next], sourceRows: rows(mode === 'row' ? 2 : 1) })
      const result = mode === 'selector' ? await call({ selector: '#e2' })
        : mode === 'text' ? await call({ text: '查看', nth: 1 }, 'browser_click_text')
        : mode === 'field' ? await call({ ref: 'e2', text: '新值' }, 'browser_type')
        : mode === 'mixed' ? await call({ items: [{ ref: 'e1', checked: true }, { selector: '#e2', checked: true }] }, 'browser_set_checked')
        : await call({ ref: 'e2' })
      expect(result).toMatchObject({ ok: false, dispatched: false, reason: 'stale' })
      expect(execute).not.toHaveBeenCalled()
      expect(JSON.stringify(result)).not.toMatch(/自动填充|example\.test/)
      run.dispose()
    },
  )
  it('控件与文字完全相同时允许使用已核对的 CSS 和可见文字', async () => {
    const { run, call, execute } = setup()
    rememberPageSnap('one', { ...initial, refs: initial.refs.map(item => ({ ...item })) })
    expect((await call({ selector: '#e2' })).ok).toBe(true)
    expect((await call({ text: '展开' }, 'browser_click_text')).ok).toBe(true)
    expect(execute).toHaveBeenCalledTimes(2)
    run.dispose()
  })

  it('同一响应两次调用，首个触发重绘后同编号已指向删除，须先重读再决定', async () => {
    const { run, call, execute } = setup()
    execute.mockImplementationOnce(async () => {
      rememberPageSnap('one', { ...initial, refs: [ref('e1', '关闭'), ref('e2', '删除')] })
      return '{"ok":true}'
    })
    expect(await call({ ref: 'e1' })).toMatchObject({ ok: true })
    expect(await call({ ref: 'e2' })).toMatchObject({ ok: false, dispatched: false, reason: 'stale' })
    expect(execute).toHaveBeenCalledOnce()
    expect(run.beforeComplete()).toContain('核对')
    await run.execute({ id: 'recheck', name: 'browser_get_page', arguments: '{}' }, async () => '{"snapshot":"更新"}')
    run.roundStart()
    expect(await call({ ref: 'e1' })).toMatchObject({ ok: true })
    run.dispose()
  })
  it('在中间件返回后派发前重新检查，不产生结果不确定的写入', async () => {
    const { run, call, execute } = setup(() => invalidatePageSnap('one'))
    expect(await call({ ref: 'e2' })).toMatchObject({ ok: false, dispatched: false, reason: 'stale' })
    expect(execute).not.toHaveBeenCalled()
    expect(run.context()).not.toContain('uncertain')
    run.dispose()
  })
  it('内容变化但目标未换时可以接着操作，连续填写和普通读取不中断', async () => {
    const { run, call, execute } = setup()
    rememberPageSnap('one', { ...initial, snapshot: '补充了一条说明', refs: [ref('e1', '新页签'), ref('e2', '展开')] })
    expect(await call({ ref: 'e2' })).toMatchObject({ ok: true })
    expect(await call({}, 'browser_get_page')).toMatchObject({ ok: true })
    expect(execute).toHaveBeenCalledTimes(2)
    run.dispose()
  })
  it.each([
    [
      'browser_set_checked',
      {
        items: [
          { ref: 'e1', checked: true },
          { ref: 'e2', checked: false },
        ],
      },
    ],
    ['browser_drag', { from_ref: 'e1', to_ref: 'e2' }],
    ['browser_select_option', { ref: 'e2', value: 'A' }],
    ['browser_type', { ref: 'e2', text: 'abc' }],
  ])('检查所有嵌套目标 %s', async (name, args) => {
    const { run, call, execute } = setup()
    rememberPageSnap('one', { ...initial, refs: [ref('e1', '详情'), ref('e2', '新控件')] })
    expect(await call(args, String(name))).toMatchObject({ reason: 'stale', dispatched: false })
    expect(execute).not.toHaveBeenCalled()
    run.dispose()
  })
})
