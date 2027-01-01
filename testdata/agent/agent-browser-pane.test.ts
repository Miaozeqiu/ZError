// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { screenshotBrowserView } from '../../src/services/browser/appBrowser'
const native = vi.hoisted(() => ({ ensure: vi.fn(), hide: vi.fn(), show: vi.fn(), bounds: vi.fn(), close: vi.fn(), control: vi.fn(), audio: vi.fn(), rect: { x: 300, y: 100, width: 800, height: 450 } }))
const state = vi.hoisted(() => ({} as Record<string, any>))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue({ dialog: null }) }))
vi.mock('../../src/services/agent/chatStore', async () => {
  const { ref } = await import('vue')
  state.activeId = ref('chat-one')
  state.chat = ref({ id: 'chat-one', browserId: 'tab-one', messages: [] })
  return { activeChat: state.chat, activeChatId: state.activeId, ensureNewChatDraft: vi.fn(), patchSession: vi.fn() }
})
vi.mock('../../src/services/agent/agentBrowser', async () => {
  const { ref } = await import('vue')
  state.expanded = ref(false)
  state.idle = ref(false)
  state.tab = ref({ id: 'tab-one', title: '测试网页', url: 'https://example.com', zoom: 1 })
  return {
    agentBrowserExpanded: state.expanded, currentAgentBrowser: state.tab, currentAgentBrowsers: ref([state.tab.value]),
    currentAgentBrowserOpen: ref(true), currentBrowserSessionIdle: state.idle, agentBrowserHasTasks: ref(false), suspendAgentBrowsers: vi.fn(),
    ensureAgentBrowser: native.ensure, startAgentBrowserWorkspace: vi.fn().mockResolvedValue(undefined),
    bindChatBrowser: vi.fn(), discardChatBrowser: native.close, refreshAgentBrowsers: vi.fn(),
  }
})
vi.mock('../../src/services/browser/appBrowser', async () => {
  const { ref } = await import('vue')
  state.audioMuted = ref<Record<string, boolean>>({})
  return {
    browserAudioMuted: state.audioMuted, browserHomeUrl: () => 'about:blank', closeBrowserView: native.close,
    createAppBrowser: vi.fn(), goBackBrowserView: vi.fn(), goForwardBrowserView: vi.fn(),
    hideAllBrowserViews: native.hide, hostBounds: () => ({ ...native.rect }),
    hostnameOf: () => 'example.com', isBrowserHome: () => false, isCefEngine: async () => false,
    listenBrowserLoad: vi.fn().mockResolvedValue(() => undefined),
    navigateBrowserView: vi.fn(), normalizeBrowserUrl: (url: string) => url, patchAppBrowser: vi.fn(),
    reloadBrowserView: vi.fn(), removeAppBrowser: vi.fn(), screenshotBrowserView: vi.fn().mockResolvedValue({ image: 'data:image/png;base64,AA==' }),
    setBrowserAudioMuted: native.audio, setBrowserBounds: native.bounds, setBrowserZoom: vi.fn(), showBrowserView: native.show,
  }
})
vi.mock('../../src/services/browser/capabilities', () => ({ browserCapabilities: async () => ({ secureFill: true, audioMute: true }) }))
vi.mock('../../src/services/app/environmentDetector', () => ({ isTauriEnvironment: () => true }))
vi.mock('../../src/services/browser/control', async () => {
  const { ref } = await import('vue')
  state.userControl = ref(false)
  return { userControlsBrowser: () => state.userControl.value, setBrowserControl: native.control }
})
vi.mock('../../src/components/browser/BrowserAgentWatchBar.vue', () => ({ default: { render: () => null } }))
vi.mock('../../src/services/agent/cursorBridge', () => ({ startCursorBridge: vi.fn() }))
import AgentBrowserPane from '../../src/views/agentChat/AgentBrowserPane.vue'

describe('浏览器小窗原生视图生命周期', () => {
  let app: App | undefined
  let root: HTMLDivElement
  const props = reactive({ active: true, obscured: false })
  const mount = async () => {
    root = document.createElement('div')
    document.body.append(root)
    app = createApp({ render: () => h(AgentBrowserPane, props) })
    app.mount(root)
    await nextTick()
  }
  const clickToggle = () => (document.querySelector('[aria-controls="agent-browser-screen"]') as HTMLButtonElement).click()
  beforeEach(() => {
    vi.clearAllMocks()
    native.ensure.mockResolvedValue('tab-one')
    native.hide.mockResolvedValue(undefined)
    native.show.mockResolvedValue(undefined)
    native.bounds.mockResolvedValue(undefined)
    native.control.mockResolvedValue(undefined)
    state.audioMuted.value = {}
    state.userControl.value = false
    state.idle.value = false
    native.rect = { x: 300, y: 100, width: 800, height: 450 }
    state.expanded.value = false
    state.activeId.value = 'chat-one'
    state.tab.value = { id: 'tab-one', title: '测试网页', url: 'https://example.com', zoom: 1 }
    props.active = true; props.obscured = false
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => window.setTimeout(fn, 0))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  })
  afterEach(() => { app?.unmount(); app = undefined; root?.remove(); vi.unstubAllGlobals() })

  it('待验证提示只跟随当前标签，不自动接管浏览器', async () => {
    const { observeBrowserVerification, clearBrowserVerification } = await import('../../src/services/browser/engine/verificationHandoff')
    try {
      await mount()
      observeBrowserVerification('tab-one', { captcha: true, protectedSnapshot: true })
      await nextTick()
      expect(root.querySelector('.browser-preview-hint')?.textContent).toContain('登录需验证')
      expect(native.control).not.toHaveBeenCalled()
      expect(state.expanded.value).toBe(false)
      state.tab.value = { ...state.tab.value, id: 'tab-two' }
      await nextTick()
      expect(root.querySelector('.browser-preview-hint')).toBeNull()
    } finally { clearBrowserVerification('tab-one') }
  })

  it('Windows 仅在展开且可见时模糊主界面，收起或被遮挡后立即恢复', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    const blurred = () => document.body.querySelector(':scope > .agent-browser-pane.blur-workspace') !== null
    try {
      await mount()
      expect(blurred()).toBe(false)
      clickToggle()
      await vi.waitFor(() => expect(blurred()).toBe(true))
      props.obscured = true
      await nextTick()
      expect(blurred()).toBe(false)
      props.obscured = false
      await nextTick()
      expect(blurred()).toBe(true)
      props.active = false
      await nextTick()
      expect(blurred()).toBe(false)
      props.active = true
      await nextTick()
      expect(blurred()).toBe(true)
      clickToggle()
      await vi.waitFor(() => expect(state.expanded.value).toBe(false))
      expect(blurred()).toBe(false)
    } finally {
      platform.mockRestore()
    }
  })

  it('任务中展开仅观看，收起后恢复实时预览且不关闭', async () => {
    await mount()
    expect(root.querySelector('.browser-preview')).not.toBeNull()
    expect(native.ensure).not.toHaveBeenCalled()
    clickToggle()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledWith('tab-one'))
    expect(document.body.querySelector('.agent-browser-pane.is-expanded')?.parentElement).toBe(document.body)
    expect(document.body.textContent).toContain('仅观看')
    expect(document.body.textContent).toContain('取得控制权')
    expect(native.bounds).toHaveBeenCalledWith('tab-one', expect.objectContaining({ width: 800, height: 450 }))
    native.hide.mockClear()
    clickToggle()
    await vi.waitFor(() => expect(state.expanded.value).toBe(false))
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({ preview: true })))
    expect(native.close).not.toHaveBeenCalled()
  })

  it('空闲时预览不接管，放大直接可用，点停止后保持仅观看', async () => {
    state.idle.value = true
    native.control.mockImplementation(async (_id, _session, owner) => { state.userControl.value = owner === 'user' })
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    expect(native.control).not.toHaveBeenCalled()
    clickToggle()
    await vi.waitFor(() => expect(document.querySelector('.browser-control-status')?.textContent).toContain('你正在控制'))
    expect(native.control).toHaveBeenCalledWith('tab-one', 'chat-one', 'user', 'idle')
    expect((document.querySelector('.browser-address') as HTMLInputElement).disabled).toBe(false)
    ;(document.querySelector('.browser-stop-control') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.querySelector('.browser-claim-button')?.textContent).toBe('取得控制权'))
    expect(native.control).toHaveBeenCalledTimes(2)
    expect(native.control).toHaveBeenLastCalledWith('tab-one', 'chat-one', 'agent')
  })

  it('展开中任务结束自动交还，开始下一轮后不会抢回控制权', async () => {
    state.expanded.value = true
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    expect(native.control).not.toHaveBeenCalled()
    state.idle.value = true
    await nextTick()
    expect(native.control).toHaveBeenCalledWith('tab-one', 'chat-one', 'user', 'idle')
    state.idle.value = false
    state.userControl.value = false
    await nextTick()
    expect(native.control).toHaveBeenCalledOnce()
  })

  it('原生页面尚未就绪时开始新任务，迟到的显示回调不能接管', async () => {
    state.expanded.value = true
    state.idle.value = true
    let finish!: () => void
    native.show.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    expect(document.querySelector('.browser-claim-button')).toBeNull()
    state.idle.value = false
    finish()
    await nextTick()
    await nextTick()
    expect(native.control).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('仅观看')
  })

  it('放大和收起使用同一个原生视图及渲染尺寸', async () => {
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({
      preview: true,
      layout: expect.objectContaining({ preview: expect.objectContaining({ rendererWidth: 800, rendererHeight: 450 }) }),
    }))
    clickToggle()
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({ preview: false, width: 800, height: 450 })))
    clickToggle()
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({
      preview: true,
      layout: expect.objectContaining({ preview: expect.objectContaining({ rendererWidth: 800, rendererHeight: 450 }) }),
    })))
    expect(native.hide).not.toHaveBeenCalled()
    expect(native.show).toHaveBeenCalledOnce()
    expect(native.ensure).toHaveBeenCalledOnce()
    expect(native.control).not.toHaveBeenCalled()
  })

  it('同一轮放大再收起时保持原有预览位置', async () => {
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    native.bounds.mockClear()
    clickToggle()
    clickToggle()
    await nextTick()
    await nextTick()
    expect(state.expanded.value).toBe(false)
    expect(native.bounds).not.toHaveBeenCalled()
    expect(native.hide).not.toHaveBeenCalled()
  })

  it('模型弹窗只隐藏原生层，保留侧栏和预览，关闭弹窗后恢复同一标签', async () => {
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    const pane = root.querySelector<HTMLElement>('.agent-browser-pane')!
    props.obscured = true
    await vi.waitFor(() => expect(native.hide).toHaveBeenCalled())
    expect(pane.style.display).not.toBe('none')
    expect(pane.hasAttribute('inert')).toBe(true)
    expect(pane.querySelector('.browser-preview-caption')?.textContent).toContain('测试网页')
    expect(screenshotBrowserView).toHaveBeenCalledExactlyOnceWith('tab-one')
    expect(pane.querySelector('img.browser-preview-still')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
    props.obscured = false
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledTimes(2))
    expect(native.show).toHaveBeenLastCalledWith('tab-one')
    expect(pane.querySelector('.browser-preview-still')).toBeNull()
    expect(pane.hasAttribute('inert')).toBe(false)
    expect(native.close).not.toHaveBeenCalled()
  })

  it('截图不阻塞隐藏，切换对话后丢弃晚到的截图', async () => {
    let finish!: (shot: { url: string; image: string }) => void
    vi.mocked(screenshotBrowserView).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    props.obscured = true
    await vi.waitFor(() => expect(native.hide).toHaveBeenCalled())
    state.activeId.value = 'chat-two'
    state.tab.value = { ...state.tab.value, id: 'tab-two' }
    await nextTick()
    finish({ url: 'https://example.com', image: 'data:image/png;base64,AA==' })
    await Promise.resolve()
    await nextTick()
    expect(root.querySelector('.browser-preview-still')).toBeNull()
    expect(screenshotBrowserView).toHaveBeenCalledOnce()
  })

  it('受保护的网页截图失败时保留侧栏，恢复时不显示错误', async () => {
    vi.mocked(screenshotBrowserView).mockRejectedValueOnce(new Error('禁止截图'))
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    props.obscured = true
    await vi.waitFor(() => expect(native.hide).toHaveBeenCalled())
    expect(root.querySelector('.browser-preview-placeholder')).not.toBeNull()
    expect(root.querySelector('.browser-error')).toBeNull()
    props.obscured = false
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledTimes(2))
    expect(root.querySelector('.browser-preview-placeholder')).toBeNull()
  })

  it('离开 Agent 页和弹窗遮挡时隐藏原生层，返回时恢复', async () => {
    state.expanded.value = true
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalled())
    native.hide.mockClear()
    props.active = false
    await vi.waitFor(() => expect(native.hide).toHaveBeenCalled())
    props.active = true
    await vi.waitFor(() => expect(native.show.mock.calls.length).toBeGreaterThan(1))
    native.hide.mockClear()
    props.obscured = true
    await vi.waitFor(() => expect(native.hide).toHaveBeenCalled())
    expect(screenshotBrowserView).not.toHaveBeenCalled()
  })

  it('交还控制权立即更新显示，切换失败后恢复实际状态', async () => {
    state.expanded.value = true
    state.userControl.value = true
    let reject!: (error: Error) => void
    native.control.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalled())
    const stop = document.querySelector('.browser-stop-control') as HTMLButtonElement
    stop.click()
    await nextTick()
    expect(native.control).toHaveBeenCalledWith('tab-one', 'chat-one', 'agent')
    expect(document.querySelector('.browser-control-pill')?.textContent).toContain('仅观看')
    expect(document.querySelector('.browser-control-pill')?.textContent).not.toMatch(/正在切换|正在停止/)
    reject(new Error('切换失败'))
    await vi.waitFor(() => expect(document.querySelector('.browser-control-status')?.textContent).toContain('你正在控制'))
    expect(document.querySelector('.browser-stop-control')?.textContent).toBe('停止')
    expect(document.querySelector('.browser-error')?.textContent).toContain('切换失败')
  })

  it('用户新开标签时等原生注册和显示完成后再查询弹窗，不闪现仅观看报错', async () => {
    state.expanded.value = true
    state.userControl.value = true
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledWith('tab-one'))
    let opened!: (id: string) => void
    native.ensure.mockImplementationOnce(() => new Promise<string>(resolve => { opened = resolve }))
    const ipc = vi.mocked(invoke)
    ipc.mockClear()
    ipc.mockImplementationOnce(async () => {
      if (!native.show.mock.calls.some(([id]) => id === 'tab-two')) throw 'BROWSER_AGENT_CONTROL: 浏览器当前仅供观看，请先取得控制权'
      return { dialog: { id: 'confirm', kind: 'confirm', message: '继续浏览？' } }
    })
    state.tab.value = { id: 'tab-two', title: '导航', url: 'about:blank', zoom: 1 }
    await vi.waitFor(() => expect(opened).toBeDefined())
    expect(document.querySelector('.browser-control-status')?.textContent).toContain('你正在控制')
    expect(document.querySelector('.browser-error')).toBeNull()
    expect(ipc).not.toHaveBeenCalled()
    opened('tab-two')
    await vi.waitFor(() => expect(document.querySelector('.browser-dialog')?.textContent).toContain('继续浏览？'))
    expect(ipc).toHaveBeenCalledExactlyOnceWith('browser_user_dialog', { id: 'tab-two' })
    expect(native.control).not.toHaveBeenCalled()
  })

  it('仅观看时网页输入不自动接管，导航控件只有显式接管成功后才启用', async () => {
    state.expanded.value = true
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalled())
    const host = document.querySelector('.browser-host')!
    for (const name of ['pointerover', 'mousemove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'dragstart', 'dragover', 'drop']) {
      host.dispatchEvent(new Event(name, { bubbles: true, cancelable: true }))
    }
    await nextTick()
    expect(native.control).not.toHaveBeenCalled()
    const address = document.querySelector('.browser-address') as HTMLInputElement
    expect(document.querySelector('[aria-label="浏览器工具栏"]')).toBeNull()
    expect(getComputedStyle(document.querySelector('.browser-tabs')!).display).not.toBe('none')
    expect(getComputedStyle(address.closest('form')!).display).not.toBe('none')
    expect(address.disabled).toBe(true)
    expect((document.querySelector('[aria-label="刷新"]') as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('.browser-tabs')?.getAttribute('aria-disabled')).toBe('true')
    expect(document.querySelector('.browser-claim-button')?.hasAttribute('disabled')).toBe(false)
    let acknowledge!: () => void
    native.control.mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = () => { state.userControl.value = true; resolve() } }))
    ;(document.querySelector('.browser-claim-button') as HTMLButtonElement).click()
    await nextTick()
    expect(native.control).toHaveBeenCalledWith('tab-one', 'chat-one', 'user')
    expect(address.disabled).toBe(true)
    acknowledge()
    await vi.waitFor(() => expect(address.disabled).toBe(false))
    expect(document.querySelector('.browser-tabs')?.getAttribute('aria-disabled')).toBe('false')
    native.control.mockImplementationOnce(async () => { state.userControl.value = false })
    ;(document.querySelector('.browser-stop-control') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(address.disabled).toBe(true))
    expect(native.control).toHaveBeenLastCalledWith('tab-one', 'chat-one', 'agent')
  })

  it('WebView2 默认静音，仅观看时也可以开启或关闭声音', async () => {
    state.expanded.value = true
    native.audio.mockImplementation(async (id: string, muted: boolean) => {
      state.audioMuted.value[id] = muted
    })
    await mount()
    await vi.waitFor(() => expect(document.querySelector('button[aria-label="开启声音"]')).not.toBeNull())
    const audio = document.querySelector<HTMLButtonElement>('button[aria-label="开启声音"]')!
    expect(audio.disabled).toBe(false)
    expect(audio.closest('[inert]')).toBeNull()
    expect(audio.getAttribute('aria-pressed')).toBe('true')
    audio.click()
    await vi.waitFor(() => expect(audio.getAttribute('aria-label')).toBe('关闭声音'))
    expect(native.audio).toHaveBeenLastCalledWith('tab-one', false)
    state.userControl.value = true
    await nextTick()
    expect(audio.getAttribute('aria-label')).toBe('关闭声音')
    audio.click()
    await vi.waitFor(() => expect(audio.getAttribute('aria-label')).toBe('开启声音'))
    expect(native.audio).toHaveBeenLastCalledWith('tab-one', true)
    expect(native.control).not.toHaveBeenCalled()
  })

  it('连续缩放只更新尺寸，不重复打开、显示或进入加载态，最终使用最新尺寸', async () => {
    state.expanded.value = true
    await mount()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledOnce())
    let finish!: () => void
    native.bounds.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    native.rect.width = 900
    window.dispatchEvent(new Event('resize'))
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({ width: 900 })))
    expect(document.querySelector('.browser-opening')).toBeNull()
    native.rect.width = 1100
    window.dispatchEvent(new Event('resize'))
    finish()
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({ width: 1100,
      layout: expect.objectContaining({ paddingRatio: 0.07, compactBreakpoint: 760 }),
    })))
    expect(native.ensure).toHaveBeenCalledOnce()
    expect(native.show).toHaveBeenCalledOnce()
  })

  it('创建过程收起小窗，晚到结果只能用于收起状态的预览', async () => {
    let resolve!: (id: string) => void
    native.ensure.mockImplementationOnce(() => new Promise<string>(done => { resolve = done }))
    await mount()
    clickToggle()
    await vi.waitFor(() => expect(native.ensure).toHaveBeenCalled())
    native.hide.mockClear()
    clickToggle()
    await nextTick()
    resolve('tab-one')
    await vi.waitFor(() => expect(native.bounds).toHaveBeenLastCalledWith('tab-one', expect.objectContaining({ preview: true })))
    expect(native.bounds.mock.calls.every(([, bounds]) => bounds.preview === true)).toBe(true)
    expect(state.expanded.value).toBe(false)
  })

  it('同步窗口位置时切换对话，不把上一份对话的网页显示回来', async () => {
    let finishBounds!: () => void
    native.bounds.mockImplementationOnce(() => new Promise<void>(done => { finishBounds = done }))
    await mount()
    clickToggle()
    await vi.waitFor(() => expect(native.bounds).toHaveBeenCalled())
    state.activeId.value = 'chat-two'
    state.tab.value = { id: 'tab-two', title: '另一个网页', url: 'https://example.org', zoom: 1 }
    native.ensure.mockResolvedValue('tab-two')
    await nextTick()
    finishBounds()
    await vi.waitFor(() => expect(native.show).toHaveBeenCalledWith('tab-two'))
    expect(native.show).not.toHaveBeenCalledWith('tab-one')
  })
})
