import { enqueueTurn, nextQueuedTurn, type PendingTurn } from './turnInbox'
import { grantAttachments } from './attachmentGrants'
import { recoveryPrompt, startTurnRun, turnAttachments, turnRecovery, turnSystemContext } from './turnContext'
import { estimateTextTokens } from '../model/contextBudget'
import { modelHasVision } from '../model/configTypes'
import { visualObservationHint } from './visualObservation'
import { recoveryMode, requestsLogin, taskGoalText } from './taskGoals'
import { asksAboutPage } from './openingObservation'
import { classifyFailure, transitionRun } from './core/run'
/** 一轮对话：组 prompt、跑模型、写回消息。会话状态在 chatStore.ts。 */
import { databaseService } from '../app/database'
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
import type { AgentChatAttachment, AgentChatMessage, AgentChatQuote, AgentQuizAttemptRef, AgentQuizOptionQuote } from './chatTypes'
import { formatChatInput } from './chatInput'
import { contextSummaryPrompt, splitCompactedHistory } from './context'
import { clipAgentDebug, logAgentDebug } from './debugLog'
import { isFileAttachment, isImageAttachment } from './folderTokens'
import { isTopicMessage, localChatTitle } from './chatTitle'
import { summarizeChatTitle } from './chatTitleGeneration'
import { buildModelHistory } from './modelHistory'
import { additionalTopics, turnPromptScope } from './promptScope'
import { browserWorkflowForTurn, topicInstructions, siteToolWorkflowInstructions } from './prompts'
import { redactObject, redactText } from '../security/secretRedaction'
import { redactNative } from '../security/secureStore'
import { runAgentTurnLoop } from './subagent/runtime'
import { assembleAgentTools, availableAgentTools } from './tools'
import { useSettings } from '../app/settings'
import { claimBrowserForNewMessage } from '../browser/control'
import { experienceHostForPage, installedBrowseEntry, installedLoginEntry, uninstalledBrowseTarget, websiteRepositoryHosts } from './websiteRepository'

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
  options?: {
    sessionId?: string
    assistantId?: string
    kind?: 'watch'
    steer?: boolean
    whileBusy?: 'steer' | 'queue'
    modelText?: string
    quizAttemptRef?: AgentQuizAttemptRef
    quizOptionQuotes?: AgentQuizOptionQuote[]
    quotes?: AgentChatQuote[]
  },
) => {
  initializeChatRuntime()
  const redaction = { unboundSiteCredentials: options?.kind !== 'watch' }
  let content = redactText(text.trim(), redaction)
  const selected = options?.quotes ?? options?.quizOptionQuotes
  let quotes = selected?.length
    ? selected.map(quote => typeof quote === 'string' ? redactText(quote, redaction) : redactObject(quote))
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
  if (sessionIsStreaming(session) || chatAborts.has(sessionId)) {
    if (options?.whileBusy && !options.kind && chatAborts.has(sessionId)) {
      const steer = options.whileBusy === 'steer'
      enqueueTurn(sessionId, { text: content, files, quotes, steer })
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
  const modelText = () => formatChatInput(modelFacing || content, quotes)
  // 只有选项的消息沿用旧格式，旧版客户端仍能回到原题。
  const quoteFields = () => quotes?.every(q => typeof q !== 'string') ? { quizOptionQuotes: quotes } : { quotes }
  const userMessage: AgentChatMessage = {
    id: `user-${crypto.randomUUID()}`,
    role: 'user',
    content,
    kind: options?.kind,
    quizAttemptRef: options?.quizAttemptRef,
    ...quoteFields(),
    modelContent: quotes || (modelFacing && modelFacing !== content) ? modelText() : undefined,
    attachments,
    steps: [],
    status: 'done',
  }
  const mode = options?.kind === 'watch' ? 'new' : recoveryMode(content, options?.steer)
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

  debug({
    type: 'user',
    content: clipAgentDebug(content, 8000),
    attachments: attachments?.map((item) => item.fileName || item.folderPath || item.filePath),
  })

  const live = liveSession(sessionId)
  let initialTitle: string | undefined
  if (live) {
    if (!live.parentId && !options?.kind && (live.titleSource === 'local' || (!live.titleSource && live.title === '新对话'))
      && !live.messages.some(isTopicMessage)) {
      initialTitle = localChatTitle(userMessage)
      live.title = initialTitle
      live.titleSource = 'local'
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
    // 正文与引用一次脱敏，不把原题定位信息交给文本替换逻辑。
    const input = quotes ? {
      content,
      quotes: quotes.map(q => typeof q === 'string' ? { text: q } : { question: q.question, text: q.text }),
    } : content
    const safe = await prepareTurn(abort.signal, () => redactNative(input, redaction))
    const current = liveSession(sessionId)
    if (!current) return
    if (typeof safe === 'string') content = safe
    else {
      content = safe.content
      quotes = quotes?.map((q, i) => typeof q === 'string' ? safe.quotes[i].text : { ...q, ...safe.quotes[i] })
    }
    patchMessage(sessionId, userMessage.id, {
      content,
      ...(quotes ? { ...quoteFields(), modelContent: modelText() } : {}),
    })
    if (initialTitle && current.titleSource === 'local' && current.title === initialTitle) {
      initialTitle = localChatTitle({ ...userMessage, content, ...quoteFields() })
      current.title = initialTitle
    }
    const promptBody = modelText()
    const taskText = recovery ? taskGoalText(current.messages, assistantId) || promptBody : promptBody
    const { topics, catalog } = turnPromptScope(taskText, current, attachments, getEnabledSkillCatalog(), peekAppBrowserUrl(current.browserId))
    const localHelp = topics.has('guideOnly') || topics.has('configOnly')
    if (!localHelp && options?.kind !== 'watch') {
      await prepareTurn(abort.signal, () => attachStudyFromUserText(sessionId, content, abort.signal))
      rememberBrowserTaskIntent(sessionId, content, priorTask.goalHistory)
      streamSubjectId = Number(String(content).match(/subject_id\s*=\s*(\d+)/)?.[1] || liveSession(sessionId)?.studySubjectId)
    }
    if (!localHelp) await prepareTurn(abort.signal, () => claimBrowserForNewMessage({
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
    const [studyPrefix, browserPrefix] = localHelp ? ['', ''] : await prepareTurn(abort.signal, () => Promise.all([
      studyStatePrefix(sessionId), isBrowserChat ? browserStatePrefix(sessionId) : Promise.resolve(''),
      websiteRepositoryHosts().catch(() => undefined),
    ]))
    const envBlock = [studyPrefix, browserPrefix].filter(Boolean).join('\n').trim()
    const { modelConfigManager } = await import('../model/config')
    await prepareTurn(abort.signal, () => modelConfigManager.ready)
    const turnSystemPrompt = turnSystemContext({
      topics, catalog, overlay, platforms: modelConfigManager.getSettings().platforms,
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
    // 引文只作参考，不据此自动进入登录页。
    const loginText = quotes ? content : promptBody
    const entry = !localHelp && !checkpoint && !options?.kind && (!currentUrl || isBrowserHome(currentUrl))
      ? await prepareTurn(abort.signal, async () => requestsLogin(loginText)
        ? installedLoginEntry(loginText).catch(() => undefined)
        : installedBrowseEntry(content).catch(() => undefined)) : undefined
    const shortcutHost = !localHelp && !entry && !checkpoint && !options?.kind && !attachments?.length && isBrowserHome(currentUrl)
      ? await prepareTurn(abort.signal, () => uninstalledBrowseTarget(content).catch(() => undefined)) : undefined
    const entryAvailable = () => Boolean(entry && isBrowserHome(peekAppBrowserUrl(liveBrowserId())))
    const currentTools = () => {
      if (topics.has('guideOnly')) return []
      const available = availableAgentTools(assembleAgentTools(peekAppBrowserUrl(liveBrowserId())), useSettings().settings.search)
      return topics.has('configOnly') ? available.filter(t => t.function.name === 'get_question_server_config') : available
    }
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
      openingQuestionConfig: topics.has('configOnly') ? { includeJson: /JSON|完整配置|粘贴|复制|原文|配置代码|(?:给我|发我|贴出).{0,12}配置/i.test(taskText) } : undefined,
      hasWebsiteEntry: entry && !attachments?.length ? entryAvailable : undefined,
      openingPage: !localHelp && browserId && currentUrl && !checkpoint && !changedGoal && !options?.kind && !options?.steer &&
        !quotes && asksAboutPage({
          url: currentUrl, text: content, hasAttachments: !!attachments?.length || !!current.attachments?.length,
          hasPriorContext: !!history.length || !!compacted.summary || !!overlay,
        })
        ? { id: browserId, url: currentUrl } : undefined,
      liveTools: currentTools,
      liveContext: async () => {
        if (localHelp) return ''
        const current = sessions.value.find(item => item.id === sessionId)
        const id = liveBrowserId()
        const assistant = current?.messages.find(message => message.id === assistantId)
        const steps = assistant?.steps || []
        const extra = topicInstructions(additionalTopics(topics, steps, !!id))
        if (shortcutHost && !steps.length && isBrowserHome(peekAppBrowserUrl(id))) {
          return [extra, '目标站点是 ' + shortcutHost + '，尚未加载站点工具。先用 browser_home_shortcuts(action=list) 获取对应入口，按域名核对后打开。到站后查看实时工具，无需读取其他网站的 Skill。'].filter(Boolean).join('\n')
        }
        if (entry && entryAvailable() && !steps.some(step => step.name.startsWith('browser_'))) {
          const hint = 'tool' in entry
            ? '【已安装网站的登录入口】' + entry.url + '。直接用 browser_navigate 打开。到站后用实时目录中的 ' + entry.tool + '，它会核对登录状态及处理安全填写。无需预加载、重复安装或提前读文件。'
            : '【已安装网站的浏览入口】' + entry.url + '。第一步直接用 browser_navigate 打开。到站后按用户目标直接调用实时目录里的站点工具。无需提前读文件、加载工具、安装或搜索。'
          return [extra, hint].filter(Boolean).join('\n')
        }
        if (!id) return extra
        const url = peekAppBrowserUrl(id) || ''
        const available = currentTools()
        const workflow = browserWorkflowForTurn(available, steps, { url, text: taskText, hasAttachments: Boolean(attachments?.length) })
        const preferSiteTools = workflow === siteToolWorkflowInstructions
        const refs = preferSiteTools ? null : await loadLiveExploreRefs(id, url)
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
    if (finished && initialTitle && titleModel) {
      void summarizeChatTitle(sessionId, { modelId: titleModel.id, title: initialTitle })
    }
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
  sendChatMessage(entry.text, entry.files, { sessionId, steer: entry.steer, quotes: entry.quotes })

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
