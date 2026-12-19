import type { CliHandlerGroup } from '../contracts'
import { requiredText, webUrl } from '../values'
import { sessionBusy } from '../tasks'

export const browserHandlers = {
  'browser.list': async () => (await import('../../browser/appBrowser')).listAppBrowsers(),
  'browser.state': async p => (await import('../../browser/appBrowser')).getBrowserState(p.id),
  'browser.show': async (p, context) => {
    const id = requiredText(p.id, 'id')
    const sessionId = requiredText(p.sessionId, 'sessionId')
    const [store, { listAppBrowsers, setBrowserZoom }, { getCurrentWindow }] = await Promise.all([
      import('../../agent/chatStore'), import('../../browser/appBrowser'), import('@tauri-apps/api/window'),
    ])
    await store.chatStoreReady
    await context.assertActive()
    const session = store.liveSession(sessionId)
    const tab = listAppBrowsers().find(tab => tab.id === id)
    if (!session || session.parentId || session.browserId !== id || !tab)
      throw new Error('当前对话与浏览器标签不匹配')
    if (store.activeId.value !== sessionId && (store.composerAttachments.value.length ||
      document.querySelector('.chat-main .composer-input')?.textContent?.trim()))
      throw new Error('当前输入框有未发送的草稿，请先处理草稿')
    store.selectChat(sessionId)
    window.dispatchEvent(new CustomEvent('navigate-tab', { detail: 'browser' }))
    const { ensureAgentBrowser } = await import('../../agent/agentBrowser')
    // 标签保留在对话中时原生视图仍可能已挂起。等待同一标签打开，避免抢在面板挂载前缩放。
    await context.assertActive()
    if (store.liveSession(sessionId)?.browserId !== id || !listAppBrowsers().some(item => item.id === id)
      || await ensureAgentBrowser(sessionId) !== id) throw new Error('当前对话的浏览器标签已变化')
    await context.assertActive()
    if (store.activeId.value !== sessionId || store.liveSession(sessionId)?.browserId !== id)
      throw new Error('当前对话或浏览器标签已变化')
    await getCurrentWindow().setFocus()
    // Reapply the tab's saved zoom even when it is 100%. Native browser zoom can drift independently.
    await setBrowserZoom(id, tab.zoom)
    return { id, sessionId, requested: true }
  },
  'browser.open': async (p, context) => {
    const url = webUrl(p.url)
    const [store, { browserIdsForChat, createChatBrowserTab, ensureAgentBrowser, retainCliBrowser }, { listAppBrowsers }] = await Promise.all([
      import('../../agent/chatStore'), import('../../agent/agentBrowser'), import('../../browser/appBrowser'),
    ])
    await store.chatStoreReady
    const sessionId = p.sessionId !== undefined || p.checkpointId !== undefined ? requiredText(p.sessionId, 'sessionId') : undefined
    let restoreId: string | undefined
    if (p.checkpointId !== undefined && sessionId) {
      const [{ websiteCheckpoints }, { websiteUrlInScope }] = await Promise.all([
        import('../../agent/websiteRuntime/checkpoints'), import('../../agent/websiteRuntime/protocol'),
      ])
      const checkpointId = requiredText(p.checkpointId, 'checkpointId')
      const checkpoint = (await websiteCheckpoints.list(sessionId)).find(entry => entry.id === checkpointId)
      if (!checkpoint) throw new Error('该检查点不存在或不属于当前对话')
      if (!websiteUrlInScope(url, checkpoint.installed.host)) throw new Error('恢复地址不在流程的网站授权范围内')
      restoreId = checkpoint.browserId
    }
    await context.assertActive()
    const session = sessionId ? store.liveSession(sessionId) : store.createChat({ title: new URL(url).hostname, activate: false })
    if (!session) throw new Error('对话不存在')
    if (sessionBusy(session) || store.chatAborts.has(session.id)) throw new Error('该对话正在运行')
    const browserId = restoreId
    if (browserId && (listAppBrowsers().some(tab => tab.id === browserId)
      || [...store.sessions.value, store.newChatDraft.value].some(owner => owner && owner.id !== session.id
        && !owner.parentId && browserIdsForChat(owner).includes(browserId)))) {
      throw new Error('流程标签仍存在或属于其他对话，请使用原标签')
    }
    const tab = createChatBrowserTab(session.id, { url, ...(browserId ? { id: browserId } : {}) })
    retainCliBrowser(tab.id)
    await ensureAgentBrowser(session.id)
    return { id: tab.id, sessionId: session.id, url }
  },
} satisfies CliHandlerGroup<'browser'>
