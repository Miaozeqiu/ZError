// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  opened: undefined as undefined | ((event: { payload: any }) => void),
  closeRequested: undefined as undefined | ((event: { payload: { id: string; openerId: string } }) => void),
  state: undefined as undefined | ((event: { payload: { id: string; url: string; title: string | null } }) => void),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }))
vi.mock('../../src/services/platform/panelAccess', () => ({ agentWatchBusy: vi.fn(() => false) }))
vi.mock('../../src/services/browser/appBrowser', () => {
  let serial = 0
  const list = () => JSON.parse(localStorage.getItem('test-tabs') || '[]')
  return {
    listAppBrowsers: list,
    saveTemporaryBrowsers: vi.fn(),
    browserHomeUrl: () => 'https://app.local/browser-home.html',
    isBrowserHome: (url: string) => !url || url.endsWith('browser-home.html'),
    closeBrowserView: vi.fn().mockResolvedValue(undefined),
    removeAppBrowser: (id: string) => localStorage.setItem('test-tabs', JSON.stringify(list().filter((tab: any) => tab.id !== id))),
    createAppBrowser: (input: any) => {
      const tab = { id: `tab-${++serial}`, zoom: 1, ...input }
      localStorage.setItem('test-tabs', JSON.stringify([...list(), tab]))
      return tab
    },
    patchAppBrowser: (id: string, patch: any) => localStorage.setItem('test-tabs', JSON.stringify(list().map((tab: any) => tab.id === id ? { ...tab, ...patch } : tab))),
    setSelectedBrowserId: vi.fn(),
    openBrowserView: (id: string, url: string, bounds: any, hidden: boolean) => native.invoke('browser_open', { id, url, ...bounds, hidden }),
    listenBrowserLoad: async () => () => undefined,
    listenBrowserState: (handler: any) => native.listen('app-browser-state', (event: any) => handler(event.payload)),
    listenBrowserOpened: (handler: any) => native.listen('app-browser-opened', (event: any) => handler(event.payload)),
    listenBrowserCloseRequested: (handler: any) => native.listen('app-browser-close-requested', (event: any) => handler(event.payload)),
  }
})

vi.mock('../../src/services/platform', () => ({ dropAllWatchQueues: vi.fn() }))
vi.mock('../../src/services/agent/chatWatch', () => ({ stopWatchFor: vi.fn() }))
vi.mock('../../src/services/agent/agentWait', () => ({ wakeAgentWait: vi.fn() }))
vi.mock('../../src/services/agent/debugLog', () => ({ writeBrowserTranscript: vi.fn() }))
import { activeChat, activeId, chatAborts, chatSessions, commitNewChatDraft, createChat, ensureBrowserChat, ensureNewChatDraft, selectChat, sessions } from '../../src/services/agent/chatStore'
import { applyBrowserControl, browserControlState, setBrowserControl } from '../../src/services/browser/control'
import { listAppBrowsers, saveTemporaryBrowsers } from '../../src/services/browser/appBrowser'
import {
  agentBrowserExpanded, bindChatBrowser, browserIdsForChat, currentAgentBrowsers, currentBrowserSessionIdle,
  ensureAgentBrowser, startAgentBrowserWorkspace, retainCliBrowser, agentBrowserHasTasks, suspendAgentBrowsers,
} from '../../src/services/agent/agentBrowser'
import { assembleAgentTools, availableAgentTools } from '../../src/services/agent/tools'
import { buildAgentSystemPrompt } from '../../src/services/agent/prompts'
import { registerPackageWait } from '../../src/services/agent/websiteRuntime/submissionWait'
import { clearTurnQueue, pauseUnsentTurn, pendingTurns } from '../../src/services/agent/turnInbox'
import { agentWatchBusy } from '../../src/services/platform/panelAccess'

describe('统一 Agent 浏览器工作区', () => {
  beforeEach(() => {
    localStorage.clear()
    for (const key of Object.keys(browserControlState)) delete browserControlState[key]
    chatAborts.clear()
    vi.mocked(agentWatchBusy).mockReset()
    sessions.value = []
    activeId.value = null
    native.invoke.mockReset().mockResolvedValue(undefined)
    native.listen.mockImplementation(async (name, handler) => {
      if (name === 'app-browser-opened') native.opened = handler
      if (name === 'app-browser-close-requested') native.closeRequested = handler
      if (name === 'app-browser-state') native.state = handler
      return () => undefined
    })
  })

  it('控制权按当前对话判断，空闲交还保留暂停的消息', async () => {
    const other = createChat()
    const chat = createChat()
    chatAborts.set(other.id, new AbortController())
    expect(currentBrowserSessionIdle.value).toBe(true)
    chatAborts.set(chat.id, new AbortController())
    expect(currentBrowserSessionIdle.value).toBe(false)
    chatAborts.delete(chat.id)
    expect(currentBrowserSessionIdle.value).toBe(true)
    pauseUnsentTurn(chat.id, { text: '等我修改' })
    native.invoke.mockResolvedValueOnce({ sessionId: chat.id, owner: 'user', epoch: 1 })
    await setBrowserControl('tab-test', chat.id, 'user', 'idle')
    expect(pendingTurns(chat.id)).toHaveLength(1)
    clearTurnQueue(chat.id)
  })

  it('同一会话的其它标签仍在监控时不交还控制权', () => {
    const chat = createChat()
    vi.mocked(agentWatchBusy).mockImplementation(id => id === 'video')
    bindChatBrowser(chat.id, 'video')
    bindChatBrowser(chat.id, 'page')
    expect(currentBrowserSessionIdle.value).toBe(false)
  })

  it.each(['native', 'button'])('%s 接管立即停止当前回合，交还不续跑且不影响其它对话', async source => {
    const chat = createChat()
    const other = createChat()
    for (const item of [chat, other]) {
      sessions.value.find(session => session.id === item.id)!.messages.push({
        id: `reply-${item.id}`, role: 'assistant', status: 'streaming', waiting: true, content: '', steps: [],
      })
    }
    const abort = new AbortController()
    const otherAbort = new AbortController()
    chatAborts.set(chat.id, abort)
    chatAborts.set(other.id, otherAbort)
    const user = { sessionId: chat.id, owner: 'user' as const, epoch: 1 }
    if (source === 'native') applyBrowserControl(user)
    else {
      native.invoke.mockResolvedValueOnce(user)
      const switching = setBrowserControl('tab-test', chat.id, 'user')
      expect(abort.signal.aborted).toBe(true) // 不等待原生 IPC 返回
      await switching
    }
    expect(abort.signal.aborted).toBe(true)
    expect(chatAborts.has(chat.id)).toBe(false)
    const reply = sessions.value.find(session => session.id === chat.id)!.messages.at(-1)!
    expect(reply).toMatchObject({ status: 'stopped', waiting: false })
    expect(otherAbort.signal.aborted).toBe(false)
    applyBrowserControl({ sessionId: chat.id, owner: 'agent', epoch: 2 })
    expect(reply.status).toBe('stopped')
    expect(chatAborts.has(chat.id)).toBe(false)
  })

  it('普通对话拥有网页操作和题库工具，搜索和 Skill 无重复声明', () => {
    const tools = assembleAgentTools()
    const names = tools.map(tool => tool.function.name)
    expect(names).toEqual(expect.arrayContaining(['browser_navigate', 'browser_get_page', 'browser_click', 'browser_set_checked', 'browser_finish', 'present_quiz', 'web_search', 'read_agent_skill']))
    expect(new Set(names).size).toBe(names.length)
    expect(availableAgentTools(tools, { enabled: false }).some(tool => tool.function.name === 'web_search')).toBe(false)
    expect(buildAgentSystemPrompt()).toContain('已知网址直接调用 browser_navigate')
  })

  it('打开浏览器前不创建标签；首次调用后台创建，后续复用且不展开小窗', async () => {
    const chat = createChat()
    expect(listAppBrowsers()).toHaveLength(0)
    const [id, same] = await Promise.all([ensureAgentBrowser(chat.id), ensureAgentBrowser(chat.id)])
    expect(native.opened).toBeTypeOf('function')
    const listener = native.listen.mock.calls.findIndex(call => call[0] === 'app-browser-opened')
    const opened = native.invoke.mock.calls.findIndex(call => call[0] === 'browser_open')
    expect(native.listen.mock.invocationCallOrder[listener]).toBeLessThan(native.invoke.mock.invocationCallOrder[opened])
    expect(id).toBe(same)
    expect(activeChat.value?.browserId).toBe(id)
    expect(agentBrowserExpanded.value).toBe(false)
    expect(native.invoke.mock.calls.filter(call => call[0] === 'browser_open')).toHaveLength(1)
    expect(native.invoke).toHaveBeenCalledWith('browser_open', expect.objectContaining({ id, hidden: true }))
    await ensureAgentBrowser(chat.id)
    expect(native.invoke.mock.calls.filter(call => call[0] === 'browser_open')).toHaveLength(1)
  })

  it('隐藏面板时为待验证的登录页保留原生实例，普通标签照常挂起，重复读取不延长保留期', async () => {
    const { closeBrowserView } = await import('../../src/services/browser/appBrowser')
    const { beginPageSnap, rememberPageSnap } = await import('../../src/services/browser/engine/pageSnap')
    const { awaitingBrowserVerification, clearBrowserVerification } = await import('../../src/services/browser/engine/verificationHandoff')
    const chat = createChat()
    const id = await ensureAgentBrowser(chat.id)
    const other = await ensureAgentBrowser(createChat().id)
    const page = { url: 'https://example.org/', title: '', snapshot: '验证', refs: [], captcha: true, protectedSnapshot: true }
    vi.useFakeTimers()
    try {
      const old = beginPageSnap(id)
      const current = beginPageSnap(id)
      expect(rememberPageSnap(id, page, old)).toBe(false)
      expect(awaitingBrowserVerification(id)).toBe(false)
      rememberPageSnap(id, page, current)
      rememberPageSnap(other, { ...page, protectedSnapshot: false })
      expect(awaitingBrowserVerification(id)).toBe(true)
      expect(awaitingBrowserVerification(other)).toBe(false)
      suspendAgentBrowsers(() => true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closeBrowserView).toHaveBeenCalledWith(other)
      expect(closeBrowserView).not.toHaveBeenCalledWith(id)
      await vi.advanceTimersByTimeAsync(299_000)
      rememberPageSnap(id, page)
      expect(await ensureAgentBrowser(chat.id)).toBe(id)
      expect(native.invoke.mock.calls.filter(c => c[0] === 'browser_open' && c[1]?.id === id)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(awaitingBrowserVerification(id)).toBe(false)
      suspendAgentBrowsers(() => true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closeBrowserView).toHaveBeenCalledWith(id)
    } finally { clearBrowserVerification(id); vi.useRealTimers() }
  })

  it('挂起已排队时仍可保留刚发现的验证页面，新的非加载页面才解除保留', async () => {
    const { closeBrowserView } = await import('../../src/services/browser/appBrowser')
    const { rememberPageSnap } = await import('../../src/services/browser/engine/pageSnap')
    const { awaitingBrowserVerification, clearBrowserVerification } = await import('../../src/services/browser/engine/verificationHandoff')
    const id = await ensureAgentBrowser(createChat().id)
    const page = { url: 'https://example.org/', title: '', snapshot: '登录', refs: [], captcha: true, protectedSnapshot: true }
    vi.useFakeTimers()
    try {
      suspendAgentBrowsers(() => true)
      rememberPageSnap(id, page)
      await vi.advanceTimersByTimeAsync(0)
      expect(closeBrowserView).not.toHaveBeenCalledWith(id)
      rememberPageSnap(id, { ...page, captcha: false, busy: true })
      expect(awaitingBrowserVerification(id)).toBe(true)
      rememberPageSnap(id, { ...page, captcha: false })
      expect(awaitingBrowserVerification(id)).toBe(false)
      suspendAgentBrowsers(() => true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closeBrowserView).toHaveBeenCalledWith(id)
    } finally { clearBrowserVerification(id); vi.useRealTimers() }
  })

  it('隐藏面板时连续 CLI 回合保留当前网页，空闲后恢复自动挂起', async () => {
    const { closeBrowserView } = await import('../../src/services/browser/appBrowser')
    const chat = createChat()
    const id = await ensureAgentBrowser(chat.id)
    vi.useFakeTimers()
    try {
      retainCliBrowser(id)
      await vi.advanceTimersByTimeAsync(45_000)
      retainCliBrowser(id)
      await vi.advanceTimersByTimeAsync(45_000)
      suspendAgentBrowsers(() => true)
      expect(agentBrowserHasTasks.value).toBe(true)
      expect(closeBrowserView).not.toHaveBeenCalledWith(id)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(agentBrowserHasTasks.value).toBe(false)
      suspendAgentBrowsers(() => true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closeBrowserView).toHaveBeenCalledWith(id)
    } finally { vi.useRealTimers() }
  })

  it('空白对话打开浏览器时不进入历史，创建正式对话后复用同一个浏览器', async () => {
    const previous = createChat()
    selectChat(null)
    const { id } = ensureNewChatDraft()
    const tabId = await ensureAgentBrowser(id)
    expect(chatSessions.value.map(chat => chat.id)).toEqual([previous.id])
    expect(ensureBrowserChat({ browserId: tabId })?.id).toBe(id)
    expect(activeChat.value?.browserId).toBe(tabId)

    expect(commitNewChatDraft().id).toBe(id)
    expect(saveTemporaryBrowsers).toHaveBeenCalledWith([tabId])
    expect(await ensureAgentBrowser(id)).toBe(tabId)
    expect(native.invoke.mock.calls.filter(call => call[0] === 'browser_open')).toHaveLength(1)
  })

  it('临时标签可以导航和关闭，只有随对话保留的标签才写入存储', async () => {
    const tabs = await vi.importActual<typeof import('../../src/services/browser/appBrowser')>('../../src/services/browser/appBrowser')
    const kept = tabs.createAppBrowser({ url: 'https://example.com/first' }, true)
    const removed = tabs.createAppBrowser({ url: 'https://example.com/closed' }, true)
    tabs.patchAppBrowser(kept.id, { url: 'https://example.com/next' })
    tabs.removeAppBrowser(removed.id)
    expect(tabs.listAppBrowsers().map(tab => tab.id)).toEqual([kept.id])
    expect(JSON.parse(localStorage.getItem('zerror-app-browsers') || '[]')).toEqual([])
    tabs.saveTemporaryBrowsers([kept.id, removed.id])
    expect(JSON.parse(localStorage.getItem('zerror-app-browsers') || '[]')).toEqual([
      expect.objectContaining({ id: kept.id, url: 'https://example.com/next' }),
    ])
  })

  it('恢复旧扩展标签时打开导航页，并保留浏览器和对话的关联', async () => {
    const tabs = await vi.importActual<typeof import('../../src/services/browser/appBrowser')>('../../src/services/browser/appBrowser')
    const saved = [
      { id: 'old-shortcut', url: 'zerror://scriptcat', name: '脚本猫', createdAt: 1 },
      { id: 'old-options', url: 'chrome-extension://biodkpbccbdobbjiandalbldblopjkhe/src/options.html#settings', title: '脚本猫', createdAt: 2 },
      { id: 'other-site', url: 'https://example.com/', title: '已有网页', createdAt: 3 },
    ]
    localStorage.setItem('zerror-app-browsers', JSON.stringify(saved))
    expect(tabs.listAppBrowsers()).toEqual([
      expect.objectContaining({ id: 'old-shortcut', url: tabs.browserHomeUrl(), title: '导航' }),
      expect.objectContaining({ id: 'old-options', url: tabs.browserHomeUrl(), title: '导航' }),
      expect.objectContaining({ id: 'other-site', url: 'https://example.com/', title: '已有网页' }),
    ])
  })

  it('切换对话不会复用另一个对话的网页，后台工具不会改变前台对话', async () => {
    const first = createChat()
    const firstId = await ensureAgentBrowser(first.id)
    const second = createChat()
    const secondId = await ensureAgentBrowser(second.id)
    expect(firstId).not.toBe(secondId)
    await ensureAgentBrowser(first.id)
    expect(activeChat.value?.id).toBe(second.id)
    expect(currentAgentBrowsers.value.map(tab => tab.id)).toEqual([secondId])
    expect(browserIdsForChat(sessions.value.find(chat => chat.id === first.id))).toEqual([firstId])
  })

  it('打开失败后可以重试，保留同一标签和对话记录', async () => {
    const chat = createChat()
    native.invoke.mockRejectedValueOnce(new Error('启动失败'))
    await expect(ensureAgentBrowser(chat.id)).rejects.toThrow('启动失败')
    const id = activeChat.value?.browserId
    expect(await ensureAgentBrowser(chat.id)).toBe(id)
    expect(listAppBrowsers()).toHaveLength(1)
  })

  it('旧浏览器对话出现在统一列表，切换标签时不会删除其他对话', () => {
    const first = createChat({ title: '网页一', browserId: 'old-one' })
    const second = createChat({ title: '网页二', browserId: 'old-two' })
    bindChatBrowser(first.id, 'popup')
    expect(ensureBrowserChat({ browserId: 'popup' })?.id).toBe(first.id)
    expect(chatSessions.value.map(chat => chat.id)).toEqual([second.id, first.id])
    expect(sessions.value.find(chat => chat.id === second.id)?.title).toBe('网页二')
  })

  it('弹出新标签归属发起它的后台对话，不抢前台对话', async () => {
    const owner = createChat()
    const openerId = await ensureAgentBrowser(owner.id)
    const front = createChat()
    await startAgentBrowserWorkspace()
    const source = 'https://example.com/list?private=hidden'
    native.state?.({ payload: { id: openerId, url: source, title: '列表' } })
    native.opened?.({ payload: { id: 'popup-background', url: 'https://example.com/popup', openerId } })
    await Promise.resolve()
    expect(activeChat.value?.id).toBe(front.id)
    expect(sessions.value.find(chat => chat.id === owner.id)?.browserId).toBe('popup-background')
    expect(browserIdsForChat(sessions.value.find(chat => chat.id === owner.id))).toEqual([openerId, 'popup-background'])
    const { sitePopupHint } = await import('../../src/services/agent/websiteRuntime/popupReturn')
    const peek = (id: string) => id === openerId ? source : 'https://example.com/popup'
    const hint = sitePopupHint(sessions.value.find(chat => chat.id === owner.id), peek)
    expect(hint).toContain(JSON.stringify({ browser_id: openerId }))
    expect(hint).not.toContain('hidden')
    expect(sitePopupHint(activeChat.value!, peek)).toBe('')
  })

  it.each(['finish', 'manual', 'abort'])('网站点击先创建弹窗再按实际操作状态切换 %s', async mode => {
    const { sitePopupHint } = await import('../../src/services/agent/websiteRuntime/popupReturn')
    const owner = createChat()
    const openerId = await ensureAgentBrowser(owner.id)
    await startAgentBrowserWorkspace()
    const original = 'https://example.com/list?private=hidden'
    native.state?.({ payload: { id:openerId, url:original, title:'list' } })
    const control = new AbortController()
    const clear = registerPackageWait(openerId, { signal: control.signal, clickPending: true, pause: vi.fn(), resume: vi.fn() })
    const id = 'site-popup-' + mode
    native.opened?.({ payload: { id, openerId, url: 'https://example.com/course' } })
    await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith('browser_open', expect.objectContaining({ id, hidden: true })))
    expect(activeChat.value?.browserId).toBe(openerId)
    expect(browserIdsForChat(activeChat.value)).toEqual([openerId, id])
    if (mode === 'manual') bindChatBrowser(owner.id, 'manual-tab')
    if (mode === 'abort') control.abort()
    clear()
    expect(activeChat.value?.browserId).toBe(mode === 'finish' ? id : mode === 'manual' ? 'manual-tab' : openerId)
    const session = activeChat.value!
    const peek = (tab: string) => tab === openerId ? original : 'https://example.com/course'
    const hint = sitePopupHint(session, peek)
    if (mode === 'finish') {
      expect(hint).toContain(JSON.stringify({ browser_id:openerId }))
      expect(hint).not.toContain('hidden')
      expect(sitePopupHint({ ...session }, peek)).toBe('')
      expect(sitePopupHint(session, () => 'https://example.com/other')).toBe('')
      expect(sitePopupHint(session, tab => tab === id ? 'https://external.example' : peek(tab))).toBe('')
      session.browserIds = [id]
      expect(sitePopupHint(session, peek)).toBe('')
    } else expect(hint).toBe('')
  })

  it.each(['active', 'background', 'pending'])('弹窗自行关闭仅移除子标签，保留手动选择和原对话 %s', async mode => {
    const owner = createChat()
    const openerId = await ensureAgentBrowser(owner.id)
    const id = 'closing-' + mode
    bindChatBrowser(owner.id, 'another')
    bindChatBrowser(owner.id, openerId)
    const clear = mode === 'pending' ? registerPackageWait(openerId, {
      signal: new AbortController().signal, clickPending: true, pause: vi.fn(), resume: vi.fn(),
    }) : undefined
    native.opened?.({ payload: { id, openerId, url: 'https://example.org/popup' } })
    await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith('browser_open', expect.objectContaining({ id })))
    if (mode === 'background') bindChatBrowser(owner.id, 'another')
    native.closeRequested?.({ payload: { id: openerId, openerId: id } })
    native.closeRequested?.({ payload: { id, openerId: 'another' } })
    await Promise.resolve()
    expect(browserIdsForChat(activeChat.value)).toEqual([openerId, 'another', id])
    native.closeRequested?.({ payload: { id, openerId } })
    native.closeRequested?.({ payload: { id, openerId } })
    await vi.waitFor(() => expect(browserIdsForChat(activeChat.value)).toEqual([openerId, 'another']))
    clear?.()
    expect(activeChat.value?.browserId).toBe(mode === 'background' ? 'another' : openerId)
    expect(listAppBrowsers().some(tab => tab.id === id)).toBe(false)
  })

  it('空白弹窗在原对话打开，后续导航更新同一个标签', async () => {
    const owner = createChat()
    const openerId = await ensureAgentBrowser(owner.id)
    await startAgentBrowserWorkspace()
    const id = 'popup-blank'
    native.opened?.({ payload: { id, openerId, url: 'about:blank' } })
    await ensureAgentBrowser(owner.id)
    expect(native.invoke).toHaveBeenCalledWith('browser_open', expect.objectContaining({ id, url: 'about:blank' }))
    native.state?.({ payload: { id, url: 'https://example.org/next', title: '下一页' } })
    expect(browserIdsForChat(activeChat.value)).toEqual([openerId, id])
    expect(currentAgentBrowsers.value.find(tab => tab.id === id)).toMatchObject({
      url: 'https://example.org/next', title: '下一页',
    })
  })

  it('标签页接收实时网页标题，加载完成保留标题，新导航清除旧标题', async () => {
    const chat = createChat()
    const id = await ensureAgentBrowser(chat.id)
    await startAgentBrowserWorkspace()
    const update = native.state!
    const tab = () => currentAgentBrowsers.value.find(row => row.id === id)
    const url = 'https://example.com/first'
    update({ payload: { id, url, title: ' 首页 ' } })
    expect(tab()).toMatchObject({ url, title: '首页' })
    update({ payload: { id, url, title: null } })
    expect(tab()?.title).toBe('首页')
    update({ payload: { id, url, title: '我的课程' } })
    expect(tab()?.title).toBe('我的课程')
    update({ payload: { id, url: 'https://example.com/next', title: '' } })
    expect(tab()).toMatchObject({ url: 'https://example.com/next', title: '' })
  })
})
