import { enqueueTurn, nextQueuedTurn, pauseUnsentTurn, type PendingTurn } from './turnInbox'
import { grantAttachments } from './attachmentGrants'
import { recoveryPrompt, startTurnRun, turnAttachments, turnRecovery, turnSystemContext } from './turnContext'
import { estimateTextTokens } from '../model/contextBudget'
import { modelHasVision } from '../model/configTypes'
import { visualObservationHint } from './visualObservation'
import { recoveryMode, resumableTurn, taskGoalText } from './taskGoals'
import type { OpeningPage } from './openingObservation'
import { observedPageRefs } from '../browser/engine/pageSnap'
import { classifyFailure, transitionRun } from './core/run'
/** 一轮对话：组 prompt、跑模型、写回消息。会话状态在 chatStore.ts。 */
import { completedQuizSubject, requestedStudyEvaluation } from './studyEvaluation'
import { isBrowserHome, peekAppBrowserUrl } from '../browser/appBrowser'
import { isModelStopped } from '../model/runner'
import { finishStudyGraphStream, studyGraphStream } from '../study/graphStream'
import { finalizeStudySessionSummary } from '../study/timelineSummary'
import { getActiveAgentProfile } from './agentProfiles'
import { getEnabledSkillCatalog } from './agentSkills'
import { browserChapterContext } from './websiteRuntime/observations'
import { formatBrowserLiveContext } from './browserLoop'
import { sitePopupHint } from './websiteRuntime/popupReturn'
import { homeworkListHint } from './websiteRuntime/homeworkListHint'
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
  sessionIsStreaming,
  stopChat,
  sessions,
  activeChat,
} from './chatStore'
import {
  browserStatePrefix,
  maybeCompactContext,
  modelUserContent,
  scheduleStudyProgressEval,
  studyStatePrefix,
} from './chatStudy'
import { packAgentPanel } from '../platform/panelAccess'
import type { AgentChatAttachment, AgentChatMessage, AgentChatQuote, AgentQuizAttemptRef, AgentQuizOptionQuote } from './chatTypes'
import { formatChatInput } from './chatInput'
import { contextSummaryPrompt, splitCompactedHistory } from './context'
import { isFileAttachment, isImageAttachment } from './folderTokens'
import { cleanTitleInput, isTopicMessage, localChatTitle } from './chatTitle'
import { summarizeChatTitle } from './chatTitleGeneration'
import { buildModelHistory } from './modelHistory'
import { additionalTopics, promptTopics } from './promptScope'
import { browserWorkflowForTurn, topicInstructions, siteToolWorkflowInstructions } from './prompts'
import { redactText, releaseTurnRedactions } from '../security/secretRedaction'
import { redactTurnFields } from './turnRedaction'
import { runAgentTurnLoop } from './subagent/runtime'
import { assembleAgentTools, availableAgentTools } from './tools'
import { useSettings } from '../app/settings'
import { claimBrowserForNewMessage } from '../browser/control'
import { experienceHostForPage, websiteEntryHints, websiteRepositoryHosts } from './websiteRepository'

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
  options?: {
    sessionId?: string
    assistantId?: string
    initialTitle?: string
    resumeFrom?: string
    kind?: 'watch'
    steer?: boolean
    whileBusy?: 'steer' | 'queue'
    modelText?: string
    quizAttemptRef?: AgentQuizAttemptRef
    quizOptionQuotes?: AgentQuizOptionQuote[]
    quotes?: AgentChatQuote[]
    openingPage?: OpeningPage
  },
) => {
  initializeChatRuntime()
  const redaction = { unboundSiteCredentials: options?.kind !== 'watch' }
  let content = redactText(text.trim(), redaction)
  const selected = options?.quotes ?? options?.quizOptionQuotes
  let quotes = selected?.length
    ? selected.map(q => typeof q === 'string' ? redactText(q, redaction)
      : { ...q, text: redactText(q.text, redaction), question: redactText(q.question, redaction) })
    : undefined
  if (!content && !quotes) return

  const sendingDraft = options?.sessionId
    ? options.sessionId === newChatDraft.value?.id
    : newChatSelected.value
  if (sendingDraft && options?.kind === 'watch') return
  const session = sendingDraft ? commitNewChatDraft()
    : options?.sessionId ? liveSession(options.sessionId) : activeChat.value
  if (!session) return
  const sessionId = session.id
  if (options?.resumeFrom !== undefined && (options.kind || !options.sessionId || options.resumeFrom !== resumableTurn(session.messages))) {
    throw new Error('任务已变化，请重新选择要继续的消息')
  }
  if (sessionIsStreaming(session) || chatAborts.has(sessionId)) {
    if (options?.whileBusy && !options.kind && chatAborts.has(sessionId)) {
      const steer = options.whileBusy === 'steer'
      enqueueTurn(sessionId, { text: content, files, quotes, steer, openingPage: options.openingPage })
      if (steer && !chatAborts.get(sessionId)?.signal.aborted) stopChat(sessionId, 'steer')
    }
    return
  }
  const abort = new AbortController()
  chatAborts.set(sessionId, abort)
  let attachments = files?.length ? files.map(file => ({ ...file })) : undefined

  let modelFacing = redactText(String(options?.modelText || '').trim(), redaction)
  const modelText = () => formatChatInput(modelFacing || content, quotes)
  // 只有选项的消息沿用旧格式，旧版客户端仍能回到原题。
  const quoteFields = () => quotes?.every(q => typeof q !== 'string') ? { quizOptionQuotes: quotes } : { quotes }
  // Reserve message IDs synchronously for the CLI and stop controls. Publish the
  // text, quotes and derived labels together only after the vault has seen them.
  let userMessage: AgentChatMessage = {
    id: `user-${crypto.randomUUID()}`,
    role: 'user', kind: options?.kind, content: '', inputUnavailable: true,
    steps: [], status: 'done',
  }
  const mode = options?.kind === 'watch' ? 'new' : options?.resumeFrom ? 'resume' : recoveryMode(content, options?.steer)
  const priorTask = turnRecovery(session.messages, mode)
  const { recoveryMessage, recovery, changedGoal, checkpoint } = priorTask
  const assistantId = options?.assistantId || `assistant-${crypto.randomUUID()}`
  const assistantMessage: AgentChatMessage = {
    id: assistantId,
    run: startTurnRun(assistantId, userMessage.id, priorTask),
    todos: recoveryMessage?.todos?.map(todo => ({ ...todo })),
    role: 'assistant',
    content: '',
    steps: [],
    status: 'streaming',
    waiting: true,
  }

  const live = liveSession(sessionId)
  let initialTitle: string | undefined
  if (live) {
    live.updatedAt = Date.now()
    if (changedGoal) live.todos = undefined
    live.messages.push(userMessage, assistantMessage)
    persistSoon()
  }
  await new Promise<void>((resolve) => { window.setTimeout(resolve, 0) })

  let drawingGraph = false
  let streamSubjectId = session.studySubjectId

  try {
    await prepareTurn(abort.signal, () => chatStoreReady)
    const safe = await prepareTurn(abort.signal, () => redactTurnFields({
      content, modelFacing, quotes, attachments, initialTitle: options?.initialTitle,
    }, redaction))
    const current = liveSession(sessionId)
    if (!current || !current.messages.some(row => row.id === userMessage.id)) return
    content = safe.content
    modelFacing = safe.modelFacing
    quotes = safe.quotes
    attachments = safe.attachments
    userMessage = {
      ...userMessage, inputUnavailable: undefined, content, attachments, ...quoteFields(),
      quizAttemptRef: options?.quizAttemptRef,
      modelContent: quotes || (modelFacing && modelFacing !== content) ? modelText() : undefined,
    }
    if (!current.parentId && !options?.kind && (current.titleSource === 'local' || (!current.titleSource && current.title === '新对话'))
      && !current.messages.some(isTopicMessage)) {
      const preset = safe.initialTitle && cleanTitleInput({ text: safe.initialTitle, files: [] }).text
      if (preset) {
        current.title = preset
        current.titleSource = 'custom'
      } else {
        initialTitle = localChatTitle(userMessage)
        current.title = initialTitle
        current.titleSource = 'local'
      }
    }
    patchMessage(sessionId, userMessage.id, userMessage)
    if (attachments?.some(isFileAttachment) && options?.kind !== 'watch') {
      await prepareTurn(abort.signal, () => grantAttachments(sessionId, attachments, abort.signal))
    }
    if (attachments?.length) {
      current.attachments = [
        ...attachments.filter(item => !isImageAttachment(item)),
        ...(current.attachments || []).filter(item => !attachments.some(file => file.filePath === item.filePath)),
      ]
    }
    const promptBody = modelText()
    const taskText = recovery ? taskGoalText(current.messages, assistantId) || promptBody : promptBody
    const topics = promptTopics(current, attachments, priorTask, userMessage)
    const catalog = getEnabledSkillCatalog()
    streamSubjectId = current.studySubjectId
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
    const overlay = String(profile.systemOverlay || '').trim()
    const [studyPrefix, browserPrefix] = await prepareTurn(abort.signal, () => Promise.all([
      studyStatePrefix(sessionId), isBrowserChat ? browserStatePrefix(sessionId) : Promise.resolve(''),
      websiteRepositoryHosts().catch(() => undefined),
    ]))
    const envBlock = [studyPrefix, browserPrefix].filter(Boolean).join('\n').trim()
    const { modelConfigManager } = await import('../model/config')
    await prepareTurn(abort.signal, () => modelConfigManager.ready)
    const turnSystemPrompt = turnSystemContext({
      topics, catalog, overlay,
      summary: contextSummaryPrompt(compacted.summary), recovery: recoveryPrompt(priorTask, compacted.kept),
      environment: envBlock,
    })
    const modelPrompt = `【消息ID：${userMessage.id}】\n${modelUserContent(promptBody, turnAttachments(current, attachments))}`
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
    // Only the user's text can identify a candidate. Quoted text, page data
    // and file contents never suggest a site, and a mention grants no access.
    const entry = !checkpoint && !options?.kind && !attachments?.length && isBrowserHome(currentUrl)
      ? await prepareTurn(abort.signal, () => websiteEntryHints(content).catch(() => undefined)) : undefined
    const currentTools = () => availableAgentTools(
      assembleAgentTools(peekAppBrowserUrl(liveBrowserId()), undefined, modelConfigManager.getSettings?.()), useSettings().settings.search)
    const titleModel = initialTitle && isTopicMessage(userMessage)
      ? modelConfigManager.getSelectedAgentModel?.() || modelConfigManager.getSelectedTextModel?.() : null
    const loop = await runAgentTurnLoop({
      sessionId,
      assistantId,
      abort,
      modelPrompt,
      taskText,
      browserPrefixTokens: estimateTextTokens(browserPrefix),
      userContent,
      history,
      systemPrompt: turnSystemPrompt,
      tools: currentTools(),
      deferTools: true,
      openingPage: options?.kind ? undefined : options?.openingPage,
      liveTools: currentTools,
      liveContext: async () => {
        const current = sessions.value.find(item => item.id === sessionId)
        const id = liveBrowserId()
        const assistant = current?.messages.find(message => message.id === assistantId)
        const steps = assistant?.steps || []
        const extra = topicInstructions(additionalTopics(topics, steps, !!id))
        if (entry && !steps.length && isBrowserHome(peekAppBrowserUrl(id))) {
          const hint = entry.installed ? JSON.stringify(entry)
            : entry.host + ' 尚未安装，可从 browser_home_shortcuts(action=list) 核对入口。'
          return [extra, '【站点目录，仅供参考】' + hint
            + ' 提到站点不代表要求访问或登录。咨询直接回答，遵守用户的限制。需要实际访问时可用 browser_navigate，到站后按实时工具目录操作。'].filter(Boolean).join('\n')
        }
        if (!id) return extra
        const url = peekAppBrowserUrl(id) || ''
        const available = currentTools()
        const workflow = browserWorkflowForTurn(available, steps, { url, browserId: id, hasAttachments: Boolean(attachments?.length) })
        const preferSiteTools = workflow === siteToolWorkflowInstructions
        const refs = preferSiteTools ? null : observedPageRefs(id, url, assistant?.run?.observation)
        const visualHint = assistant && !preferSiteTools && available.some(t => t.function.name === 'browser_screenshot') &&
          modelHasVision(modelConfigManager.getSelectedAgentModel?.() || modelConfigManager.getSelectedTextModel?.())
          ? visualObservationHint(id, url, taskText, assistant) : ''
        return [extra, workflow, visualHint, homeworkListHint(steps, url), sitePopupHint(current, peekAppBrowserUrl), formatBrowserLiveContext({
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
        })].filter(Boolean).join('\n')
      },
      maxRounds: 80,
      timeoutMs: 15 * 60 * 1000,
      isBrowserChat: true,
      role: 'parent',
      streamSubjectId,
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
    if (finished && initialTitle && titleModel) {
      void summarizeChatTitle(sessionId, { modelId: titleModel.id, title: initialTitle })
    }
    if (finished && (!loop.taskOutcome || loop.taskOutcome === 'completed')) {
      const subjectId = completedQuizSubject(liveSession(sessionId), finished)
      if (subjectId) {
        if (requestedStudyEvaluation(finished)) finalizeStudySessionSummary({ subjectId })
        else scheduleStudyProgressEval({ sessionId, messageId: assistantId, subjectId })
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
    if (userMessage.inputUnavailable && options?.whileBusy && !options.kind
      && liveSession(sessionId)?.messages.some(row => row.id === userMessage.id)) {
      pauseUnsentTurn(sessionId, { text: content, files, quotes, openingPage: options.openingPage })
    }
    const checkpoint = liveSession(sessionId)?.messages.find(message => message.id === assistantId)?.run
    if (checkpoint) { checkpoint.failure = classifyFailure(error); transitionRun(checkpoint, 'failed') }
    patchMessage(sessionId, assistantId, {
      run: checkpoint,
      status: 'failed', waiting: false, awaitingVideo: false,
      error: userMessage.inputUnavailable ? '安全存储暂不可用' : error instanceof Error ? error.message : String(error),
    })
  } finally {
    releaseTurnRedactions(abort.signal)
    const liveId = studyGraphStream.value?.subjectId
    const id = streamSubjectId ?? liveId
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
  sendChatMessage(entry.text, entry.files, {
    sessionId, steer: entry.steer, whileBusy: entry.steer ? 'steer' : 'queue',
    quotes: entry.quotes, openingPage: entry.openingPage,
  })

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
