import { describe, expect, it, vi } from 'vitest'
import { handlePageTools } from '../../src/services/agent/tools/page'
import { handleActTools } from '../../src/services/agent/tools/act'
import { describeActivity } from '../../src/services/agent/activity'
import * as engine from '../../src/services/browser/engine'
import { locatorFromCache, rememberPageRefs } from '../../src/services/browser/engine/refs'

describe('浏览器工具的观测与执行边界', () => {
  it('明确报告滚动没有位移，不把边界当作列表结束，也不自动改动其他容器', async () => {
    const observe = vi.spyOn(engine, 'observedJson').mockImplementation(async (_id, receipt) => JSON.stringify(receipt))
    try {
      const runElementAction = vi.fn()
        .mockResolvedValueOnce({ ok: true, deltaX: 0, deltaY: 0 })
        .mockResolvedValueOnce({ ok: true, deltaX: 5, deltaY: 0 })
        .mockResolvedValueOnce({ ok: false, error: '无法定位容器' })
      const scroll = async () => JSON.parse((await handleActTools({ name: 'browser_scroll',
        args: { horizontal: 5 }, browserId: 'list-tab', runElementAction }))!)
      const stopped = await scroll()
      expect(stopped).toMatchObject({ ok: true, scrolled: false, hint: expect.stringContaining('没有移动') })
      expect(stopped.hint).not.toContain('到底')
      expect(describeActivity('browser_scroll', {}, 'done', stopped).label).toContain('没有移动')
      expect(await scroll()).toEqual({ ok: true, deltaX: 5, deltaY: 0 })
      expect(await scroll()).toEqual({ ok: false, error: '无法定位容器' })
      expect(runElementAction).toHaveBeenCalledTimes(3)
    } finally { observe.mockRestore() }
  })
  it('截图不会刷新并暗中作废模型已知 ref', async () => {
    rememberPageRefs('shot-tab', [{ id: 'e10', role: 'button', name: '提交', locator: { by: 'role', value: 'button', name: '提交', backend: 17 } }])
    const read = vi.fn(async () => { throw new Error('截图不应采集快照') })
    const result = JSON.parse((await handlePageTools({
      name: 'browser_screenshot', browserId: 'shot-tab',
      getBrowserState: async () => ({ url: 'https://example.com' }),
      collectPageCaptchaHits: async () => [], screenshotBrowserView: async () => ({ image: 'data:image/png;base64,AA' }),
      materializeCaptchaImages: async () => ({ images: [], maxlength: 0 }), captchaScreenshotHint: () => '',
      readBrowserPage: read,
    }))!)
    expect(result.ok).toBe(true)
    expect(read).not.toHaveBeenCalled()
    expect(locatorFromCache('shot-tab', 'e10')?.backend).toBe(17)
  })

  it('按键仅发送一次，并返回动作后的观测', async () => {
    const protocol = vi.fn(async () => ({ ok: true }))
    const result = JSON.parse((await handleActTools({
      name: 'browser_press', args: { key: 'Enter' }, browserId: 'search-tab',
      currentUrl: async () => 'https://example.com', callProtocol: protocol, asObject: (v: unknown) => v,
      observeAfterClick: async (_id: string, result: object) => ({ ...result, snapshot: '搜索结果' }),
    }))!)
    expect(protocol).toHaveBeenCalledExactlyOnceWith('search-tab', 'press', { key: 'Enter' })
    expect(result.snapshot).toBe('搜索结果')
  })
})
