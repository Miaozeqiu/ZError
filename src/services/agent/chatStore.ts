import { clearTurnQueue } from './turnInbox'
import { releaseQuizSteps } from '../../utils/question/quizPractice'
import { MAX_AGENT_IMAGES as MAX_COMPOSER_IMAGES } from './attachmentFiles'
import { interruptRun } from './core/run'
/** 会话列表、持久化、作曲栏。发送循环在 chatLoop.ts，不要把模型调用写回这里。 */
import { computed, reactive, ref, watch } from 'vue'
import { readSecureDocument } from '../security/secureStore'
import { CHAT_HISTORY_LIMIT, createChatPersistence, disposableChatIds } from './chatPersistence'
import { restoreChatTitle } from './chatTitle'
import { browserControlState } from '../browser/control'
import { saveTemporaryBrowsers } from '../browser/appBrowser'
import type { ImportTaskStep } from '../app/importTasks'
import { dropAllWatchQueues } from '../platform'
import { cancelApprovalsForSession } from './agentApproval'
import { wakeAgentWait } from './agentWait'
import { stopWatchFor } from './chatWatch'
import type {
  AgentChatAttachment,
  AgentChatMessage,
  AgentChatSession,
  AgentQuizAttempt,
} from './chatTypes'
import { writeBrowserTranscript } from './debugLog'
import { isFileAttachment, isFolderAttachment, isImageAttachment } from './folderTokens'
import { mergeHomeworkProgress, type HomeworkProgressUpdate } from './homeworkProgress'

const STORAGE_KEY = 'zerror-agent-chat-sessions'
const CHAT_LIST_COLLAPSED_KEY = 'zerror-chat-list-collapsed'

export const sessions = ref<AgentChatSession[]>([])
export const activeId = ref<string | null>(null)
export const newChatDraft = ref<AgentChatSession | null>(null)
export const chatListCollapsed = ref(false)
export const chatAborts = new Map<string, AbortController>()
export const titleRequests = reactive(new Map<string, AbortController>())
export const activeModelRequests = reactive(new Map<string, string>())
export const composerAttachments = ref<AgentChatAttachment[]>([])

try {
  chatListCollapsed.value = localStorage.getItem(CHAT_LIST_COLLAPSED_KEY) === '1'
} catch {
  chatListCollapsed.value = false
}

export const setChatListCollapsed = (value: boolean) => {
  chatListCollapsed.value = Boolean(value)
  try {
    localStorage.setItem(CHAT_LIST_COLLAPSED_KEY, chatListCollapsed.value ? '1' : '0')
  } catch {
    // ignore quota / private mode
  }
}

const chatDocuments = createChatPersistence()
let pendingSave = Promise.resolve()

const pruneHistory = async () => {
  // 独立的网站检查点可能仍在等待恢复，读取失败时宁可暂时保留更多会话。
  const workflows = await import('./websiteRuntime/checkpoints').then(mod => mod.websiteCheckpoints.sessionIds()).catch(() => null)
  if (!workflows) return
  const expired = new Set(disposableChatIds(sessions.value, activeId.value, chatAborts, workflows))
  if (!expired.size) return
  sessions.value = sessions.value.filter(session => {
    if (!expired.has(session.id)) return true
    releaseChatResources(session)
    return false
  })
}

const persist = (writeTranscript = true) => {
  // 保持检查点的写入顺序。只有上次提交成功后，新快照才能引用上次写入的附件。
  const saved = pendingSave.then(async () => {
    await chatStoreReady
    if (sessions.value.length > CHAT_HISTORY_LIMIT) await pruneHistory()
    const snapshot = sessions.value.filter(session => !session.parentId)
      .sort((a, b) => Number(sessionIsStreaming(b)) - Number(sessionIsStreaming(a)) || b.updatedAt - a.updatedAt)
    await chatDocuments.save(snapshot)
  })
  // 显式检查点向调用者抛错，日常自动保存失败由安全存储提示，下次仍可重试。
  pendingSave = saved.catch(() => undefined)
  if (!writeTranscript) return saved
  const latestBrowser = sessions.value
    .filter((session) => session.browserId && !session.parentId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  writeBrowserTranscript(latestBrowser)
  return saved
}

const loadPersisted = async () => {
  try {
    const parsed = await readSecureDocument<AgentChatSession[]>('agent_chats', STORAGE_KEY)
    if (!parsed) return
    if (!Array.isArray(parsed)) return
    const restored = parsed.filter(session => !sessions.value.some(existing => existing.id === session.id))
      .filter(session => !session.parentId).map((session): AgentChatSession => ({
      ...session,
      attachments: Array.isArray(session.attachments) ? session.attachments : undefined,
      studySubjectId: Number(session.studySubjectId) > 0 ? Number(session.studySubjectId) : undefined,
      browserId: String(session.browserId || '').trim() || undefined,
      browserIds: Array.isArray(session.browserIds) ? [...new Set(session.browserIds.map(id => String(id || '').trim()).filter(Boolean))] : undefined,
      todos: Array.isArray(session.todos) ? session.todos : undefined,
      contextSummary: session.contextSummary?.text && session.contextSummary.coveredThrough
        ? session.contextSummary
        : undefined,
      messages: (session.messages || []).map((message) => ({
        ...message,
        run: message.run ? interruptRun(message.run) : undefined,
        waiting: false, awaitingVideo: false,
        attachments: Array.isArray(message.attachments) ? message.attachments : undefined,
        steps: Array.isArray(message.steps) ? message.steps : [],
        transcript: Array.isArray(message.transcript) ? message.transcript : undefined,
        studyEval: message.studyEval?.status === 'running'
          ? { status: 'empty', text: '上次评估在关闭前中断了。' }
          : message.studyEval,
        status: message.status === 'streaming' ? (message.run?.status === 'completed' || message.run?.status === 'blocked' ? 'done' : 'failed') : message.status,
        error: message.status === 'streaming' && message.run?.status !== 'completed' && message.run?.status !== 'blocked' ? '应用关闭时对话中断；可发送“继续”核对页面后恢复。' : message.error,
      })),
    }))
    restored.forEach(chatDocuments.restore)
    restored.forEach(restoreChatTitle)
    sessions.value = [...sessions.value, ...restored]
    const draftSelected = activeId.value === null && newChatDraft.value
    if (!draftSelected && !sessions.value.some(session => session.id === activeId.value)) {
      activeId.value = sessions.value[0]?.id || null
    }
  } catch {
    // Keep unread encrypted history intact; the global storage notice explains unlock failures.
  }
}

export const chatStoreReady = loadPersisted()

export const chatSessions = computed(() => sessions.value.filter((session) => !session.parentId))
export const browserChatSessions = computed(() => sessions.value.filter((session) => session.browserId && !session.parentId))
export const newChatSelected = computed(() => activeId.value === null)
export const activeChat = computed(
  () => newChatSelected.value
    ? newChatDraft.value
    : sessions.value.find((session) => session.id === activeId.value) || null
)
export const activeChatId = computed(() => activeChat.value?.id ?? null)

export const sessionIsStreaming = (session?: AgentChatSession | null) =>
  Boolean(session?.messages.some((message) => message.status === 'streaming'))

export const runningChatCount = computed(() =>
  sessions.value.filter((session) => sessionIsStreaming(session)).length
)
export const isChatBusy = computed(() => runningChatCount.value > 0)

export const firstFileAttachment = (items?: AgentChatAttachment[]) =>
  items?.find(isFileAttachment) || null

export const sessionAttachment = (sessionId: string) => {
  const session = sessions.value.find((item) => item.id === sessionId)
  if (!session) return null
  const fromSession = firstFileAttachment(session.attachments)
  if (fromSession) return fromSession
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const file = firstFileAttachment(session.messages[index].attachments)
    if (file) return file
  }
  return null
}

export const sessionFolders = (sessionId: string) => {
  const session = sessions.value.find((item) => item.id === sessionId)
  if (!session) return []
  const seen = new Set<number>()
  const folders: AgentChatAttachment[] = []
  const push = (items?: AgentChatAttachment[]) => {
    for (const item of items || []) {
      if (!isFolderAttachment(item) || item.folderId == null || seen.has(item.folderId)) continue
      seen.add(item.folderId)
      folders.push(item)
    }
  }
  push(session.attachments)
  for (const message of session.messages) push(message.attachments)
  return folders
}

let persistTimer = 0
let transcriptScheduled = false
const cancelAutosave = () => {
  if (!persistTimer) return
  window.clearTimeout(persistTimer)
  persistTimer = 0
}
export const persistSoon = (immediate = false) => {
  if (immediate) {
    cancelAutosave()
    if (transcriptScheduled) return
    transcriptScheduled = true
    const run = () => {
      transcriptScheduled = false
      persist(true)
    }
    const idle = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
    }).requestIdleCallback
    if (idle) {
      idle.call(window, run, { timeout: 800 })
      return
    }
    window.setTimeout(run, 0)
    return
  }
  if (persistTimer || transcriptScheduled) return
  // 长时间运行的浏览器任务也需要检查点；否则意外退出会丢掉整轮输出与工具记录。
  // 流式期间降低写入频率，避免每个 token 都触发加密存储。
  const streaming = sessions.value.some((session) => sessionIsStreaming(session))
  persistTimer = window.setTimeout(() => {
    persistTimer = 0
    persist(false)
  }, streaming ? 10_000 : 1500)
}

/** Persist the exact pre-side-effect checkpoint before sending any browser action. */
export const flushChatCheckpoint = () => {
  // This snapshot already covers pending edits. Never cancel transcript exports or
  // merge awaited writes across a browser action, even when the vault is busy.
  cancelAutosave()
  return persist(false)
}

export const liveSession = (sessionId: string) =>
  newChatDraft.value?.id === sessionId ? newChatDraft.value : sessions.value.find((session) => session.id === sessionId)

export const patchSession = (sessionId: string, mutate: (session: AgentChatSession) => AgentChatSession) => {
  const current = liveSession(sessionId)
  if (!current) return
  const next = mutate(current)
  if (next !== current) Object.assign(current, next)
  if (current !== newChatDraft.value) persistSoon()
}

export const renameChat = (id: string, title: string) => {
  const name = title.trim()
  if (!name) return
  titleRequests.get(id)?.abort()
  patchSession(id, session => ({ ...session, title: name, titleSource: 'custom' }))
}

export const patchMessage = (sessionId: string, messageId: string, patch: Partial<AgentChatMessage>) => {
  const session = liveSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  if (!session || !message) return
  Object.assign(message, patch)
  session.updatedAt = Date.now()
  persistSoon()
}

export const recordHomeworkProgress = (sessionId: string, messageId: string | undefined, update: HomeworkProgressUpdate) => {
  const session = liveSession(sessionId)
  if (!session) return
  const list = session.homework || []
  const previous = list.find(item => item.assignmentId === update.assignmentId)
  if (messageId) {
    const messageIndex = session.messages.findIndex(message => message.id === messageId && message.role === 'assistant')
    if (messageIndex < 0 || (previous?.messageId && session.messages.findIndex(message => message.id === previous.messageId) > messageIndex)) return
  }
  const progress = mergeHomeworkProgress(previous, messageId, update)
  session.homework = previous && previous.messageId === progress.messageId
    ? list.map(item => item === previous ? progress : item)
    : [...list.filter(item => item !== previous), progress]
  session.updatedAt = Date.now()
  if (session !== newChatDraft.value) persistSoon()
}

export const addStep = (sessionId: string, messageId: string, step: ImportTaskStep) => {
  const session = liveSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  if (!session || !message) return
  if (message.steps.some((item) => item.id === step.id)) return
  message.steps.push({
    ...step,
    atContentLength: typeof step.atContentLength === 'number' ? step.atContentLength : message.content.length,
  })
  session.updatedAt = Date.now()
  persistSoon()
}

export const patchStep = (sessionId: string, messageId: string, stepId: string, patch: Partial<ImportTaskStep>) => {
  const session = liveSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  const step = message?.steps.find((item) => item.id === stepId)
  if (!session || !step) return
  Object.assign(step, patch)
  session.updatedAt = Date.now()
  persistSoon()
}

export const addChildStep = (
  sessionId: string,
  messageId: string,
  parentStepId: string,
  step: ImportTaskStep,
) => {
  const session = liveSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  const parent = message?.steps.find((item) => item.id === parentStepId)
  if (!session || !parent) return
  const children = parent.children || []
  if (children.some((item) => item.id === step.id)) return
  parent.children = [...children, { ...step }]
  session.updatedAt = Date.now()
  persistSoon()
}

export const patchChildStep = (
  sessionId: string,
  messageId: string,
  parentStepId: string,
  childId: string,
  patch: Partial<ImportTaskStep>,
) => {
  const session = liveSession(sessionId)
  const message = session?.messages.find((item) => item.id === messageId)
  const parent = message?.steps.find((item) => item.id === parentStepId)
  if (!session || !parent?.children) return
  parent.children = parent.children.map((item) => (item.id === childId ? { ...item, ...patch } : item))
  session.updatedAt = Date.now()
  persistSoon()
}

export const dropStep = (sessionId: string, messageId: string, stepId: string) => {
  patchSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) => {
      if (message.id !== messageId) return message
      return { ...message, steps: message.steps.filter((step) => step.id !== stepId) }
    }),
  }))
}

const fileNameFromPath = (filePath: string) => filePath.split(/[\\/]/).pop() || '文件'

export const addComposerAttachment = (filePath: string) => {
  const path = String(filePath || '').trim()
  if (!path) return
  if (composerAttachments.value.some((item) => item.filePath === path)) return
  composerAttachments.value = [
    ...composerAttachments.value,
    { kind: 'file', filePath: path, fileName: fileNameFromPath(path) },
  ]
}

export const addComposerImage = (input: {
  imageUrl: string
  fileName?: string
  mimeType?: string
  filePath?: string
}) => {
  const imageUrl = String(input.imageUrl || '').trim()
  if (!imageUrl.startsWith('data:image/')) return false
  if (composerAttachments.value.filter(isImageAttachment).length >= MAX_COMPOSER_IMAGES) return false
  const diskPath = String(input.filePath || '').trim()
  composerAttachments.value = [
    ...composerAttachments.value,
    {
      kind: 'image',
      filePath: diskPath || `image:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      fileName: input.fileName || '图片',
      mimeType: input.mimeType,
      imageUrl,
    },
  ]
  return true
}

export const removeComposerAttachment = (filePath: string) => {
  composerAttachments.value = composerAttachments.value.filter((item) => item.filePath !== filePath)
}

export const consumeComposerAttachments = () => {
  const items = composerAttachments.value
  composerAttachments.value = []
  return items
}

export const selectChat = (id: string | null) => {
  const nextId = id === newChatDraft.value?.id ? null : id
  if (activeId.value !== nextId) composerAttachments.value = []
  if (nextId === null) ensureNewChatDraft()
  activeId.value = nextId
}

export const setChatSkipHistoryImages = (sessionId: string, skip: boolean) => {
  patchSession(sessionId, session => ({ ...session, skipHistoryImages: skip }))
}

export const setChatStudySubject = (subjectId?: number | null, sessionId?: string) => {
  const nextId = Number(subjectId) > 0 ? Number(subjectId) : undefined
  const id = sessionId || activeChatId.value || ensureNewChatDraft().id
  patchSession(id, (session) => ({
    ...session,
    studySubjectId: nextId,
    updatedAt: Date.now(),
  }))
}

type NewChatOptions = Partial<Pick<AgentChatSession, 'title' | 'attachments' | 'studySubjectId' | 'browserId'>> & { activate?: boolean }

const makeChatSession = (init?: NewChatOptions): AgentChatSession => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  title: init?.title || '新对话',
  titleSource: init?.title && init.title !== '新对话' ? 'custom' : undefined,
  messages: [],
  attachments: init?.attachments,
  studySubjectId: Number(init?.studySubjectId) > 0 ? Number(init?.studySubjectId) : undefined,
  browserId: String(init?.browserId || '').trim() || undefined,
  todos: [],
  createdAt: Date.now(),
  updatedAt: Date.now(),
})

export const ensureNewChatDraft = () => {
  if (!newChatDraft.value) newChatDraft.value = makeChatSession()
  return newChatDraft.value
}

export const commitNewChatDraft = () => {
  const session = ensureNewChatDraft()
  const browserIds = [...new Set([...(session.browserIds || []), session.browserId || ''].filter(Boolean))]
  if (browserIds.length) saveTemporaryBrowsers(browserIds)
  sessions.value = [session, ...sessions.value]
  activeId.value = session.id
  newChatDraft.value = null
  return session
}

export const createChat = (init?: NewChatOptions) => {
  if (init?.activate !== false) composerAttachments.value = []
  const session = makeChatSession(init)
  sessions.value = [session, ...sessions.value]
  if (init?.activate !== false) activeId.value = session.id
  persistSoon(sessions.value.length > CHAT_HISTORY_LIMIT)
  return session
}

export const attachFileToChat = (input: {
  filePath: string
  folderId?: number
  folderName?: string
}) => {
  const fileName = input.filePath.split(/[\\/]/).pop() || '文件'
  const attachment: AgentChatAttachment = {
    filePath: input.filePath,
    fileName,
    folderId: input.folderId,
    folderName: input.folderName,
  }
  const target = activeChat.value || ensureNewChatDraft()
  target.attachments = [
    attachment,
    ...(target.attachments || []).filter((item) => item.filePath !== attachment.filePath),
  ]
  if (!target.titleSource && (!target.title || target.title === '新对话')) {
    target.title = fileName
    target.titleSource = 'local'
  }
  target.updatedAt = Date.now()
  if (target !== newChatDraft.value) persist()
}

export const finalizeStopped = (sessionId: string, messageId: string, reason: AgentChatMessage['stopReason'] = 'user') => {
  patchSession(sessionId, (session) => ({
    ...session,
    updatedAt: Date.now(),
    messages: session.messages.map((message) => {
      if (message.id !== messageId) return message
      return {
        ...message,
        status: 'stopped' as const,
        run: message.run ? interruptRun(message.run) : undefined,
        stopReason: reason,
        waiting: false,
        awaitingVideo: false,
        error: undefined,
        steps: message.steps.map((step) =>
          step.status === 'running'
            ? { ...step, status: 'failed' as const, detail: '已终止', finishedAt: Date.now() }
            : step
        ),
      }
    }),
  }))
}

export const stopChat = (id?: string, reason: AgentChatMessage['stopReason'] = 'user') => {
  const sessionId = id || activeId.value
  if (!sessionId || sessionId === newChatDraft.value?.id) return
  if (reason !== 'steer') clearTurnQueue(sessionId)
  const abort = chatAborts.get(sessionId)
  const session = sessions.value.find((item) => item.id === sessionId)
  const message = session?.messages.find((item) => item.status === 'streaming')
  if (session && message) finalizeStopped(session.id, message.id, reason)
  persistSoon(true)
  void import('./subagent/owner').then(({ abortChildrenOf }) => abortChildrenOf(sessionId)).catch(() => undefined)
  if (abort && !abort.signal.aborted) abort.abort()
  // 补充指令必须等旧操作结束并保存回执，再由原回合的 finally 接力。
  if (reason !== 'steer') chatAborts.delete(sessionId)
  wakeAgentWait(sessionId, { reason: 'timeout', hint: '已终止' })
  cancelApprovalsForSession(sessionId)
  dropAllWatchQueues(sessionId)
  for (const id of new Set([...(session?.browserIds || []), session?.browserId || ''].filter(Boolean))) stopWatchFor(id)
}

// 接管是终止当前回合；不能把模型/工具挂起到交还时再自动续跑。
const offBrowserTakeover = watch(
  () => Object.values(browserControlState),
  (next, previous) => {
    for (const state of next) {
      if (state.owner === 'user' && previous?.find(item => item.sessionId === state.sessionId)?.owner !== 'user') {
        stopChat(state.sessionId, 'browser-takeover')
      }
    }
  },
  { flush: 'sync', immediate: true },
)
if (import.meta.hot) import.meta.hot.dispose(offBrowserTakeover)

export const stopBrowserAgent = (browserId?: string) => {
  const id = String(browserId || '').trim()
  if (!id) return
  const session = sessions.value.find((item) => !item.parentId && (item.browserId === id || item.browserIds?.includes(id)))
  if (session) {
    stopChat(session.id)
    return
  }
  stopWatchFor(id)
}

export const ensureBrowserChat = (input: { browserId: string; title?: string }) => {
  const browserId = String(input.browserId || '').trim()
  if (!browserId) return null
  const draft = newChatDraft.value
  if (draft?.browserId === browserId || draft?.browserIds?.includes(browserId)) {
    patchSession(draft.id, current => ({ ...current, browserId, title: input.title || current.title,
      titleSource: input.title ? 'custom' : current.titleSource }))
    return draft
  }
  const keep = sessions.value.find((item) => !item.parentId
    && (item.browserId === browserId || item.browserIds?.includes(browserId)))
  if (keep) {
    if (keep.browserId !== browserId || (input.title && keep.title !== input.title)) {
      patchSession(keep.id, (current) => ({
        ...current,
        browserId,
        title: input.title || current.title,
        titleSource: input.title ? 'custom' : current.titleSource,
        updatedAt: Date.now(),
      }))
    }
    persist()
    return sessions.value.find((item) => item.id === keep.id) || keep
  }
  return createChat({
    title: input.title || '网页助手',
    browserId,
    activate: false,
  })
}

const releaseQuizCache = (session: AgentChatSession) => {
  const ids = new Set(session.messages.flatMap(message =>
    message.role === 'assistant' ? [`${message.id}-md`, ...message.steps.map(step => step.id)] : []))
  if (!ids.size) return
  // 老数据可能来自复用工具编号的网关，避免删除其他会话仍需的副本。
  for (const other of sessions.value) {
    if (other.id !== session.id) for (const message of other.messages) {
      ids.delete(`${message.id}-md`)
      for (const step of message.steps) ids.delete(step.id)
    }
  }
  releaseQuizSteps(ids)
}

const releaseChatMemory = (id: string) => {
  titleRequests.get(id)?.abort()
  titleRequests.delete(id)
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('revoke_agent_documents', {sessionId: id})).catch(() => {})
  void Promise.all([
    import('./toolShared').then(mod => mod.clearListedQuestions(id)),
    import('./campusSession').then(mod => mod.clearCampusSession(id)),
    import('./questionImport').then(mod => mod.clearQuestionImportResults(id)),
    import('./browserTask').then(mod => mod.clearBrowserTaskIntent(id)),
    import('./failGate').then(mod => mod.clearFailGate(id)),
    import('./browserTodo').then(mod => mod.clearTodoRounds(id)),
    import('./chatStudy').then(mod => mod.clearStudyEvalCooldown(id)),
  ]).catch(error => console.error('[agent] 会话缓存清理失败', error))
}

const releaseChatResources = (session: AgentChatSession) => {
  releaseChatMemory(session.id)
  releaseQuizCache(session)
  const browserIds = [...new Set([...(session.browserIds || []), session.browserId || ''].filter(Boolean))]
  if (browserIds.length) {
    void import('./agentBrowser').then(({ releaseChatBrowsers }) => releaseChatBrowsers(browserIds))
      .catch(error => console.error('[agent] 浏览器释放失败', error))
  }
}

export const removeChat = (id: string) => {
  const current = sessions.value.find(session => session.id === id)
  stopChat(id)
  if (current) releaseChatResources(current)
  void import('./websiteRuntime/checkpoints').then(({ websiteCheckpoints }) => websiteCheckpoints.removeSession(id))
    .catch(() => undefined)
  sessions.value = sessions.value.filter((session) => session.id !== id)
  if (activeId.value === id) activeId.value = sessions.value.find((session) => !session.parentId)?.id || null
  persist()
}

export const clearBrowserChat = (browserId: string) => {
  const id = String(browserId || '').trim()
  if (!id) return
  stopWatchFor(id)
  const session = sessions.value.find((item) => item.browserId === id && !item.parentId)
  if (!session) return
  stopChat(session.id)
  releaseQuizCache(session)
  releaseChatMemory(session.id)
  patchSession(session.id, (current) => ({
    ...current,
    ...(current.titleSource && current.titleSource !== 'custom' ? { title: '新对话', titleSource: undefined } : {}),
    messages: [],
    todos: [],
    contextSummary: undefined,
    skipHistoryImages: undefined,
    updatedAt: Date.now(),
  }))
}

export const recordQuizAttempt = (sessionId: string, messageId: string, attempt: AgentQuizAttempt) => {
  patchSession(sessionId, (session) => ({
    ...session,
    updatedAt: Date.now(),
    messages: session.messages.map((message) => {
      if (message.id !== messageId) return message
      const rest = (message.quizAttempts || []).filter((item) => !(item.stepId === attempt.stepId && item.uid === attempt.uid))
      return { ...message, quizAttempts: [...rest, attempt] }
    }),
  }))
}
