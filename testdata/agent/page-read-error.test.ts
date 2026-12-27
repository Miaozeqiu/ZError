import { describe, expect, it, vi } from 'vitest'
import { handleNavTools } from '../../src/services/agent/tools/nav'

// 只验证快照和页面通道，避免真实 Open 请求影响结果或测试耗时。
vi.mock('../../src/services/agent/websiteRepository', () => ({
  experienceHostForPage: vi.fn(async () => 'example.com'),
}))
vi.mock('../../src/services/browser/siteGraph', () => ({ siteGraphAgentSnap: () => undefined }))

const base = () => ({
  name: 'browser_get_page', args: {}, browserId: 'tab', sessionId: 'session',
  currentUrl: async () => 'https://example.com', graphUrlOf: async () => 'https://example.com',
  graphNodeId: () => '', siteGraphNodeForUrl: () => null, navigation: { isShell: () => false },
  emptyPageSnaps: new Map<string, number>(),
})

describe('页面读取与通道错误', () => {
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
  it.each([{ protectedSnapshot: true }, { captcha: true }, { httpStatus: 403 }, { frames: [{}] }, { iframes: [{}] }])(
    '受保护、拒绝访问和有框架的页面不执行空文档探测 %o', async fields => {
      const wait = vi.fn()
      const page = { url: 'https://example.com', snapshot: '', refs: [], ...fields }
      const readBrowserPage = vi.fn().mockResolvedValue(page)
      await handleNavTools({ ...base(), readBrowserPage, wait, getBrowserState: async () => page })
      expect(readBrowserPage).toHaveBeenCalledOnce()
      expect(wait).not.toHaveBeenCalled()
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
