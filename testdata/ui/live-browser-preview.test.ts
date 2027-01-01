// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
const test = vi.hoisted(() => ({
  selected: undefined as any, expanded: undefined as any, sessionId: undefined as any, open: undefined as any,
  bounds: vi.fn(), show: vi.fn(), hide: vi.fn(), ensure: vi.fn(), control: vi.fn(), screenshot: vi.fn(),
}))
vi.mock('../../src/services/agent/chatStore', () => ({
  activeChat: { __v_isRef: true, value: { id: 'chat-1', messages: [] } }, activeChatId: { __v_isRef: true, get value() { return test.sessionId.value } },
  createChat: () => ({ id: 'chat-1' }), patchSession: vi.fn(),
}))
vi.mock('../../src/services/agent/agentBrowser', () => ({
  agentBrowserExpanded: { __v_isRef: true, get value() { return test.expanded.value }, set value(value) { test.expanded.value = value } },
  currentAgentBrowser: { __v_isRef: true, get value() { return test.selected.value } }, currentAgentBrowsers: { __v_isRef: true, value: [] },
  currentAgentBrowserOpen: { __v_isRef: true, get value() { return test.open.value } },
  agentBrowserHasTasks: { __v_isRef: true, value: false },
  currentBrowserSessionIdle: { __v_isRef: true, value: false },
  bindChatBrowser: vi.fn(), browserIdsForChat: () => [], ensureAgentBrowser: test.ensure,
  refreshAgentBrowsers: vi.fn(), startAgentBrowserWorkspace: async () => {},
}))
vi.mock('../../src/services/browser/appBrowser', () => ({
  browserAudioMuted: { __v_isRef: true, value: {} }, browserHomeUrl: () => 'about:blank', hostnameOf: (url: string) => url,
  closeBrowserView: vi.fn(), createAppBrowser: vi.fn(), goBackBrowserView: vi.fn(), goForwardBrowserView: vi.fn(),
  hideAllBrowserViews: test.hide, isBrowserHome: () => false, isCefEngine: async () => true,
  listenBrowserLoad: async () => () => {},
  navigateBrowserView: vi.fn(), normalizeBrowserUrl: (url: string) => url, patchAppBrowser: vi.fn(), reloadBrowserView: vi.fn(),
  removeAppBrowser: vi.fn(), screenshotBrowserView: test.screenshot, setBrowserAudioMuted: vi.fn(),
  setBrowserBounds: test.bounds, setBrowserZoom: vi.fn(), showBrowserView: test.show,
  hostBounds: (element: HTMLElement | null, mode?: string) => !element ? null
    : mode === 'preview' && element.matches('.browser-preview-frame > .browser-preview-screen')
      ? { x: 900, y: 100, width: 224, height: 126 } : { x: 80, y: 44, width: 1200, height: 700 },
}))
vi.mock('../../src/services/app/environmentDetector', () => ({ isTauriEnvironment: () => true }))
vi.mock('../../src/services/browser/control', () => ({ setBrowserControl: test.control, userControlsBrowser: () => false }))
vi.mock('../../src/services/agent/cursorBridge', () => ({ startCursorBridge: vi.fn() }))
vi.mock('../../src/views/agentChat/AgentTaskHistory.vue', () => ({ default: { render: () => null } }))
vi.mock('../../src/components/browser/BrowserAgentWatchBar.vue', () => ({ default: { render: () => null } }))
import Pane from '../../src/views/agentChat/AgentBrowserPane.vue'
import { alignPreviewFrame } from '../../src/views/agentChat/browserPreview'
let app: App | undefined, root: HTMLElement
const props = reactive({ active: true, obscured: false })
const settle = async () => {
  for (let n = 0; n < 20; n++) await nextTick()
  // Vue finishes enter transitions after two animation frames even in jsdom.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  for (let n = 0; n < 10; n++) await nextTick()
}
const mount = async () => {
  root = document.createElement('div'); document.body.append(root)
  app = createApp({ render: () => h(Pane, props) }); app.mount(root)
  await settle()
}
beforeEach(() => {
  vi.clearAllMocks()
  test.selected = ref({ id: 'tab-1', title: '测试网页', url: 'https://example.test', zoom: 1 })
  test.expanded = ref(false); test.sessionId = ref('chat-1'); test.open = ref(true)
  test.bounds.mockResolvedValue(undefined); test.show.mockResolvedValue(undefined); test.hide.mockResolvedValue(undefined)
  test.ensure.mockImplementation(async () => test.selected.value?.id)
  test.screenshot.mockResolvedValue({ image: 'data:image/png;base64,AA==' })
  props.active = true; props.obscured = false
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { app?.unmount(); app = undefined; root?.remove(); vi.unstubAllGlobals() })
describe('live native browser miniature', () => {
  it('aligns the frame to physical pixels without drift when resizing or changing displays', () => {
    const button = document.createElement('button')
    const frame = document.createElement('span')
    const screen = document.createElement('span')
    button.append(frame)
    frame.append(screen)
    button.getBoundingClientRect = () => new DOMRect(1054, 82.8, 223, 160)
    frame.getBoundingClientRect = () => new DOMRect(1054.4, 83.2, 223.2, 126.25)
    screen.getBoundingClientRect = () => new DOMRect(1055.2, 84, 221.6, 124.65)
    alignPreviewFrame(screen, 1.25)
    expect(parseFloat(frame.style.left)).toBeCloseTo(0.4)
    expect(parseFloat(frame.style.top)).toBeCloseTo(0.4)
    expect(parseFloat(frame.style.width)).toBeCloseTo(223.2)
    const first = frame.style.cssText
    alignPreviewFrame(screen, 1.25)
    expect(frame.style.cssText).toBe(first)

    // 232 × 130.5 physical pixels at the compact breakpoint.
    button.getBoundingClientRect = () => new DOMRect(579, 82.85, 234 / 1.75, 100)
    frame.getBoundingClientRect = () => new DOMRect(579, 82.84822, 234 / 1.75, 132.5 / 1.75)
    screen.getBoundingClientRect = () => new DOMRect(579.57, 83.41965, 232 / 1.75, 130.5 / 1.75)
    alignPreviewFrame(screen, 1.75)
    expect(parseFloat(frame.style.height) * 1.75).toBeCloseTo(133)

    button.getBoundingClientRect = () => new DOMRect(701, 83, 189, 150)
    frame.getBoundingClientRect = () => new DOMRect(701, 83, 189, 107.19)
    screen.getBoundingClientRect = () => new DOMRect(702, 84, 187, 105.19)
    alignPreviewFrame(screen, 1)
    expect([frame.style.left, frame.style.top, frame.style.width]).toEqual(['0px', '0px', '189px'])
  })

  it('keeps fractional preview bounds for native DPI conversion without changing the expanded viewport', async () => {
    const { hostBounds } = await vi.importActual<typeof import('../../src/services/browser/appBrowser')>('../../src/services/browser/appBrowser')
    const screen = document.createElement('span')
    screen.getBoundingClientRect = () => new DOMRect(956.8, 84.8, 221.6, 124.65)
    expect(hostBounds(screen, 'preview')).toEqual({ x: 956.8, y: 84.8, width: 221.6, height: 124.65 })
    expect(hostBounds(screen)).toEqual({ x: 957, y: 85, width: 222, height: 125 })
    screen.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
    expect(hostBounds(screen, 'preview')).toBeNull()
  })

  it('shows the real browser in preview bounds without screenshots or transferring control', async () => {
    await mount()
    expect(test.bounds).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({
      x: 900, y: 100, width: 224, height: 126, preview: true,
      layout: expect.objectContaining({
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        preview: expect.objectContaining({ wideWidth: 252, mediumWidth: 210, compactWidth: 150 }),
      }),
    }))
    expect(test.show).toHaveBeenCalledWith('tab-1')
    expect(document.querySelector('.browser-preview img')).toBeNull()
    expect(test.screenshot).not.toHaveBeenCalled()
    expect(test.control).not.toHaveBeenCalled()
  })

  it('expands and collapses the same live tab, restoring miniature anchors', async () => {
    await mount()
    root.querySelector<HTMLButtonElement>('.browser-preview')!.click(); await settle()
    expect(test.expanded.value).toBe(true)
    expect(test.bounds).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({ width: 1200, preview: false, layout: expect.any(Object) }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await settle()
    expect(test.expanded.value).toBe(false)
    expect(test.bounds).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({
      x: 900, y: 100, width: 224, height: 126, preview: true,
      layout: expect.objectContaining({
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        preview: expect.objectContaining({ wideWidth: 252, mediumWidth: 210, compactWidth: 150 }),
      }),
    }))
    expect(test.show).toHaveBeenCalledTimes(1)
    expect(test.control).not.toHaveBeenCalled()
    expect(test.screenshot).not.toHaveBeenCalled()
  })

  it('hides the native layer behind dialogs and switches to the selected chat browser', async () => {
    await mount()
    props.obscured = true; await settle()
    expect(test.hide).toHaveBeenCalled()
    expect(test.screenshot).toHaveBeenCalledWith('tab-1')
    const shownBefore = test.show.mock.calls.length
    test.selected.value = { id: 'tab-2', url: 'https://other.test' }; await settle()
    expect(test.show.mock.calls.length).toBe(shownBefore)
    props.obscured = false; await settle()
    expect(test.bounds).toHaveBeenLastCalledWith('tab-2', expect.objectContaining({ preview: true }))
    expect(test.show).toHaveBeenLastCalledWith('tab-2')
  })

  it('does not show a late native view after a dialog has covered the miniature', async () => {
    let release: () => void = () => {}
    test.bounds.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    await mount()
    props.obscured = true; await settle()
    release(); await settle()
    expect(test.show).not.toHaveBeenCalled()
    expect(test.hide).toHaveBeenCalled()
  })

  it('waits for the sidebar entrance before displaying the native page at its final coordinates', async () => {
    props.active = false
    await mount()
    expect(test.show).not.toHaveBeenCalled()
    props.active = true
    await nextTick()
    expect(test.show).not.toHaveBeenCalled()
    await settle()
    expect(test.bounds).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({ preview: true, x: 900 }))
    expect(test.show).toHaveBeenLastCalledWith('tab-1')
  })

  it('opens and shows the first tab from the sidebar without expanding it', async () => {
    test.selected.value = null
    test.open.value = false
    props.active = false
    let finishOpening!: (id: string) => void
    test.ensure.mockImplementation(() => new Promise<string>(resolve => {
      finishOpening = id => {
        test.selected.value = { id, title: '导航', url: 'about:blank', zoom: 1 }
        resolve(id)
      }
    }))
    await mount()
    expect(test.ensure).not.toHaveBeenCalled()
    expect(test.show).not.toHaveBeenCalled()
    props.active = true
    await vi.waitFor(() => expect(test.ensure).toHaveBeenCalledWith('chat-1'))
    expect(root.textContent).toContain('正在打开浏览器')
    expect(test.show).not.toHaveBeenCalled()
    finishOpening('tab-new')
    test.ensure.mockResolvedValue('tab-new')
    await settle()
    expect(test.bounds).toHaveBeenLastCalledWith('tab-new', expect.objectContaining({ preview: true, x: 900 }))
    expect(test.show).toHaveBeenCalledExactlyOnceWith('tab-new')
    expect(test.expanded.value).toBe(false)
    expect(test.control).not.toHaveBeenCalled()
  })

  it('restores a remembered tab from the sidebar when its native view is closed', async () => {
    test.open.value = false
    await mount()
    expect(test.ensure).toHaveBeenCalledWith('chat-1')
    expect(test.bounds).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({ preview: true }))
    expect(test.show).toHaveBeenCalledExactlyOnceWith('tab-1')
    expect(test.expanded.value).toBe(false)
  })
})
