import { enqueueTurn, nextQueuedTurn, type PendingTurn } from './turnInbox'
import { grantAttachments } from './attachmentGrants'
import { composePrompt } from './core/prompt'
import { recoveryMode } from './taskGoals'
import { newRun, runRecoveryContext, classifyFailure, transitionRun, unverifiedOperations } from './core/run'
/** 一轮对话：组 prompt、跑模型、写回消息。会话状态在 chatStore.ts。 */
import { databaseService } from '../app/database'
import { peekAppBrowserUrl } from '../browser/appBrowser'
import { isModelStopped } from '../model/runner'
import { finishStudyGraphStream, studyGraphStream } from '../study/graphStream'
import { finalizeStudySessionSummary } from '../study/timelineSummary'
import { getActiveAgentProfile } from './agentProfiles'
import { getEnabledSkillCatalog } from './agentSkills'
import { browserChapterContext } from './websiteRuntime/observations'
import { formatBrowserLiveContext } from './browserLoop'
import { rememberBrowserTaskIntent } from './browserTask'
import { bindAllWatchAgents, flushAllWatchAfterTurn } from '../platform'
import {
  chatStoreReady,
  chatAborts,
  commitNewChatDraft,
  finalizeStopped,
  liveSession,
  newChatDraft,
  newChatSelected,
  persistSoon,
  patchMessage,
  sessionFolders,
  sessionAttachment,
  sessionIsStreaming,
  stopChat,
  sessions,
  setChatStudySubject,
  activeChat,
} from './chatStore'
import {
  browserStatePrefix,
  lastUserText,
  loadLiveExploreRefs,
  maybeCompactContext,
  modelUserContent,
  scheduleStudyProgressEval,
  shouldAutoEvalStudy,
  studyStatePrefix,
} from './chatStudy'
import { packAgentPanel } from '../platform/panelAccess'
import type { AgentChatAttachment, AgentChatMessage, AgentQuizAttemptRef, AgentQuizOptionQuote } from './chatTypes'
import { formatQuizOptionQuotes } from './quizAttemptText'
import { contextSummaryPrompt, splitCompactedHistory } from './context'
import { clipAgentDebug, logAgentDebug } from './debugLog'
import { isFileAttachment, isFolderAttachment, isImageAttachment } from './folderTokens'
import { buildModelHistory } from './modelHistory'
import { browserWorkflowForTurn, buildAgentSystemPrompt, siteToolWorkflowInstructions } from './prompts'
import { redactObject, redactText } from '../security/secretRedaction'
import { redactNative } from '../security/secureStore'
import { runAgentTurnLoop } from './subagent/runtime'
import { assembleAgentTools, availableAgentTools } from './tools'
import { useSettings } from '../app/settings'
import { claimBrowserForNewMessage } from '../browser/control'
import { experienceHostForPage, websiteRepositoryHosts } from './websiteRepository'

const matchSubjectInText = <T extends { id: number; name: string }>(text: string, subjects: T[]) => {
  const raw = String(text || '')
  const ranked = subjects
    .filter((item) => item.name && item.name.length >= 2 && raw.includes(item.name))
    .sort((a, b) => b.name.length - a.name.length)
  return ranked[0] || null
}

const attachStudyFromUserText = async (sessionId: string, text: string, signal: AbortSignal) => {
  const session = sessions.value.find((item) => item.id === sessionId)
  if (session?.studySubjectId) return
  try {
    const hit = matchSubjectInText(text, await databaseService.listStudySubjects())
    if (hit && !signal.aborted) setChatStudySubject(hit.id, sessionId)
  } catch {
    // ignore
  }
}

/** 本地初始化也应能被停止；迟到的结果不能继续启动模型。 */
const prepareTurn = <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  const stopped = () => reject(new DOMException('已停止', 'AbortError'))
  if (signal.aborted) { stopped(); return }
  signal.addEventListener('abort', stopped, { once: true })
  Promise.resolve().then(() => {
    if (signal.aborted) throw new DOMException('已停止', 'AbortError')
    return work()
  }).then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped))
})

export const sendChatMessage = async (
  text: string,
  files?: AgentChatAttachment[],
  options?: { sessionId?: string; assistantId?: string; kind?: 'watch'; steer?: boolean; whileBusy?: 'steer' | 'queue'; modelText?: string; quizAttemptRef?: AgentQuizAttemptRef; quizOptionQuotes?: AgentQuizOptionQuote[] },
) => {
  initializeChatRuntime()
  let content = redactText(text.trim(), { unboundSiteCredentials: options?.kind !== 'watch' })
  let quizOptionQuotes = options?.quizOptionQuotes?.length ? redactObject(options.quizOptionQuotes) : undefined
  if (!content && !quizOptionQuotes) return

  const sendingDraft = options?.sessionId
    ? options.sessionId === newChatDraft.value?.id
    : newChatSelected.value
  if (sendingDraft && options?.kind === 'watch') return
  const session = sendingDraft ? commitNewChatDraft()
    : options?.sessionId ? liveSession(options.sessionId) : activeChat.value
  if (!session) return
  const sessionId = session.id
  if (sessionIsStreaming(session) || chatAborts.has(sessionId)) {
    if (options?.whileBusy && !options.kind && chatAborts.has(sessionId)) {
      const steer = options.whileBusy === 'steer'
      enqueueTurn(sessionId, { text: content, files, quotes: quizOptionQuotes, steer })
      if (steer && !chatAborts.get(sessionId)?.signal.aborted) stopChat(sessionId, 'steer')
    }
    return
  }
  const debug = (entry: Record<string, unknown>) =>
    logAgentDebug(sessionId, { kind: 'browser', ...entry })


  const abort = new AbortController()
  chatAborts.set(sessionId, abort)
  const attachments = files?.length ? files.map(file => ({ ...file })) : undefined

  const modelFacing = String(options?.modelText || '').trim()
  const modelText = () => [modelFacing || content, quizOptionQuotes && formatQuizOptionQuotes(quizOptionQuotes)].filter(Boolean).join('\n\n')
  const userMessage: AgentChatMessage = {
    id: `user-${crypto.randomUUID()}`,
    role: 'user',
    content,
    kind: options?.kind,
    quizAttemptRef: options?.quizAttemptRef,
    quizOptionQuotes,
    modelContent: quizOptionQuotes || (modelFacing && modelFacing !== content) ? modelText() : undefined,
    attachments,
    steps: [],
    status: 'done',
  }
  const latestRunMessage = [...session.messages].reverse().find(message => message.role === 'assistant' && message.run)
  const mode = options?.kind === 'watch' ? 'new' : recoveryMode(content, options?.steer)
  const unfinished = latestRunMessage?.run?.status !== 'completed' ? latestRunMessage : undefined
  const recoveryMessage = mode === 'resume' ? unfinished : undefined
  const recovery = recoveryMessage?.run
  // 换目标只解除原任务的业务要求。已经派发且结果未知的网页操作仍必须核对。
  const changedGoal = mode === 'replace' && !!unfinished
  const checkpoint = changedGoal && unverifiedOperations(unfinished.run).length ? unfinished.run : recovery
  const assistantId = options?.assistantId || `assistant-${crypto.randomUUID()}`
  const assistantMessage: AgentChatMessage = {
    id: assistantId,
    run: { ...newRun(assistantId, Date.now(), checkpoint), usedBrowser: false, goalMessageId: recovery?.goalMessageId || userMessage.id },
    todos: recoveryMessage?.todos?.map(todo => ({ ...todo })),
    role: 'assistant',
    content: '',
    steps: [],
    status: 'streaming',
    waiting: true,
  }

  debug({
    type: 'user',
    content: clipAgentDebug(content, 8000),
    attachments: attachments?.map((item) => item.fileName || item.folderPath || item.filePath),
  })

  const live = liveSession(sessionId)
  const titleText = (content || quizOptionQuotes?.[0]?.question || '').slice(0, 24)
  if (live) {
    if (live.title === '新对话' && !live.messages.length) {
      live.title = attachments?.find(isFileAttachment)?.fileName
        || attachments?.[0]?.folderPath
        || attachments?.[0]?.fileName
        || titleText
    }
    live.updatedAt = Date.now()
    if (changedGoal) live.todos = undefined
    if (attachments?.length) {
      live.attachments = [
        ...attachments.filter((item) => !isImageAttachment(item)),
        ...(live.attachments || []).filter((item) => !attachments.some((file) => file.filePath === item.filePath)),
      ]
    }
    live.messages.push(userMessage, assistantMessage)
    persistSoon()
  }
  await new Promise<void>((resolve) => { window.setTimeout(resolve, 0) })

  let drawingGraph = false
  let streamSubjectId = Number(
    String(content).match(/subject_id\s*=\s*(\d+)/)?.[1]
    || sessions.value.find((item) => item.id === sessionId)?.studySubjectId,
  )

  try {
    await prepareTurn(abort.signal, () => chatStoreReady)
    if (attachments?.some(isFileAttachment) && options?.kind !== 'watch') {
      await prepareTurn(abort.signal, () => grantAttachments(sessionId, attachments, abort.signal))
    }
    const safeContent = await prepareTurn(abort.signal, () => redactNative(content, { unboundSiteCredentials: options?.kind !== 'watch' }))
    if (quizOptionQuotes?.length) {
      const quotes = quizOptionQuotes
      const redacted = await prepareTurn(abort.signal, () => redactNative(quotes.map(({ question, text }) => ({ question, text }))))
      quizOptionQuotes = quotes.map((quote, index) => ({ ...quote, ...redacted[index] }))
    }
    const current = liveSession(sessionId)
    if (!current) return
    if (current.title === titleText) current.title = (safeContent || quizOptionQuotes?.[0]?.question || '').slice(0, 24)
    content = safeContent
    patchMessage(sessionId, userMessage.id, {
      content,
      ...(quizOptionQuotes ? { quizOptionQuotes, modelContent: modelText() } : {}),
    })
    if (options?.kind !== 'watch') {
      await prepareTurn(abort.signal, () => attachStudyFromUserText(sessionId, content, abort.signal))
      rememberBrowserTaskIntent(sessionId, content)
      streamSubjectId = Number(String(content).match(/subject_id\s*=\s*(\d+)/)?.[1] || liveSession(sessionId)?.studySubjectId)
    }
    await prepareTurn(abort.signal, () => claimBrowserForNewMessage({
      sessionId, browserId: liveSession(sessionId)?.browserId, kind: options?.kind, signal: abort.signal,
    }))

    const compacted = splitCompactedHistory(sessions.value.find((item) => item.id === sessionId))
    const history = buildModelHistory(
      compacted.kept.filter((message) => message.id !== assistantId && message.id !== userMessage.id),
      current.skipHistoryImages,
    )
    const browserId = String(sessions.value.find((item) => item.id === sessionId)?.browserId || '').trim()
    const isBrowserChat = Boolean(browserId)
    const profile = getActiveAgentProfile()
    const skillCatalog = getEnabledSkillCatalog()
    const baseSystemPrompt = buildAgentSystemPrompt({ catalog: skillCatalog })
    const overlay = String(profile.systemOverlay || '').trim()
    const [studyPrefix, browserPrefix] = await prepareTurn(abort.signal, () => Promise.all([
      studyStatePrefix(sessionId), isBrowserChat ? browserStatePrefix(sessionId) : Promise.resolve(''),
      websiteRepositoryHosts().catch(() => undefined),
    ]))
    const envBlock = [studyPrefix, browserPrefix].filter(Boolean).join('\n').trim()
    const promptFolders = (() => {
      const seen = new Set<number>()
      const folders: AgentChatAttachment[] = []
      for (const item of [...(attachments || []), ...sessionFolders(sessionId)]) {
        if (!isFolderAttachment(item) || item.folderId == null || seen.has(item.folderId)) continue
        seen.add(item.folderId)
        folders.push(item)
      }
      return folders
    })()
    const { modelConfigManager } = await import('../model/config')
    await prepareTurn(abort.signal, () => modelConfigManager.ready)
    const providerIndex = modelConfigManager.getSettings().platforms.map(platform => ({ id: platform.id, name: platform.name }))
    // 恢复时只补回没有随历史回放的目标，防止摘要丢失原始限制。
    const missingGoal = recovery?.goalMessageId && !compacted.kept.some(item => item.id === recovery.goalMessageId)
      ? current.messages.find(item => item.role === 'user' && item.id === recovery.goalMessageId) : undefined
    const turnSystemPrompt = composePrompt([
      { id: 'core', priority: 0, trust: 'system', text: baseSystemPrompt },
      { id: 'profile', priority: 10, trust: 'system', text: overlay ? `【附加规则】\n${overlay}` : '' },
      { id: 'providers', priority: 20, trust: 'context', text: `【API Key 服务索引】provider_id：search/exa=Exa 搜索，search/deepseek=DeepSeek 搜索；模型平台 ${JSON.stringify(providerIndex)}。` },
      { id: 'summary', priority: 30, trust: 'context', text: contextSummaryPrompt(compacted.summary) },
      { id: 'recovery', priority: 40, trust: 'context', text: [runRecoveryContext(checkpoint),
        missingGoal ? `原任务目标（以本轮要求为准）：${missingGoal.modelContent || missingGoal.content}` : '',
        changedGoal ? '用户已更换目标。旧任务仅供核对，不要继续执行已放弃的操作。' : ''].filter(Boolean).join('\n') },
      { id: 'environment', priority: 50, trust: 'context', text: envBlock },
    ])
    const currentFiles = attachments?.length ? attachments.filter(isFileAttachment)
      : (liveSession(sessionId)?.attachments || []).filter(isFileAttachment)
    const rememberedFile = !attachments?.length ? sessionAttachment(sessionId) : null
    const fileContext = currentFiles.length ? currentFiles : rememberedFile ? [rememberedFile] : []
    const promptBody = modelText()
    const modelPrompt = `【消息ID：${userMessage.id}】\n${modelUserContent(promptBody, [...promptFolders, ...fileContext])}`
    const images = (attachments || []).filter((item) => isImageAttachment(item) && item.imageUrl)
    const userContent = images.length
      ? [
          ...images.map((item) => ({
            type: 'image_url' as const,
            image_url: { url: item.imageUrl, detail: 'high' as const },
          })),
          { type: 'text' as const, text: modelPrompt },
        ]
      : undefined

    const liveBrowserId = () => String(sessions.value.find(item => item.id === sessionId)?.browserId || '').trim()
    const currentUrl = peekAppBrowserUrl(liveBrowserId())
    await prepareTurn(abort.signal, () => Promise.all([
      experienceHostForPage(currentUrl).catch(() => ''),
    ]))
    const currentTools = () => availableAgentTools(assembleAgentTools(peekAppBrowserUrl(liveBrowserId())), useSettings().settings.search)
    const loop = await runAgentTurnLoop({
      sessionId,
      assistantId,
      abort,
      modelPrompt,
      userContent,
      history,
      systemPrompt: turnSystemPrompt,
      tools: currentTools(),
      deferTools: true,
      liveTools: currentTools,
      liveContext: async () => {
        const current = sessions.value.find(item => item.id === sessionId)
        const id = liveBrowserId()
        if (!id) return ''
        const url = peekAppBrowserUrl(id) || ''
        const assistant = current?.messages.find(message => message.id === assistantId)
        const steps = assistant?.steps || []
        const workflow = browserWorkflowForTurn(currentTools(), steps)
        const preferSiteTools = workflow === siteToolWorkflowInstructions
        const refs = preferSiteTools ? null : await loadLiveExploreRefs(id, url)
        return workflow + '\n' + formatBrowserLiveContext({
          url,
          sessionId,
          todos: assistant?.todos ?? current?.todos ?? [],
          todosInTaskContext: Boolean(assistant?.todos?.length),
          panel: packAgentPanel(id),
          browserId: id,
          role: 'parent',
          refs,
          preferSiteTools,
          liveChapter: browserChapterContext(sessionId, id, url),
        })
      },
      maxRounds: 80,
      timeoutMs: 15 * 60 * 1000,
      isBrowserChat: true,
      role: 'parent',
      streamSubjectId: Number.isFinite(streamSubjectId) ? streamSubjectId : undefined,
      onDrawingGraph: () => { drawingGraph = true },
    })

    if (abort.signal.aborted || loop.aborted) {
      const current = sessions.value.find((item) => item.id === sessionId)
        ?.messages.find((message) => message.id === assistantId)
      if (current?.status === 'streaming') finalizeStopped(sessionId, assistantId)
      return
    }
    if (loop.failed) {
      patchMessage(sessionId, assistantId, {
        content: loop.text,
        status: 'failed',
        error: loop.failed,
        taskOutcome: loop.taskOutcome,
        waiting: false,
        awaitingVideo: false,
      })
      return
    }
    const assistantSteps = sessions.value.find((item) => item.id === sessionId)
      ?.messages.find((message) => message.id === assistantId)?.steps || []
    debug({
      type: 'assistant',
      content: clipAgentDebug(loop.text, 8000),
      steps: assistantSteps.map((step) => ({
        name: step.name,
        label: step.label,
        status: step.status,
        detail: step.detail,
      })),
    })
    patchMessage(sessionId, assistantId, {
      content: loop.text,
      status: 'done',
      taskOutcome: loop.taskOutcome,
      waiting: false,
      awaitingVideo: false,
    })
    const finished = sessions.value
      .find((item) => item.id === sessionId)
      ?.messages.find((message) => message.id === assistantId)
    if (finished && (!loop.taskOutcome || loop.taskOutcome === 'completed')) {
      const auto = shouldAutoEvalStudy(sessionId, finished)
      if (auto.yes) {
        scheduleStudyProgressEval({
          sessionId,
          messageId: assistantId,
          subjectId: auto.subjectId,
          force: auto.force,
        })
      } else if (/这是本轮最后一题/.test(lastUserText(sessionId))) {
        const subjectId = Number(sessions.value.find((item) => item.id === sessionId)?.studySubjectId)
        if (Number.isFinite(subjectId) && subjectId > 0) {
          finalizeStudySessionSummary({ subjectId })
        }
      }
    }
    maybeCompactContext(sessionId)
  } catch (error) {
    if (abort.signal.aborted || isModelStopped(error) || (error instanceof Error && error.name === 'AbortError')) {
      const current = sessions.value.find((item) => item.id === sessionId)
        ?.messages.find((message) => message.id === assistantId)
      if (current?.status === 'streaming') finalizeStopped(sessionId, assistantId)
      return
    }
    const checkpoint = liveSession(sessionId)?.messages.find(message => message.id === assistantId)?.run
    if (checkpoint) { checkpoint.failure = classifyFailure(error); transitionRun(checkpoint, 'failed') }
    patchMessage(sessionId, assistantId, {
      run: checkpoint,
      status: 'failed', waiting: false, awaitingVideo: false,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    const liveId = studyGraphStream.value?.subjectId
    const id = Number.isFinite(streamSubjectId) ? streamSubjectId : liveId
    if (drawingGraph || studyGraphStream.value?.streaming) {
      if (liveId == null || id == null || liveId === id) finishStudyGraphStream(id)
    }
    const owner = chatAborts.get(sessionId) === abort
    if (owner) chatAborts.delete(sessionId)
    persistSoon(true)
    if (owner) {
      const reply = liveSession(sessionId)?.messages.find(row => row.id === assistantId)
      const done = reply?.status === 'done' && reply.run?.status === 'completed'
        && (!reply.taskOutcome || reply.taskOutcome === 'completed')
      const entry = reply && nextQueuedTurn(sessionId, done)
      if (entry) void dispatchQueuedTurn(sessionId, entry)
      else flushAllWatchAfterTurn(sessionId)
    }
  }
}

const dispatchQueuedTurn = (sessionId: string, entry: PendingTurn): Promise<void> =>
  sendChatMessage(entry.text, entry.files, { sessionId, steer: entry.steer, quizOptionQuotes: entry.quotes })

export const resumeQueuedTurn = async (sessionId: string) => {
  const session = liveSession(sessionId)
  if (!session || sessionIsStreaming(session) || chatAborts.has(sessionId)) return
  const entry = nextQueuedTurn(sessionId, false, true)
  if (entry) await dispatchQueuedTurn(sessionId, entry)
}

const bindChatWatch = () => bindAllWatchAgents({
  notify: (sessionId, display, modelText, files) => {
    void sendChatMessage(display, files as AgentChatAttachment[] | undefined, { sessionId, kind: 'watch', modelText })
  },
  gate: (sessionId) => {
    const session = sessions.value.find((item) => item.id === sessionId)
    if (!session) return 'missing'
    if (sessionIsStreaming(session) || chatAborts.has(sessionId)) return 'busy'
    return 'ready'
  },
})

let stopWatchBindings: (() => void) | null = null
export const initializeChatRuntime = () => {
  if (!stopWatchBindings) {
    const stop = bindChatWatch()
    const dispose = () => {
      if (stopWatchBindings !== dispose) return
      stop?.(); stopWatchBindings = null
    }
    stopWatchBindings = dispose
  }
  return stopWatchBindings
}
