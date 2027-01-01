/** Agent 的浏览器工作区。会话保留标签，原生网页按需打开。 */
import { computed, ref, shallowReactive } from 'vue'
import {
  browserHomeUrl, createAppBrowser, listAppBrowsers,
  listenBrowserOpened, listenBrowserCloseRequested, listenBrowserState, openBrowserView, patchAppBrowser,
  closeBrowserView, removeAppBrowser, setBrowserZoom, setSelectedBrowserId, type AppBrowser,
} from '../browser/appBrowser'
import { activeChat, chatAborts, chatStoreReady, createChat, isChatBusy, liveSession, newChatDraft, patchSession, sessionIsStreaming, sessions } from './chatStore'
import { listenBrowserControl, registerBrowserControl } from '../browser/control'
import { awaitingBrowserVerification } from '../browser/engine/verificationHandoff'
import { agentWatchBusy } from '../platform/panelAccess'
import { packageWaitFor } from './websiteRuntime/submissionWait'
import { rememberSitePopup } from './websiteRuntime/popupReturn'

export const agentBrowserTabs = ref<AppBrowser[]>(listAppBrowsers())
export const agentBrowserExpanded = ref(false)
export const agentBrowserRevealRequest = ref<{ sessionId: string }>()
export const requestAgentBrowserReveal = (sessionId: string) => {
  agentBrowserRevealRequest.value = { sessionId }
}
const opening = shallowReactive(new Map<string, Promise<void>>())
const closing = shallowReactive(new Map<string, Promise<boolean>>())
// Relationship belongs to the live native popup only. A restored tab is a
// regular view, even if the saved page was originally opened by script.
const popupOwners = new Map<string, { sessionId: string; openerId: string }>()
// A CLI workflow spans distinct tool calls. Keep the same live DOM between
// a click and its verification even when the browser pane is dismissed.
const cliIdleTimers = shallowReactive(new Map<string, ReturnType<typeof setTimeout>>())
export const retainCliBrowser = (id: string) => {
  if (!id) return
  clearTimeout(cliIdleTimers.get(id))
  cliIdleTimers.set(id, setTimeout(() => cliIdleTimers.delete(id), 60_000))
}
let listeners: Promise<void> | undefined
const unlisteners: Array<() => void> = []

export const refreshAgentBrowsers = () => { agentBrowserTabs.value = listAppBrowsers() }
export const browserIdsForChat = (session: { browserId?: string; browserIds?: string[] } | null | undefined) => (
  [...new Set([...(session?.browserIds || []), session?.browserId || ''].filter(Boolean))]
)
export const currentAgentBrowsers = computed(() => {
  const ids = browserIdsForChat(activeChat.value)
  return agentBrowserTabs.value.filter(tab => ids.includes(tab.id))
})
export const currentAgentBrowser = computed(() => (
  agentBrowserTabs.value.find(tab => tab.id === activeChat.value?.browserId) || null
))

export const currentAgentBrowserOpen = computed(() => {
  const id = currentAgentBrowser.value?.id
  return Boolean(id && opening.has(id) && !closing.has(id))
})
export const agentBrowserHasTasks = computed(() =>
  isChatBusy.value || [...opening.keys()].some(id => cliIdleTimers.has(id) || agentWatchBusy(id)),
)
// 控制权按会话共享。等待模型、收尾和同会话其它标签的视频监控都仍占用浏览器。
export const currentBrowserSessionIdle = computed(() => {
  const session = activeChat.value
  return !!session && !chatAborts.has(session.id) && !sessionIsStreaming(session)
    && !browserIdsForChat(session).some(id => agentWatchBusy(id) || cliIdleTimers.has(id))
})

export const bindChatBrowser = (sessionId: string, browserId: string) => {
  patchSession(sessionId, session => ({
    ...session, browserId: browserId || undefined,
    browserIds: [...new Set([...browserIdsForChat(session), browserId].filter(Boolean))],
  }))
  setSelectedBrowserId(activeChat.value?.browserId || '')
  refreshAgentBrowsers()
}

export const createChatBrowserTab = (sessionId: string, input: Parameters<typeof createAppBrowser>[0]) => {
  const tab = createAppBrowser(input, newChatDraft.value?.id === sessionId)
  bindChatBrowser(sessionId, tab.id)
  return tab
}

const closeAgentBrowserWhen = (id: string, shouldClose: () => boolean) => {
  const pending = closing.get(id)
  if (pending) return pending
  const flight = (async () => {
    await opening.get(id)?.catch(() => undefined)
    if (!shouldClose()) return false
    await closeBrowserView(id)
    popupOwners.delete(id)
    clearTimeout(cliIdleTimers.get(id))
    cliIdleTimers.delete(id)
    opening.delete(id)
    return true
  })().finally(() => { closing.delete(id) })
  closing.set(id, flight)
  return flight
}

export const closeAgentBrowser = async (id: string) => {
  const shouldClose = () => true
  if (!await closeAgentBrowserWhen(id, shouldClose)) {
    await closeAgentBrowserWhen(id, shouldClose)
  }
}

export const discardChatBrowser = async (sessionId: string, id: string, openerId?: string) => {
  if (!browserIdsForChat(liveSession(sessionId)).includes(id)) throw new Error('该标签不属于当前对话')
  await closeAgentBrowser(id)
  patchSession(sessionId, current => {
    const ids = browserIdsForChat(current).filter(item => item !== id)
    const next = openerId && ids.includes(openerId) ? openerId : ids.at(-1)
    return { ...current, browserIds: ids, browserId: current.browserId === id ? next : current.browserId }
  })
  if (!sessions.value.some(session => browserIdsForChat(session).includes(id))) removeAppBrowser(id)
  setSelectedBrowserId(activeChat.value?.browserId || '')
  refreshAgentBrowsers()
  return liveSession(sessionId)?.browserId
}

/** 释放原生网页，保留会话里的标签和地址供下次按需恢复。 */
export const suspendAgentBrowsers = (workspaceDismissed: () => boolean) => {
  const shouldClose = () => workspaceDismissed() && !agentBrowserHasTasks.value
  if (!shouldClose()) return
  for (const id of opening.keys()) {
    const idle = () => shouldClose() && !awaitingBrowserVerification(id)
    if (idle()) void closeAgentBrowserWhen(id, idle).catch(error => console.error('[agent browser suspend]', error))
  }
}

export const releaseChatBrowsers = async (ids: string[]) => {
  for (const id of ids) {
    if (sessions.value.some(session => browserIdsForChat(session).includes(id))) continue
    removeAppBrowser(id)
    await closeAgentBrowser(id).catch(() => undefined)
  }
  refreshAgentBrowsers()
}

/** 不选取别的会话的标签；只有首次使用浏览器时才创建。 */
export const ensureChatBrowserTab = (sessionId: string) => {
  const session = liveSession(sessionId)
  if (!session) throw new Error('对话已不存在')
  const existing = listAppBrowsers().find(tab => tab.id === session.browserId)
  if (existing) return existing
  return createChatBrowserTab(sessionId, { url: browserHomeUrl(), title: '导航' })
}

/** 原生视图首次在后台创建；已经打开的标签不重复 open，避免抢显示和改变网址。 */
export const ensureAgentBrowser = async (sessionId: string): Promise<string> => {
  // CLI and background chats can open pages before the browser pane mounts.
  // WebView2 needs a popup listener before the first navigation or click.
  await startAgentBrowserWorkspace()
  const tab = ensureChatBrowserTab(sessionId)
  const pendingClose = closing.get(tab.id)
  if (pendingClose) {
    await pendingClose
    return ensureAgentBrowser(sessionId)
  }
  await openChatBrowserView(sessionId, tab)
  if (!liveSession(sessionId)) throw new Error('对话已不存在')
  if (liveSession(sessionId)?.browserId !== tab.id) return ensureAgentBrowser(sessionId)
  return tab.id
}

const openChatBrowserView = async (sessionId: string, tab: AppBrowser) => {
  let flight = opening.get(tab.id)
  if (!flight) {
    flight = (async () => {
      await registerBrowserControl(tab.id, sessionId)
      await openBrowserView(tab.id, tab.url, { x: 0, y: 0, width: 960, height: 540 }, true)
      if (tab.zoom !== 1) await setBrowserZoom(tab.id, tab.zoom).catch(() => undefined)
    })().catch(error => { opening.delete(tab.id); popupOwners.delete(tab.id); throw error })
    opening.set(tab.id, flight)
  }
  await flight
}

/** 应用生命周期内只安装一组监听，背景对话的弹窗仍归属它自己的会话。 */
export const startAgentBrowserWorkspace = () => {
  if (listeners) return listeners
  listeners = (async () => {
    await chatStoreReady
    // 同一标签只归属一个根对话；兼容旧版启动竞态产生的空白重复会话。
    const claimed = new Set<string>()
    const owners = [...sessions.value].filter(session => !session.parentId).sort((left, right) =>
      Number(Boolean(right.messages.length)) - Number(Boolean(left.messages.length)) || right.updatedAt - left.updatedAt)
    for (const owner of owners) {
      const ids = browserIdsForChat(owner)
      const keep = ids.filter(id => !claimed.has(id))
      keep.forEach(id => claimed.add(id))
      if (keep.length !== ids.length) patchSession(owner.id, current => ({ ...current,
        browserIds: keep, browserId: keep.includes(current.browserId || '') ? current.browserId : keep.at(-1),
      }))
    }
    // 旧浏览器页的未归属标签保留到一个对话中，升级时不删除历史记录。
    const owned = new Set([...sessions.value.flatMap(browserIdsForChat), ...browserIdsForChat(newChatDraft.value)])
    const legacy = listAppBrowsers().filter(tab => !owned.has(tab.id))
    if (legacy.length) {
      const session = createChat({ title: '浏览器', browserId: legacy[0].id, activate: false })
      patchSession(session.id, current => ({ ...current, browserIds: legacy.map(tab => tab.id) }))
    }
    const { startWebsitePageAutomations } = await import('./websiteRuntime/pageAutomations')
    unlisteners.push(await startWebsitePageAutomations(() => agentBrowserTabs.value.filter(tab => opening.has(tab.id)).flatMap(tab => {
      const owner = [...sessions.value, newChatDraft.value].find(session => session && !session.parentId && browserIdsForChat(session).includes(tab.id))
      return owner ? [{ browserId: tab.id, sessionId: owner.id, url: tab.url }] : []
    })))
    unlisteners.push(await listenBrowserState(state => {
      const tab = listAppBrowsers().find(item => item.id === state.id)
      if (!tab) return
      const url = state.url || tab.url
      const title = state.title?.trim() ?? tab.title
      if (url === tab.url && title === tab.title) return
      patchAppBrowser(tab.id, { url, title })
      refreshAgentBrowsers()
    }))
    unlisteners.push(await listenBrowserControl())
    unlisteners.push(await listenBrowserCloseRequested(({ id, openerId }) => {
      const owner = popupOwners.get(id)
      if (!owner || owner.openerId !== openerId || closing.has(id) || !opening.has(id)) return
      if (!browserIdsForChat(liveSession(owner.sessionId)).includes(id)) return
      void discardChatBrowser(owner.sessionId, id, openerId).catch(error => console.error('[agent browser popup close]', error))
    }))
    unlisteners.push(await listenBrowserOpened(state => {
      if (state.openerId && closing.has(state.openerId)) return
      const owner = state.openerId
        ? [...sessions.value, newChatDraft.value].find(session => session && !session.parentId && browserIdsForChat(session).includes(state.openerId!))
        : activeChat.value
      if (!owner) return
      if (state.openerId) {
        if (!state.id || state.id === state.openerId || listAppBrowsers().some(tab => tab.id === state.id)) return
        popupOwners.set(state.id, { sessionId: owner.id, openerId: state.openerId })
      }
      // WebView2 等待新视图创建后才返回点击回执。先建视图，原工具退出后再切换，
      // 避免误撤销已发出的点击；用户手动切换、关闭或取消仍立即生效。
      const wait = state.openerId && packageWaitFor(state.openerId)
      if (wait && wait.clickPending && !wait.signal.aborted && owner.browserId === state.openerId) {
        const tab = createAppBrowser({ id: state.id, url: state.url, title: state.title }, newChatDraft.value?.id === owner.id)
        patchSession(owner.id, current => ({ ...current, browserIds: [...browserIdsForChat(current), tab.id] }))
        refreshAgentBrowsers()
        wait.selectPopup ??= () => {
          const current = liveSession(owner.id)
          if (current && current.browserId === state.openerId && browserIdsForChat(current).includes(tab.id)
            && !closing.has(tab.id) && opening.has(tab.id)) {
            bindChatBrowser(owner.id, tab.id)
            rememberSitePopup(current, state.openerId, listAppBrowsers().find(row => row.id === state.openerId)?.url)
          }
        }
        void openChatBrowserView(owner.id, tab).catch(error => console.error('[agent browser popup]', error))
        return
      }
      const source = state.openerId && owner.browserId === state.openerId
        ? listAppBrowsers().find(row => row.id === state.openerId)?.url : undefined
      createChatBrowserTab(owner.id, { id: state.id, url: state.url, title: state.title })
      if (source) rememberSitePopup(owner, state.openerId, source)
      void ensureAgentBrowser(owner.id).catch(error => console.error('[agent browser popup]', error))
    }))
  })().catch(error => {
    for (const off of unlisteners.splice(0)) off()
    listeners = undefined
    console.error('[agent browser workspace]', error)
  })
  return listeners
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void listeners?.finally(() => { for (const off of unlisteners.splice(0)) off() })
  })
}
