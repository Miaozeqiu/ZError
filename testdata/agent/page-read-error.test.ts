import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { evalBrowserView } from '../../src/services/browser/eval'
import { handleNavTools } from '../../src/services/agent/tools/nav'
import * as engine from '../../src/services/browser/engine'
import { browserControlState } from '../../src/services/browser/control'
import { browserCapabilities, type BrowserCapabilities } from '../../src/services/browser/capabilities'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

// 只验证快照和页面通道，避免真实 Open 请求影响结果或测试耗时。
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))
vi.mock('../../src/services/agent/websiteRepository', () => ({
  experienceHostForPage: vi.fn(async () => 'example.com'),
}))
vi.mock('../../src/services/browser/siteGraph', () => ({ siteGraphAgentSnap: () => undefined }))
vi.mock('../../src/services/browser/capabilities', () => ({ browserCapabilities: vi.fn(async () => ({ renderPending:false })) }))

const base = () => ({
  name: 'browser_get_page', args: {}, browserId: 'tab', sessionId: 'session',
  currentUrl: async () => 'https://example.com', graphUrlOf: async () => 'https://example.com',
  graphNodeId: () => '', siteGraphNodeForUrl: () => null, navigation: { isShell: () => false },
  emptyPageSnaps: new Map<string, number>(),
})

describe('只读快照超时', () => {
  const url = 'https://example.com'
  const failed = { url, snapshot: '', refs: [], error: '网页脚本执行失败 [Runtime.evaluate: timeout]' }
  const create = () => ({
    ...base(), wait: vi.fn(), currentBrowser: () => 'tab', getBrowserState: vi.fn().mockResolvedValue({ url }),
    readBrowserPage: vi.fn(), callProtocol: vi.fn(), navigateBrowserView: vi.fn(), reloadBrowserView: vi.fn(),
  })
  it.each([
    [failed.error, 'evaluation'], ['页面正忙，eval 排队超时', 'queue'],
  ])('首次 %s 只在同一页内补读一次，注明原因，不重新导航', async (error, reason) => {
    const ctx = create()
    ctx.readBrowserPage.mockResolvedValueOnce({ ...failed, error }).mockResolvedValue({ url, snapshot: '已就绪' })
    expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ snapshot: '已就绪', snapshotRetry: reason })
    expect(ctx.readBrowserPage).toHaveBeenCalledTimes(2)
    expect(ctx.callProtocol).not.toHaveBeenCalled()
    expect(ctx.navigateBrowserView).not.toHaveBeenCalled()
    expect(ctx.reloadBrowserView).not.toHaveBeenCalled()
  })
  it.each(['released', 'busy', 'switched'])('同标签预读持续占线时，限时等候并只采纳新读结果 %s', async mode => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const native = vi.mocked(invoke)
    try {
      const ctx = create()
      const id = ctx.browserId
      const read = () => evalBrowserView(id, 'document.title', { expectedEpoch: 1 })
      const duration = mode === 'busy' ? 11_000 : 5800
      native.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve('"预读"'), duration)))
        .mockResolvedValue('"新读"')
      const preview = read()
      if (mode === 'switched') setTimeout(() => { ctx.currentBrowser = () => 'other' }, 3200)
      ctx.wait.mockImplementation((ms: number) => new Promise(resolve => setTimeout(resolve, ms)))
      ctx.readBrowserPage.mockImplementation(async () => {
        try { return { url, snapshot: await read() } }
        catch (error) { return { url, snapshot: '', refs: [], error: (error as Error).message } }
      })
      const attempt = handleNavTools(ctx)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(await preview).toBe('预读')
      const result = JSON.parse((await attempt)!)
      if (mode === 'released') expect(result).toMatchObject({ snapshot: '新读', snapshotRetry: 'queue' })
      if (mode === 'busy') expect(result).toMatchObject({ ok: false, reason: 'timeout', snapshotTimeout: 'queue' })
      if (mode === 'switched') expect(result).toMatchObject({ ok: false, requiresRefresh: true })
      expect(ctx.readBrowserPage).toHaveBeenCalledTimes(mode === 'switched' ? 1 : 2)
      expect(native).toHaveBeenCalledTimes(mode === 'released' ? 2 : 1)
      expect(ctx.navigateBrowserView).not.toHaveBeenCalled()
    } finally {
      native.mockReset()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
  it.each(['evaluation', 'changed', 'queue'])('后台标签仅在执行读取超时且页面未变时恢复渲染 %s', async mode => {
    const ctx = create()
    if (mode !== 'queue') vi.mocked(browserCapabilities).mockResolvedValueOnce({ renderPending: true } as BrowserCapabilities)
    ctx.callProtocol.mockResolvedValue({ requiresRefresh: mode === 'changed' })
    ctx.readBrowserPage.mockResolvedValueOnce(mode === 'queue' ? { ...failed, error: '页面正忙，eval 排队超时' } : failed)
      .mockResolvedValue({ url, snapshot: '已就绪' })
    const result = JSON.parse((await handleNavTools(ctx))!)
    if (mode === 'queue') expect(ctx.callProtocol).not.toHaveBeenCalled()
    else expect(ctx.callProtocol).toHaveBeenCalledExactlyOnceWith('tab', 'render_pending', { url })
    if (mode === 'changed') expect(result.requiresRefresh).toBe(true)
    else expect(result.snapshot).toBe('已就绪')
    expect(ctx.readBrowserPage).toHaveBeenCalledTimes(mode === 'changed' ? 1 : 2)
  })
  it('第二次仍超时要报告失败，不能无限重读或使用旧快照', async () => {
    const ctx = create()
    ctx.readBrowserPage.mockResolvedValue(failed)
    expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ ok: false, error: failed.error, snapshotRetry: 'evaluation' })
    expect(ctx.readBrowserPage).toHaveBeenCalledTimes(2)
  })
  it.each([{ busy: true }, { busy: false }])('补读返回空白时不叠加等待、探测或重连 %o', async flags => {
    const ctx = create()
    ctx.emptyPageSnaps.set('tab', 1)
    ctx.readBrowserPage.mockResolvedValueOnce(failed).mockResolvedValue({ url, snapshot: '', refs: [], ...flags })
    expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ empty: true, snapshotRetry: 'evaluation' })
    expect(ctx.readBrowserPage).toHaveBeenCalledTimes(2)
    expect(ctx.wait).toHaveBeenCalledOnce()
    expect(ctx.callProtocol).not.toHaveBeenCalled()
  })
  it('原页面处于敏感状态时，即使失败回执没有标记也不补读', async () => {
    const ctx = create()
    rememberPageSnap('tab', { url, title: '', snapshot: '', refs: [], sensitive: true })
    try {
      ctx.readBrowserPage.mockResolvedValue(failed)
      expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ ok: false })
      expect(ctx.readBrowserPage).toHaveBeenCalledOnce()
      expect(ctx.wait).not.toHaveBeenCalled()
    } finally { invalidatePageSnap('tab') }
  })
  it('补读本身遇到换页，丢弃新页面正文', async () => {
    const ctx = create()
    ctx.readBrowserPage.mockResolvedValueOnce(failed).mockResolvedValue({ url: url + '/other', snapshot: '其他内容' })
    const result = JSON.parse((await handleNavTools(ctx))!)
    expect(result).toMatchObject({ ok: false, requiresRefresh: true, snapshotRetry: 'evaluation' })
    expect(result.snapshot).toBeUndefined()
  })
  it('查找因本机快照超时失效时标记可重新取证，不拿旧缓存当作搜索结果', async () => {
    const ctx = create()
    ctx.readBrowserPage.mockResolvedValue(failed)
    const result = JSON.parse((await handleNavTools({ ...ctx, name: 'browser_find', args: { query: '详情' } }))!)
    expect(result).toMatchObject({ ok: false, reason: 'stale', requiresRefresh: true, snapshotStale: true, snapshotTimeout: 'evaluation' })
    expect(ctx.readBrowserPage).toHaveBeenCalledOnce()
    expect(result.hits).toBeUndefined()
  })
  it.each([{ denied: true }, { httpStatus: 403 }, { captcha: true }, { userTakeover: true },
    { error: '未知错误' }, { protectedSnapshot: true }, { sensitive: true }])(
    '受保护或不明原因的查找失败不能标记为普通快照过期 %o', async flags => {
      const ctx = create()
      ctx.readBrowserPage.mockResolvedValue({ ...failed, ...flags })
      const result = JSON.parse((await handleNavTools({ ...ctx, name: 'browser_find', args: { query: '详情' } }))!)
      expect(result.ok).toBe(false)
      expect(result.snapshotStale).not.toBe(true)
    })
  it('查找期间更换标签时不能视为普通快照过期', async () => {
    const ctx = create()
    const result = JSON.parse((await handleNavTools({ ...ctx, name: 'browser_find', args: { query: '详情' },
      currentBrowser: () => 'other' }))!)
    expect(result).toMatchObject({ ok: false, tabChanged: true })
    expect(result.snapshotStale).not.toBe(true)
    expect(ctx.readBrowserPage).not.toHaveBeenCalled()
  })
  it.each([{ captcha: true }, { denied: true }, { protectedSnapshot: true }, { sensitive: true }, { httpStatus: 403 },
    { snapshotStale: true }, { url: url + '/other' }, { error: '提交超时' }, { error: 'network timeout' }])(
    '不把其他异常或受保护的页面当成可重试读取 %o', async flags => {
      const ctx = create()
      ctx.readBrowserPage.mockResolvedValue({ ...failed, ...flags })
      expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ ok: false })
      expect(ctx.readBrowserPage).toHaveBeenCalledOnce()
      expect(ctx.wait).not.toHaveBeenCalled()
    },
  )
  it.each(['换页', '换标签', '用户接管', '取消'])('等待时发生%s就放弃补读', async mode => {
    const ctx = create()
    const stop = new AbortController()
    ctx.readBrowserPage.mockResolvedValue(failed)
    ctx.wait.mockImplementation(() => {
      if (mode === '换页') ctx.getBrowserState.mockResolvedValue({ url: url + '/new' })
      if (mode === '换标签') ctx.currentBrowser = () => 'new'
      if (mode === '用户接管') browserControlState.session = { sessionId: 'session', owner: 'user', epoch: 2, revision: 2 }
      if (mode === '取消') stop.abort()
    })
    try {
      const result = handleNavTools({ ...ctx, currentBrowser: () => ctx.currentBrowser(), signal: stop.signal })
      if (mode === '取消') await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      else expect(JSON.parse((await result)!)).toMatchObject({ ok: false, requiresRefresh: true })
      expect(ctx.readBrowserPage).toHaveBeenCalledOnce()
    } finally { delete browserControlState.session }
  })
})

describe('页面读取与通道错误', () => {
  const busy = { url: 'https://example.com/list', snapshot: '- status "" [busy]', busy: true, refs: [{ id: 'e1' }] }
  it('有控件但列表仍加载中时等待信号并返回新快照，只重读一次', async () => {
    const ready = vi.spyOn(engine, 'waitForNavigation').mockResolvedValueOnce({ ok: true, url: busy.url })
    try {
      const readBrowserPage = vi.fn().mockResolvedValueOnce(busy).mockResolvedValue({ url: busy.url, snapshot: '列表详情' })
      const page = JSON.parse((await handleNavTools({ ...base(), readBrowserPage }))!)
      expect(page.snapshot).toBe('列表详情')
      expect(page.busy).toBeUndefined()
      expect(ready).toHaveBeenCalledWith('tab', expect.objectContaining({ from: busy.url, settleBusy: 'pending' }))
      expect(readBrowserPage).toHaveBeenCalledTimes(2)
    } finally { ready.mockRestore() }
  })
  it('持续忙碌时保留真实状态和提示，取消或切换标签不能重读旧页', async () => {
    const ready = vi.spyOn(engine, 'waitForNavigation').mockResolvedValue({ ok: true, url: busy.url, reason: 'timeout' })
    try {
      const readBrowserPage = vi.fn().mockResolvedValue(busy)
      const ctx = { ...base(), readBrowserPage }
      const page = JSON.parse((await handleNavTools(ctx))!)
      expect(page).toMatchObject({ busy: true, pageLoadTimedOut: true, hint: expect.stringContaining('不能据此判空') })
      expect(page.hint).toContain('不要重放操作或连续读页')
      expect(readBrowserPage).toHaveBeenCalledTimes(2)
      let active = 'tab'
      ready.mockImplementationOnce(async () => { active = 'other'; return { ok: false, url: busy.url } })
      expect(JSON.parse((await handleNavTools({ ...ctx, currentBrowser: () => active }))!)).toMatchObject({ ok: false, requiresRefresh: true })
      const stop = new AbortController()
      ready.mockImplementationOnce(async () => { stop.abort(); return { ok: false, url: busy.url } })
      await expect(handleNavTools({ ...ctx, signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
      expect(readBrowserPage).toHaveBeenCalledTimes(4)
    } finally { ready.mockRestore() }
  })
  it('登录保护、读取异常和权限拒绝都不因加载标记触发再次读取', async () => {
    const ready = vi.spyOn(engine, 'waitForNavigation')
    try {
      for (const flags of [{ protectedSnapshot: true }, { captcha: true }, { httpStatus: 403 }, { error: '页面失效' }]) {
        const readBrowserPage = vi.fn().mockResolvedValue({ ...busy, ...flags })
        await handleNavTools({ ...base(), readBrowserPage })
        expect(readBrowserPage).toHaveBeenCalledOnce()
      }
      expect(ready).not.toHaveBeenCalled()
    } finally { ready.mockRestore() }
  })
  it('新标签从空文档过渡到空壳后，单次读取返回实际页面和页面图谱', async () => {
    const url = 'https://example.com/course'
    const readBrowserPage = vi.fn()
      .mockResolvedValueOnce({ url: 'about:blank', snapshot: '', refs: [] })
      .mockResolvedValueOnce({ url, snapshot: '', refs: [] })
      .mockResolvedValueOnce({ url, snapshot: '课程目录', refs: [{ id: 'e2' }] })
    const wait = vi.fn()
    const ctx = { ...base(), readBrowserPage, wait, currentBrowser: () => 'tab',
      graphUrlOf: (_id: string, url: string) => url, siteGraphNodeForUrl: (link: string) => link === url ? { title: '课程' } : null }
    const result = JSON.parse((await handleNavTools(ctx))!)
    expect(result).toMatchObject({ url, snapshot: '课程目录', page: '课程', refs: [{ id: 'e2' }] })
    expect(wait.mock.calls).toEqual([[200], [500]])
    expect(ctx.emptyPageSnaps.size).toBe(0)
  })
  it('切换标签后不读取原标签或把它当作证据', async () => {
    let selected = 'tab'
    const readBrowserPage = vi.fn().mockResolvedValue({ url: 'about:blank', snapshot: '', refs: [] })
    const result = JSON.parse((await handleNavTools({ ...base(), readBrowserPage,
      wait: () => { selected = 'other' }, currentBrowser: () => selected }))!)
    expect(result).toMatchObject({ ok: false, requiresRefresh: true })
    expect(readBrowserPage).toHaveBeenCalledOnce()
  })
  it.each([{ protectedSnapshot: true }, { captcha: true }, { httpStatus: 403 }, { denied: true }, { sensitive: true }, { frames: [{}] }, { iframes: [{}] }])(
    '受保护、拒绝访问和有框架的页面不执行空文档探测 %o', async fields => {
      const wait = vi.fn()
      const page = { url: 'https://example.com', snapshot: '', refs: [], ...fields }
      const readBrowserPage = vi.fn().mockResolvedValue(page)
      await handleNavTools({ ...base(), readBrowserPage, wait, getBrowserState: async () => page })
      expect(readBrowserPage).toHaveBeenCalledOnce()
      expect(wait).not.toHaveBeenCalled()
    })
  it.each([{ protectedSnapshot: true }, { captcha: true }, { httpStatus: 403 }, { denied: true }, { sensitive: true }])(
    '重复读取受保护或被拒绝的页面不触发通道重连 %o', async fields => {
      const page = { url: 'https://example.com', snapshot: '', refs: [], ...fields }
      const readBrowserPage = vi.fn().mockResolvedValue(page)
      const callProtocol = vi.fn()
      const ctx = { ...base(), readBrowserPage, callProtocol, getBrowserState: async () => page }
      ctx.emptyPageSnaps.set('tab', 1)
      const result = JSON.parse((await handleNavTools(ctx))!)
      expect(readBrowserPage).toHaveBeenCalledOnce()
      expect(callProtocol).not.toHaveBeenCalled()
      expect(result.hint).not.toContain('已尝试重连')
    })
  it('空文档等待有上限且不触发重连或重新导航', async () => {
    const wait = vi.fn()
    const callProtocol = vi.fn()
    const page = { url: 'about:blank', snapshot: '', refs: [] }
    const readBrowserPage = vi.fn().mockResolvedValue(page)
    const ctx = { ...base(), readBrowserPage, wait, callProtocol, getBrowserState: async () => page }
    const result = JSON.parse((await handleNavTools(ctx))!)
    expect(result.empty).toBe(true)
    expect(readBrowserPage).toHaveBeenCalledTimes(4)
    expect(callProtocol).not.toHaveBeenCalled()
    expect(ctx.emptyPageSnaps.get('tab')).toBe(1)
  })
  it('等待中出现真正的读取错误立即报告，未记作连续空页', async () => {
    const readBrowserPage = vi.fn().mockResolvedValueOnce({ url: 'about:blank', snapshot: '' }).mockResolvedValue({ error: '通道已断开' })
    const ctx = { ...base(), readBrowserPage, wait: vi.fn() }
    expect(JSON.parse((await handleNavTools(ctx))!)).toMatchObject({ ok: false, error: '通道已断开' })
    expect(readBrowserPage).toHaveBeenCalledTimes(2)
    expect(ctx.emptyPageSnaps.has('tab')).toBe(false)
  })
  it('普通网页无需先学习站点', async () => {
    const result = JSON.parse((await handleNavTools({
      ...base(), name: 'browser_get_state', listAppBrowsers: () => [],
      getBrowserState: async () => ({ url: 'https://example.com' }),
    }))!)
    expect(result.hint).toContain('browser_get_page')
    expect(result.hint).not.toMatch(/read_agent_skill|site-learn/)
  })

  it('同一标签翻页后保留新的快照和控件，重复判断由当前任务按内容处理', async () => {
    const readBrowserPage = vi.fn()
      .mockResolvedValueOnce({ snapshot: '第一页 [ref=e1]' })
      .mockResolvedValueOnce({ snapshot: '第二页 [ref=e8]' })
    const ctx = { ...base(), readBrowserPage }
    const first = JSON.parse((await handleNavTools(ctx))!)
    const next = JSON.parse((await handleNavTools(ctx))!)
    expect(first.snapshot).toContain('第一页')
    expect(next.snapshot).toBe('第二页 [ref=e8]')
    expect(next.hint).toBeUndefined()
    expect(readBrowserPage).toHaveBeenCalledTimes(2)
  })

  it('保留绑定错误，不伪装成页面还在加载，也不触发空页面恢复', async () => {
    const ctx = base()
    ctx.emptyPageSnaps.set('tab', 2)
    const error = '当前标签页的 CDP 会话绑定失败'
    const rebind = vi.fn()
    const result = JSON.parse((await handleNavTools({ ...ctx,
      readBrowserPage: async () => ({ url: 'https://example.com', snapshot: '', refs: [], error }),
      callProtocol: rebind,
    }))!)
    expect(result).toEqual({ ok: false, url: 'https://example.com', error })
    expect(result.empty).toBeUndefined()
    expect(rebind).not.toHaveBeenCalled()
    expect(ctx.emptyPageSnaps.has('tab')).toBe(false)
  })

  it('重连后发生通道错误也明确返回失败', async () => {
    const ctx = base()
    ctx.emptyPageSnaps.set('tab', 1)
    const read = vi.fn().mockResolvedValueOnce({ snapshot: '', refs: [] })
      .mockResolvedValueOnce({ error: '原生标签页不可用' })
    const result = JSON.parse((await handleNavTools({ ...ctx,
      readBrowserPage: read, getBrowserState: async () => ({ url: 'https://example.com' }),
      callProtocol: async () => ({}),
    }))!)
    expect(result).toEqual({ ok: false, url: 'https://example.com', error: '原生标签页不可用' })
    expect(result.hint).toBeUndefined()
  })
})
