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
