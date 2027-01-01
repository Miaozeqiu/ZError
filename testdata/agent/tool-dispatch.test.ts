import { siteNavigationFor } from '../../src/services/browser/siteCapabilities'
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_PRIMITIVE_TOOLS } from '../../src/services/agent/toolDefs/browserPrimitiveTools'
import { dispatchBrowserTool } from '../../src/services/agent/browserTools'

/** 这些名字在 executeChatTool 里分发，不进四个浏览器处理器。 */
const handledOutside = new Set([
  'browser_site_graph',
  'browser_workflows',
  'browser_todo',
  'browser_task',
  'read_agent_skill',
  'read_agent_skill_file',
  'list_agent_skills',
  'write_agent_skill_file',
  'reset_agent_skill_file',
])

const mockCtx = (name: string) => {
  const base: Record<string, unknown> = {
    name,
    navigation: siteNavigationFor('https://example.com'),
    args: name === 'browser_wait' ? { until: 'idle', seconds: 1 } : {},
    browserId: 'b1',
    sessionId: 's1',
    role: 'parent',
    policy: { permissionMode: 'ask' },
    loop: { url: 'https://example.com/page', evalPolicy: 'read', recipe: '' },
    wait: async () => {},
    getBrowserState: async () => ({ url: 'https://example.com/page', title: '例' }),
    listAppBrowsers: () => [],
    graphUrlOf: async (_id: string, url: string) => url,
    graphNodeId: () => '',
    isShellNode: () => false,
    readBrowserPage: async () => ({
      url: 'https://example.com/page',
      snapshot: '- button "打开" [ref=e1]',
      refs: [{ id: 'e1' }],
    }),
    currentUrl: async () => 'https://example.com/page',
    liveHref: async () => 'https://example.com/page',
    peekAppBrowserUrl: () => 'https://example.com/page',
    emptyPageSnaps: new Map(),
    SPACE_HINT: '空间',
    COURSE_HW_HINT: '',
    siteGraphNodeForUrl: () => null,
    pageHostOf: () => 'example.com',
    pageHostMatches: () => true,
  }
  return new Proxy(base, {
    get(target, key, receiver) {
      if (typeof key === 'string' && !(key in target)) {
        return async () => ({ ok: true, url: 'https://example.com/page', snapshot: '', refs: [] })
      }
      return Reflect.get(target, key, receiver)
    },
  })
}


describe('浏览器工具都能分发', () => {
  it('快照工具的使用说明只推荐已声明的参数', () => {
    const def = BROWSER_PRIMITIVE_TOOLS.find(t => t.function.name === 'browser_get_page')!.function
    expect(def.parameters.properties).toEqual({
      account_goal: { type: 'string', enum: ['logout', 'login_then_logout'], description: expect.any(String) },
    })
    expect(def.parameters.required || []).toEqual([])
    expect(def.description).not.toMatch(/frame 可填/)
  })

  it('导航交给浏览器后立即通知工作区，失败时不通知', async () => {
    const url = 'https://example.com/next'
    const navigate = vi.fn().mockResolvedValue(undefined)
    const onNavigation = vi.fn()
    const syncPeekedUrl = vi.fn()
    const ctx = Object.assign(mockCtx('browser_navigate'), {
      args: { url },
      resolveChaoxingLoginUrl: (target: string) => target,
      navigateBrowserView: navigate,
      evalBrowserView: async () => url,
      onNavigation,
      syncPeekedUrl,
      wait: async () => { expect(onNavigation).toHaveBeenCalledOnce() },
    })
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: true, url })
    expect(navigate).toHaveBeenCalledWith('b1', url)
    expect(onNavigation).toHaveBeenCalledOnce()
    expect(syncPeekedUrl).toHaveBeenCalledExactlyOnceWith('b1', url)

    onNavigation.mockClear()
    navigate.mockRejectedValueOnce(new Error('无法打开网页'))
    await expect(dispatchBrowserTool(ctx)).rejects.toThrow('无法打开网页')
    expect(onNavigation).not.toHaveBeenCalled()
    expect(syncPeekedUrl).toHaveBeenCalledOnce()
  })

  it('原生导航用实际网址确认重定向，不在即将销毁的页面上执行脚本', async () => {
    const from = 'http://localhost:1420/browser-home.html'
    const url = 'https://i.chaoxing.com/'
    const landed = 'https://passport2.chaoxing.com/login'
    const getBrowserState = vi.fn().mockResolvedValueOnce({ url: from }).mockResolvedValue({ url: landed })
    const evalBrowserView = vi.fn(), liveHref = vi.fn()
    const ctx = Object.assign(mockCtx('browser_navigate'), {
      args: { url }, nativeNavigation: true, currentUrl: async () => from, getBrowserState, evalBrowserView, liveHref,
      navigateBrowserView: vi.fn(), peekAppBrowserUrl: () => url, pageHostMatches: (value: string) => value === landed,
    })
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: true, url: landed })
    expect(getBrowserState).toHaveBeenCalledTimes(2)
    expect(evalBrowserView).not.toHaveBeenCalled()
    expect(liveHref).not.toHaveBeenCalled()
  })

  it('原生导航慢于八秒时只等真实回执，既不重发也不采信预填网址', async () => {
    const from = 'http://localhost:1420/browser-home.html'
    const url = 'https://i.chaoxing.com/'
    const landed = 'https://i.chaoxing.com/base'
    let elapsed = 0
    const navigateBrowserView = vi.fn(), syncPeekedUrl = vi.fn()
    const ctx = Object.assign(mockCtx('browser_navigate'), {
      args: { url }, nativeNavigation: true, currentUrl: async () => from,
      getBrowserState: async () => ({ url: elapsed >= 10_000 ? landed : from }),
      wait: async (ms: number) => { elapsed += ms }, navigateBrowserView, syncPeekedUrl,
      peekAppBrowserUrl: () => url, pageHostMatches: (value: string) => value === landed || value === url,
    })
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: true, url: landed })
    expect(elapsed).toBeLessThan(11_000)
    expect(navigateBrowserView).toHaveBeenCalledOnce()
    expect(syncPeekedUrl).toHaveBeenCalledExactlyOnceWith('b1', landed)
  })

  it('原生导航一直没有跳转时在上限内停止，不将目标地址记为已到达', async () => {
    const from = 'http://localhost:1420/browser-home.html'
    const url = 'https://i.chaoxing.com/'
    let elapsed = 0
    const navigateBrowserView = vi.fn(), syncPeekedUrl = vi.fn()
    const ctx = Object.assign(mockCtx('browser_navigate'), {
      args: { url }, nativeNavigation: true, currentUrl: async () => from,
      getBrowserState: async () => ({ url: from }), wait: async (ms: number) => { elapsed += ms },
      navigateBrowserView, syncPeekedUrl, peekAppBrowserUrl: () => url, pageHostMatches: (value: string) => value === url,
    })
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: false, url: from })
    expect(elapsed).toBe(20_000)
    expect(navigateBrowserView).toHaveBeenCalledOnce()
    expect(syncPeekedUrl).not.toHaveBeenCalled()
  })

  it('注册过的 browser_* 不会回未知工具', async () => {
    const names = [...BROWSER_PRIMITIVE_TOOLS.map((tool) => tool.function.name)]
      .filter((name) => name.startsWith('browser_') && !handledOutside.has(name))
    const unknown: string[] = []
    for (const name of names) {
      try {
        const raw = await dispatchBrowserTool(mockCtx(name))
        if (raw.includes('未知浏览器工具')) unknown.push(name)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('未知浏览器工具')) unknown.push(name)
      }
    }
    expect(unknown).toEqual([])
    expect(names).toContain('browser_get_state')
  })

  it('在所有测试平台核对 Windows 合成语音工具的分发和权限', async () => {
    const missingOrigin = mockCtx('browser_speech_input')
    missingOrigin.args = { action: 'status' }
    expect(JSON.parse(await dispatchBrowserTool(missingOrigin))).toMatchObject({
      ok: false,
      reason: 'invalid',
      error: '请指定操作和当前网页来源',
    })

    const ctx = mockCtx('browser_speech_input')
    ctx.policy = { permissionMode: 'strict' }
    ctx.args = { action: 'arm', origin: 'https://example.com' }
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: false, denied: true })

    ctx.policy = { permissionMode: 'ask' }
    ctx.role = 'explore'
    ctx.args = { action: 'status', origin: 'https://example.com' }
    expect(JSON.parse(await dispatchBrowserTool(ctx))).toMatchObject({ ok: false, denied: true })
  })
})
