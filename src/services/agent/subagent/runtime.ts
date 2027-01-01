import { latestContextSample } from '../../model/contextBudget'
import { createChatToolContext } from '../chatToolContextFactory'
import { createHostToolRunner } from '../hostToolRunner'
import { createTabReadback } from '../tabReadback'
import { isWebsiteHostCommand, isWebsiteRuntimeToolName } from '../websiteRuntime/protocol'
import { LOAD_AGENT_TOOLS, loadAgentTools, modelAgentTools } from '../toolDiscovery'
import { toolRegistry, validateToolCall } from '../core/tools'
import { hostCommandCatalog } from '../websiteRuntime/hostTools'
import { websiteCheckpoints } from '../websiteRuntime/checkpoints'
import { capturePopupNavigation } from '../websiteRuntime/popupReturn'
import { websitePrimaryHost } from '../websiteIdentity'
import { installedWebsiteRuntimeTool } from '../websiteRepository'
import { watch } from 'vue'
import { chatLoginRequests, pendingWebsiteVerification } from '../chatLogin'
import { pendingAgentApproval } from '../agentApproval'
import { createRunController } from '../core/controller'
import { readOperationDocument } from '../operationDocument'
import { createPendingPageLimit } from '../core/readProgress'
import { taskStateContext } from '../core/taskContext'
import { taskGoalText } from '../taskGoals'
import { failedToolReceipt, receiptToolName, toolReceipt } from '../core/receipt'
import { newRun, RunBudgetError } from '../core/run'
import { browserMutation } from '../core/browserEffects'
import { isBrowserSessionTool } from '../toolPolicy'
import { redactObject, redactText } from '../../security/secretRedaction'
import { PendingCredentials } from '../../security/credentialCall'
import { restoreChatTitle } from '../chatTitle'
/** 组 prompt + runTextModel + executeChatTool。父入口和子 Agent 共用。 */
import type { ImportStepPreview } from '../../app/importTasks'
import { emitStudyGraphStream } from '../../study/graphStream'
import { collectGraphNodes, extractMermaidSource } from '../../../utils/study/studyGraph'
import { getQuizCards, parseQuizCards, resolveQuizTitle, saveQuizTitle } from '../../../utils/question/quizPractice'
import { describeActivity } from '../activity'
import type { AgentChatMessage, AgentQuizOptionQuote } from '../chatTypes'
import type { AgentToolRole } from '../toolContext'
import {
  flushChatCheckpoint,
  activeModelRequests,
  addChildStep,
  addStep,
  liveSession,
  patchChildStep,
  patchMessage,
  patchStep,
  sessions,
} from '../chatStore'
import { clipAgentDebug, logAgentDebug } from '../debugLog'
import { executeChatTool } from '../executeChatTool'
import { parseQuestions } from '../import'
import { TOOL_RESULT_KEEP } from '../modelHistory'
import { projectToolResult } from '../../model/toolResultProjection'
import { isModelStopped, runTextModel, type ModelToolCall, type RunTextModelOptions } from '../../model/runner'
import { parseToolArgs } from '../toolArgs'
import { createBrowserControlGate } from '../browserControlGate'
import { browserControlRevision, userControlsBrowser } from '../../browser/control'
import { attachmentReceipt, openingObservation, pageUnavailable, type OpeningPage } from '../openingObservation'
import { fileTool } from '../importEvidence'
import { isQuestionConfig, questionConfigReply } from '../questionConfigReply'
import { createWebReplyReview, imageUnavailableHint } from '../replyReview'
import { peekAppBrowserUrl } from '../../browser/appBrowser'
import { createWatchContinuation } from '../watchContinuation'
import { isReadOnlyReviewGoal, reviewEvidence } from '../observationReview'
import { browserWorkEvidence } from '../finishGate'
import { budgetSummary, canReviewFinalReply, createTaskCompletionCheck, priorActionReceipts, type AgentTaskOutcome } from '../taskCompletion'

export type RunAgentTurnLoopInput = {
  sessionId: string
  assistantId: string
  abort: AbortController
  modelPrompt: string
  taskText?: string
  browserPrefixTokens?: number
  userContent?: unknown
  history?: RunTextModelOptions['history']
  systemPrompt: string
  tools: unknown[]
  deferTools?: boolean
  openingPage?: OpeningPage
  liveTools?: () => unknown[] | Promise<unknown[]>
  liveContext?: () => string | Promise<string>
  maxRounds: number
  timeoutMs: number
  isBrowserChat: boolean
  role?: AgentToolRole
  parentSessionId?: string
  parentAssistantId?: string
  parentStepId?: string
  jobId?: string
  streamSubjectId?: number
  onDrawingGraph?: () => void
}

export type RunAgentTurnLoopResult = {
  text: string
  aborted: boolean
  failed?: string
  taskOutcome?: AgentTaskOutcome
}

export const runAgentTurnLoop = async (input: RunAgentTurnLoopInput): Promise<RunAgentTurnLoopResult> => {
  const {
    sessionId,
    assistantId,
    abort,
    modelPrompt,
    userContent,
    history,
    systemPrompt,
    tools,
    liveTools,
    liveContext,
    maxRounds,
    timeoutMs,
    isBrowserChat,
    role = 'parent',
    parentSessionId,
    parentAssistantId,
    parentStepId,
    jobId,
    streamSubjectId,
    onDrawingGraph,
  } = input

  const controlGate = createBrowserControlGate(parentSessionId || sessionId, abort.signal)
  let browserRevealRequested = false
  const onBrowserNavigation = () => {
    if (browserRevealRequested || parentSessionId || role !== 'parent' || abort.signal.aborted) return
    browserRevealRequested = true
    void import('../agentBrowser').then(({ requestAgentBrowserReveal }) => {
      if (!abort.signal.aborted) requestAgentBrowserReveal(sessionId)
    })
  }
  const debug = (entry: Record<string, unknown>) =>
    logAgentDebug(parentSessionId || sessionId, { kind: isBrowserChat ? 'browser' : 'study', ...entry })

  const liveMessage = () =>
    sessions.value.find((item) => item.id === sessionId)
      ?.messages.find((message) => message.id === assistantId)
  const currentCatalog = async () => await liveTools?.() ?? tools
  const pageUrl = () => peekAppBrowserUrl(liveSession(sessionId)?.browserId || '')
  const commandTools = hostCommandCatalog(currentCatalog)
  const tabReadback = createTabReadback(() => ({
    id: liveSession(sessionId)?.browserId || '', url: pageUrl(), revision: browserControlRevision(sessionId),
  }), peekAppBrowserUrl)
  const goalText = taskGoalText(liveSession(sessionId)?.messages || [], assistantId)
  const run = createRunController({
    run: liveMessage()?.run || newRun(assistantId),
    readOnlyReview: !!goalText && isReadOnlyReviewGoal(goalText),
    changed: checkpoint => { if (liveMessage()) patchMessage(sessionId, assistantId, { run: checkpoint }) },
    checkpoint: flushChatCheckpoint,
    readOperationDocument,
    browserReadScope: id => ({ revision: browserControlRevision(parentSessionId || sessionId), url: peekAppBrowserUrl(id) }),
    popupNavigation: (opener, ref) => capturePopupNavigation(liveSession(parentSessionId || sessionId), opener, ref, peekAppBrowserUrl),
    validateTool: async call => {
      const available = input.deferTools && call.name === LOAD_AGENT_TOOLS
        ? modelAgentTools([...toolRegistry(await currentCatalog()).values()], liveSession(sessionId), undefined, installedWebsiteRuntimeTool, pageUrl())
        : await commandTools(call.name)
      return validateToolCall(available, call, { includeArgumentHint: true })
    },
    prepareBrowser: async () => {
      const { ensureAgentBrowser } = await import('../agentBrowser')
      return ensureAgentBrowser(parentSessionId || sessionId)
    },
    browserTabs: () => liveSession(parentSessionId || sessionId)?.browserIds || [liveSession(parentSessionId || sessionId)?.browserId || ''].filter(Boolean),
    selectBrowser: async id => {
      const session = liveSession(parentSessionId || sessionId)
      const { browserIdsForChat, bindChatBrowser, ensureAgentBrowser } = await import('../agentBrowser')
      const { listAppBrowsers } = await import('../../browser/appBrowser')
      if (!session || !browserIdsForChat(session).includes(id) || !listAppBrowsers().some(tab => tab.id === id)) return false
      bindChatBrowser(session.id, id)
      return await ensureAgentBrowser(session.id) === id
    },
    browserId: () => liveSession(parentSessionId || sessionId)?.browserId || '', signal: abort.signal,
  })
  run.state('running')
  // 旧会话清单供模型参考，只有本轮实际更新的清单才约束本轮。
  const prior = priorActionReceipts(liveSession(sessionId), assistantId)
  const taskSnapshot = () => {
    const message = liveMessage()
    const steps = message?.steps || []
    const browserId = liveSession(parentSessionId || sessionId)?.browserId || ''
    const url = browserId ? peekAppBrowserUrl(browserId) : ''
    const review = reviewEvidence(goalText, steps, browserId, url)
    return { prior, goalText, todos: message?.todos || [], steps, browserId, url, ...review,
      ...(review.reviewObservationId && steps.some(step => isWebsiteRuntimeToolName(step.name))
        ? browserWorkEvidence(browserId, parentSessionId || sessionId) : {}) }
  }
  const completion = createTaskCompletionCheck(taskSnapshot)
  const visibleText = (text?: string) => Boolean(String(text || '').replace(/\u200B/g, '').trim())
  const stripMarks = (text: string) => redactText(String(text || '').replace(/\u200B/g, ''))
  let consultedSitePath = ''
  let siteActionFailures = 0
  let agreementDeclined = false
  let serverChangeDeclined = false
  let browserBlock: { reason: 'page_load_timeout' | 'task_blocked'; summary: string } | undefined
  const pendingPageLimit = createPendingPageLimit()
  let acceptedSummary: string | undefined
  let progressReport = false
  let formNeedsReview = false
  let skippedRounds = 0
  let configReply: string | undefined
  let receiptReply: string | undefined
  let limitReply: string | undefined
  const reportLimit = () => {
    limitReply = budgetSummary(taskSnapshot(), liveMessage()?.run)
    return limitReply
  }
  let awaitingTool = false
  let spokenText = ''
  let roundBase = ''
  const liveContent = () => stripMarks(liveMessage()?.content || '')
  const joinRound = (text: string) => {
    const piece = stripMarks(text)
    const base = stripMarks(roundBase || spokenText || liveContent())
    if (!piece.trim()) return base
    if (!base.trim()) return piece
    if (piece === base || piece.startsWith(base)) return piece
    if (base.startsWith(piece)) return base
    const parts = base.split(/\n\n+/)
    const last = parts[parts.length - 1] || ''
    if (last && (piece === last || piece.startsWith(last))) {
      return [...parts.slice(0, -1), piece].join('\n\n')
    }
    if (last && last.startsWith(piece)) return base
    return `${base}\n\n${piece}`
  }
  const keepSpoken = () => {
    const current = liveContent().trim()
    if (current) spokenText = current
  }
  const beginRound = () => {
    keepSpoken()
    roundBase = spokenText || liveContent()
  }
  let streamPaint = 0
  let streamHold: Partial<AgentChatMessage> | null = null
  const flushStreamHold = () => {
    if (streamPaint) {
      window.cancelAnimationFrame(streamPaint)
      streamPaint = 0
    }
    if (!streamHold) return
    const hold = streamHold
    streamHold = null
    if (abort.signal.aborted || liveMessage()?.status !== 'streaming') return
    patchMessage(sessionId, assistantId, hold)
  }
  const streamPatch = (patch: Partial<AgentChatMessage>) => {
    streamHold = { ...streamHold, ...patch }
    if (streamPaint) return
    streamPaint = window.requestAnimationFrame(() => {
      streamPaint = 0
      flushStreamHold()
    })
  }
  const streamText = (text: string) => {
    const next = joinRound(text)
    if (!stripMarks(text).trim() && visibleText(liveContent())) {
      streamPatch({ waiting: awaitingTool, status: 'streaming' })
      return
    }
    if (next === spokenText && next === liveContent()) {
      streamPatch({
        waiting: awaitingTool || !visibleText(next),
        status: 'streaming',
      })
      return
    }
    if (next.trim()) spokenText = next
    streamPatch({
      content: next,
      waiting: awaitingTool || !visibleText(next),
      status: 'streaming',
    })
    const mermaid = extractMermaidSource(next)
    if (mermaid) {
      onDrawingGraph?.()
      emitStudyGraphStream({
        subjectId: Number.isFinite(streamSubjectId) ? streamSubjectId : undefined,
        mermaid,
        streaming: true,
      })
    }
  }
  const waitForFirstToken = (clearContent = false) => {
    if (!clearContent) keepSpoken()
    flushStreamHold()
    patchMessage(sessionId, assistantId, {
      ...(clearContent ? { content: '' } : {}),
      waiting: true,
      status: 'streaming',
    })
  }

  let waitingForApproval = false
  let waitingForVideo = false
  let runningChapterWorkflow = false
  const pauseListeners = new Set<(paused: boolean) => void>()
  const updateTimeout = () => pauseListeners.forEach(listener => listener(waitingForVideo || waitingForApproval || runningChapterWorkflow))
  const chatId = parentSessionId || sessionId
  const stopApprovalWatch = watch(() => Boolean(pendingAgentApproval(sessionId))
    || chatLoginRequests.has(chatId) || pendingWebsiteVerification.has(chatId), pending => {
    // Only the active login form replaces this round's commentary. Keep
    // previous rounds and stream the rest of a mixed request normally.
    if (pending && role === 'parent' && (pendingAgentApproval(sessionId)?.kind === 'agreement'
      || chatLoginRequests.has(chatId) || pendingWebsiteVerification.has(chatId))) {
      flushStreamHold()
      spokenText = roundBase
      if (liveMessage()?.status === 'streaming') patchMessage(sessionId, assistantId, { content: roundBase })
    }
    waitingForApproval = pending
    run.state(pending ? 'waiting_user' : waitingForVideo ? 'waiting_video' : 'running')
    updateTimeout()
    void flushChatCheckpoint().catch(() => undefined)
  }, { flush: 'sync' })
  const continueVideo = role === 'parent' ? createWatchContinuation({
    sessionId, signal: abort.signal,
    browserId: () => liveSession(sessionId)?.browserId || '',
    expectedWatch: () => [...(liveMessage()?.steps || [])].reverse().find(step => step.name === 'browser_watch'
      && step.status === 'done' && parseToolArgs(step.result || '').watching === true)?.id,
    canFinish: () => Boolean(completion.terminal()),
    waiting: value => {
      run.state(waitingForApproval ? 'waiting_user' : value ? 'waiting_video' : 'running')
      waitingForVideo = value
      updateTimeout()
      void flushChatCheckpoint().catch(() => undefined)
      flushStreamHold()
      if (liveMessage()?.status === 'streaming') patchMessage(sessionId, assistantId, { awaitingVideo: value, waiting: !value })
    },
  }) : async () => undefined

  const pendingCredentials = role === 'parent' && !parentSessionId && !jobId ? new PendingCredentials() : undefined
  try {
    await flushChatCheckpoint()
    let startupContext = ''

    const retrySchemas = new Set<string>()
    const projectTools = (available: unknown[], vision = false) =>
      modelAgentTools([...toolRegistry(available).values()], liveSession(sessionId), undefined, installedWebsiteRuntimeTool, pageUrl(), vision, retrySchemas)
    const currentModelTools: NonNullable<RunTextModelOptions['liveTools']> = async features => {
      const catalog = [...toolRegistry(await currentCatalog()).values()]
      // After the host accepts a finish, keep the final answer turn focused
      // on the receipt. This only changes the advertised tools, never the
      // live registry or the checks for pending work and video continuations.
      const visible = completion.terminal() === 'done'
        ? catalog.filter(tool => !tool.function.name.startsWith('browser_'))
        : catalog
      return input.deferTools ? projectTools(visible, features?.vision) : visible
    }
    const agentTask = input.taskText ?? modelPrompt
    const modelOptions: RunTextModelOptions = {
      pendingCredentials,
      timeoutMs,
      validateTools: true,
      resolveAvailableTool: input.deferTools
        ? async name => toolRegistry(await currentCatalog()).get(name)
        : undefined,
      independentToolStepIds: true,
      compactBrowserContext: isBrowserChat,
      userContent,
      signal: abort.signal,
      tools: input.deferTools ? projectTools(tools) : tools,
      liveTools: currentModelTools,
      replyAfterTools: allSkipped => {
        if (browserBlock) return browserBlock.summary
        // 仅模型明确选择直接交付且本轮只有这次调用时，原样展示配置。
        if (configReply && liveMessage()?.steps.filter(step => step.kind === 'tool').length === 1 && !completion.active) {
          receiptReply = configReply
          return receiptReply
        }
        // Give the model one chance to answer from the receipt. Repeated stale calls
        // must not spend the rest of the turn on an already accepted browser goal.
        skippedRounds = allSkipped ? skippedRounds + 1 : 0
        if ((progressReport || skippedRounds >= 2 || run.atLimit()) && acceptedSummary && completion.terminal() === 'done') {
          completion.beforeComplete(0)
          receiptReply = acceptedSummary
          return receiptReply
        }
        if (run.atLimit()) return reportLimit()
        if (!completion.terminal() && run.repeatedReadLimit()) {
          limitReply = budgetSummary(taskSnapshot(), liveMessage()?.run, 'repeated_observation')
          return limitReply
        }
      },
      skipTool: call => {
        if (run.atLimit() && !isWebsiteHostCommand(call.name)) {
          return JSON.stringify({ ok: false, dispatched: false, reason: 'budget' })
        }
        if (!isBrowserSessionTool(call.name)) return
        if (browserBlock) return JSON.stringify({ ok: false, dispatched: false, reason: browserBlock.reason, error: browserBlock.summary })
        // A model may queue a submit or a query behind an invalid field.
        // Skip it before registering a step, including on schema rejection.
        // Readback is still allowed. Only a new model response can retry.
        if (formNeedsReview && (browserMutation(call.name) || isWebsiteRuntimeToolName(call.name) ||
          ['browser_eval', 'browser_speech_input', 'browser_dialog', 'browser_finish', 'browser_select_tab'].includes(call.name))) {
          return JSON.stringify({ ok: false, dispatched: false, reason: 'form_changed',
            hint: '前一项表单修改未确认，本轮后续操作未执行。先核对当前字段，再单独处理未完成项。' })
        }
        if (acceptedSummary !== undefined) {
          return JSON.stringify({ ok: false, dispatched: false, reason: 'already_completed',
            hint: '网页任务已验收，请根据已有回执回答，不要再操作网页。' })
        }
      },
      systemPrompt,
      useAgentModel: true,
      agentTask,
      // A local turn can open a browser midway. Review activates only
      // after an actual page observation, never from the request alone.
      replyReview: createWebReplyReview(agentTask),
      imageUnavailableHint,
      openingObservation: async () => {
        if (!input.openingPage || abort.signal.aborted) return
        if (startupContext || role !== 'parent' || parentSessionId || liveMessage()?.run?.needsObservation ||
          liveMessage()?.steps?.length) throw new Error(pageUnavailable)
        const catalog = toolRegistry(await currentCatalog())
        if (!catalog.has('browser_get_page') || [...catalog.keys()].some(isWebsiteRuntimeToolName)) throw new Error(pageUnavailable)
        const bound = input.openingPage
        const opening = await openingObservation(bound, () => ({
          id: liveSession(sessionId)?.browserId || '', url: pageUrl(),
          revision: browserControlRevision(sessionId), userControls: userControlsBrowser(sessionId),
        }), id => hostTool('browser_get_page', {}, id, read => attachmentReceipt(bound, read)))
        if (!opening && !abort.signal.aborted) throw new Error(pageUnavailable)
        return opening
      },
      previousContext: latestContextSample(liveSession(sessionId)?.messages),
      onContextSample: sample => {
        if (abort.signal.aborted || liveMessage()?.status !== 'streaming') return
        patchMessage(sessionId, assistantId, { contextSample: {
          ...sample, browserId: liveSession(sessionId)?.browserId, browserPrefix: input.browserPrefixTokens,
        } })
      },
      history,
      maxRounds,
      liveContext: () => controlGate.liveContext(async () => [
        startupContext, await liveContext?.() || '', run.context(), taskStateContext(liveSession(sessionId), assistantId, prior),
        completion.terminal() === 'done' ? '【网页任务已收尾】宿主已接受本轮完成回执。根据已核对的结果回复，无需再次查网页或重复收尾。' : '',
      ].filter(Boolean).join('\n')),
      beforeComplete: async (remaining, response) => {
        const recovery = !completion.terminal() ? run.beforeComplete() : undefined
        if (recovery) return recovery
        const continuation = await continueVideo()
        const message = liveMessage()
        if (role === 'parent' && response && !continuation && message
          && !completion.terminal() && canReviewFinalReply(taskSnapshot())
          && toolRegistry(await currentCatalog()).has('browser_finish')) {
          const receipt = await hostTool('browser_finish', { status: 'done', summary: response.slice(0, 600) })
          if (!receipt.finished && receipt.error) return String(receipt.error)
        }
        return completion.beforeComplete(remaining, continuation)
      },
      subscribePause: listener => {
        pauseListeners.add(listener); listener(waitingForVideo || waitingForApproval || runningChapterWorkflow)
        return () => { pauseListeners.delete(listener) }
      },
      onTurnTranscript: (items) => {
        flushStreamHold()
        const prev = liveMessage()?.transcript || []
        patchMessage(sessionId, assistantId, {
          transcript: redactObject([...prev, ...items]),
        })
      },
      executeTool: async (call: ModelToolCall) => {
        if (serverChangeDeclined && call.name === 'question_server') {
          const { action } = parseToolArgs(call.arguments)
          if (action === 'start' || action === 'stop') {
            return JSON.stringify({ ok: false, action, denied: true, dispatched: false, changed: false,
              error: '用户已取消本轮服务变更，未再次请求确认。仍可查询状态和配置。' })
          }
        }
        if (agreementDeclined && isBrowserSessionTool(call.name) && call.name !== 'browser_finish') {
          return JSON.stringify({ ok: false, denied: true, dispatched: false, reason: 'agreement_declined', error: '用户已取消登录' })
        }
        if (input.deferTools && call.name === LOAD_AGENT_TOOLS) {
          return run.execute(call, async () => loadAgentTools([...toolRegistry(await currentCatalog()).values()], parseToolArgs(call.arguments).names))
        }
        const dispatch = () => controlGate.runTool(call, browserEpoch => run.execute(call, async expectedBrowserId => executeChatTool({
          call,
          ctx: await createChatToolContext({
            call, sessionId, assistantId, abort: abort.signal, browserEpoch,
            role, parentSessionId, parentAssistantId, parentStepId, jobId,
            onBrowserNavigation, expectedBrowserId: expectedBrowserId || call.hostReadTab, onDrawingGraph,
            invokeHostTool: (name, args) => hostTool(name, args),
          }),
        })))
        let result: string
        const resumesWebsiteWorkflow = call.name === 'browser_workflows' && parseToolArgs(call.arguments).action === 'resume'
        if (isWebsiteRuntimeToolName(call.name) || resumesWebsiteWorkflow) {
          // Package invocation enforces its own active deadline. Media/form waits
          // must also pause the parent model deadline for every website.
          runningChapterWorkflow = true
          updateTimeout()
          try { result = await dispatch() }
          finally { runningChapterWorkflow = false; updateTimeout() }
        } else result = await dispatch()
        const receipt = parseToolArgs(result)
        if ((call.name === 'get_question_server_config' || call.name === 'question_server') && role === 'parent' && !parentSessionId &&
          receipt.ok === true && isQuestionConfig(receipt)) {
          const args = parseToolArgs(call.arguments)
          if (args.reply_directly === true) configReply = questionConfigReply(receipt, args.action === 'ocs_json')
        }
        if (receipt.reason === 'agreement_declined') agreementDeclined = true
        if (call.name === 'question_server' && receipt.denied === true) serverChangeDeclined = true
        if (pendingPageLimit(call.name, receipt, liveSession(parentSessionId || sessionId)?.browserId || '',
          browserControlRevision(parentSessionId || sessionId))) {
          browserBlock = { reason: 'page_load_timeout',
            summary: '连续三次等待后，网页仍在加载，页面内容没有变化。已暂停重复读取，尚未核实的内容无法确认。页面加载完成后可以说“继续”。' }
        }
        if (isWebsiteRuntimeToolName(call.name) || resumesWebsiteWorkflow) {
          const site = toolReceipt(receipt).result
          const timedOut = receipt.ok === false && receipt.reason === 'website_tool_timeout'
          if (timedOut || (receipt.ok === true && site?.pageLoadTimedOut && site.noProgress && site.complete === false)) {
            const reason = timedOut ? '网站工具执行超时' : '网页加载超时'
            const summary = receipt.workflowPending === true && receipt.workflow_id
              ? reason + '，已保留进度。请保持当前页面打开，稍后说“继续”，我会先核对原任务。'
              : reason + '，已暂停操作。请保持当前页面打开，稍后说“继续”。'
            browserBlock = { reason: 'page_load_timeout', summary }
          }
        }
        if (role === 'parent' && !parentSessionId && !run.atLimit() &&
          (call.name === 'browser_select_tab' || (call.name === 'browser_click' && receipt.popupNavigation))) {
          const withPage = await tabReadback(call, receipt, id => hostTool('browser_get_page', {}, id))
          if (withPage) return withPage
        }
        const finished = call.name === 'browser_finish' ? receipt : null
        if (role === 'parent' && finished?.ok === true && finished.status === 'watching') {
          const continuation = await continueVideo()
          return JSON.stringify({ ...finished, finished: false, status: 'active',
            hint: continuation || '视频任务仍未完成，核对当前监控和页面状态后继续，不要输出最终结果。' })
        }
        return result
      },
      onEvent: (event) => {
        if (abort.signal.aborted || liveMessage()?.status !== 'streaming') return
        if (event.type === 'tool_rejected') {
          run.rejected()
          if (retrySchemas.size < 4) retrySchemas.add(event.name)
          return
        }
        if (event.type === 'tool_stalled') { run.repeatedRead(event.name); return }
        if (event.type === 'request') {
          activeModelRequests.set(assistantId, event.modelName)
          run.request(event.inputTokens)
          return
        }
        if (event.type === 'response_end') {
          run.responseEnd()
          activeModelRequests.delete(assistantId)
          return
        }
        if (event.type === 'usage') { run.usage(event.outputTokens, event.reportedInputTokens); return }
        if (event.type === 'context_compacted') { run.compacted(event.beforeTokens, event.afterTokens); return }
        if (event.type === 'round_start') {
          formNeedsReview = false
          run.roundStart()
          retrySchemas.clear()
          awaitingTool = false
          beginRound()
          waitForFirstToken(false)
          return
        }
        if (event.type === 'text') return
        if (event.type === 'reasoning') {
          const message = liveMessage()
          const text = [message?.reasoning, event.text].filter(Boolean).join('\n\n')
          const limit = 64_000
          patchMessage(sessionId, assistantId, {
            reasoning: text.length > limit ? `…（较早的思考已省略）\n\n${text.slice(-limit)}` : text,
            reasoningDurationMs: (message?.reasoningDurationMs ?? 0) + event.durationMs,
          })
          return
        }
        if (event.type === 'tool_pending') {
          awaitingTool = true
          waitForFirstToken(false)
          return
        }
        if (event.type === 'tool_start') {
          run.toolStart()
          activeModelRequests.delete(assistantId)
          awaitingTool = true
          waitForFirstToken(false)
          const args = parseToolArgs(event.arguments)
          debug({
            type: 'tool_start',
            name: event.name,
            arguments: clipAgentDebug(event.arguments),
            parsed: args,
            nodes: event.name === 'set_knowledge_graph' ? collectGraphNodes(args, event.arguments) : undefined,
          })
          const activity = describeActivity(event.name, args, 'running')
          flushStreamHold()
          const step = {
            id: event.id,
            kind: 'tool' as const,
            name: event.name,
            label: activity.label,
            target: activity.target,
            title: event.name === 'present_quiz' ? resolveQuizTitle(args) : undefined,
            preview: event.name === 'save_questions'
              ? parseQuestions(args.questions) as ImportStepPreview[]
              : event.name === 'present_quiz'
                ? parseQuizCards(args.questions) as ImportStepPreview[]
                : undefined,
            previewCount: event.name === 'save_questions'
              ? parseQuestions(args.questions).length
              : event.name === 'present_quiz'
                ? parseQuizCards(args.questions).length
                : undefined,
            status: 'running' as const,
            startedAt: Date.now(),
            arguments: event.arguments,
            jobId,
          }
          addStep(sessionId, assistantId, step)
          if (parentSessionId && parentAssistantId && parentStepId) {
            addChildStep(parentSessionId, parentAssistantId, parentStepId, step)
          }
          return
        }
        if (event.type === 'tool_end') {
          run.toolEnd()
          let extra: any = null
          try {
            extra = JSON.parse(event.result)
          } catch {
            extra = null
          }
          const parsedError = extra && typeof extra === 'object' ? extra.error : null
          if (event.name === 'read_agent_skill_file' && extra?.id === 'site-learn' && /^sites\/[^/]+\/SKILL\.md$/.test(extra.path || '') && !extra.error) consultedSitePath = extra.path
          if (consultedSitePath === `sites/${websitePrimaryHost(peekAppBrowserUrl(liveSession(sessionId)?.browserId || ''))}/SKILL.md` && /^browser_(click|click_text)$/.test(event.name) && (extra?.reason === 'not_found' || extra?.failGate)) {
            siteActionFailures++
            if (siteActionFailures >= 2) patchMessage(sessionId, assistantId, { skillEvidence: [{ path: consultedSitePath, verifiedAt: Date.now(), browserId: liveSession(sessionId)?.browserId || '', outcome: 'needs_review' }] })
          }
          if (event.name === 'browser_finish' && extra?.ok && extra.finished && extra.status === 'done' && ['updated', 'covered'].includes(extra.learning?.decision) && extra.learning?.path) {
            patchMessage(sessionId, assistantId, { skillEvidence: [{ path: extra.learning.path, verifiedAt: Date.now(), browserId: liveSession(sessionId)?.browserId || '', outcome: 'validated' }] })
          }
          const receipt = receiptToolName(event.name, extra) || fileTool(event.name) || event.name === 'save_questions'
            || event.name === 'browser_get_page' || extra?.accountAction ? toolReceipt(extra) : undefined
          const status: 'failed' | 'done' = event.error || failedToolReceipt(event.name, extra) ? 'failed' : 'done'
          if (/^browser_(?:type|set_checked|select_option|speech_input|upload)$/.test(event.name) &&
            (status === 'failed' || !extra || extra.dispatched === false || extra.snapshotStale || extra.snapshotError ||
              extra.busy || extra.loading || extra.requiresRefresh || extra.resultUncertain || extra.pendingOperations?.length)) {
            formNeedsReview = true
          }
          debug({
            type: 'tool_end',
            name: event.name,
            status,
            result: clipAgentDebug(event.result),
            error: event.error || parsedError,
          })
          const activity = describeActivity(event.name, extra, status, extra)
          const quizCards = event.name === 'present_quiz'
            || event.name === 'list_campus_questions'
            || event.name === 'list_campus_uncategorized_questions'
            || event.name === 'search_campus_questions'
            || event.name === 'save_campus_questions'
            || event.name === 'update_campus_question'
            ? getQuizCards(event.id)
            : []
          const quizTitle = quizCards.length
            ? String(extra?.title || resolveQuizTitle(extra) || '').trim()
            : ''
          if (quizTitle) saveQuizTitle(event.id, quizTitle)
          flushStreamHold()
          const patch = {
            status,
            label: activity.label,
            target: activity.target,
            title: quizTitle || undefined,
            detail: event.error || (typeof parsedError === 'string' ? parsedError : parsedError ? JSON.stringify(parsedError) : undefined),
            ...(receipt ? { receipt } : {}),
            result: projectToolResult(event.result, TOOL_RESULT_KEEP, event.id),
            finishedAt: Date.now(),
            ...(quizCards.length ? {
              preview: quizCards as ImportStepPreview[],
              previewCount: quizCards.length,
            } : {}),
          }
          patchStep(sessionId, assistantId, event.id, patch)
          // 以宿主验收后的回执为准。被拒绝的收尾仍须交回模型处理。
          if (event.name === 'browser_finish') {
            const terminal = completion.terminal()
            const summary = typeof extra?.summary === 'string' ? extra.summary.trim() : ''
            if (terminal === 'done') {
              acceptedSummary = summary
              progressReport = extra?.report_only === true
            }
            if (terminal === 'blocked' && summary) browserBlock = { reason: 'task_blocked', summary }
          }
          if (parentSessionId && parentAssistantId && parentStepId) {
            patchChildStep(parentSessionId, parentAssistantId, parentStepId, event.id, patch)
          }
          waitForFirstToken(false)
        }
      },
    }
    const hostTool = createHostToolRunner({ ...modelOptions, tools, liveTools: commandTools }, assistantId)
    const pendingWorkflows = await websiteCheckpoints.list(sessionId).catch(() => {
      startupContext = '【网站检查点暂不可读】普通对话可继续。本轮关闭网站快捷启动，不自动恢复或覆盖未读状态；网站流程需先解决安全存储错误。'
      return []
    })
    if (pendingWorkflows.length) startupContext = `【网站流程检查点】${JSON.stringify(pendingWorkflows.map(({ id, name, browserId }) => ({ id, name, browserId })))}。结合用户本轮目标决定是否使用 browser_workflows 恢复或丢弃；恢复须先读取实际页面，不能重复已完成的提交。`
    const finalText = await runTextModel(modelPrompt, (delta) => {
      if (abort.signal.aborted || liveMessage()?.status !== 'streaming') return
      streamText(delta)
    }, modelOptions).catch(error => {
      if (!(error instanceof RunBudgetError) || abort.signal.aborted) throw error
      const text = reportLimit()
      if (!text) throw error
      modelOptions.onTurnTranscript?.([{ role: 'assistant', content: text }])
      return text
    })

    if (abort.signal.aborted) {
      return { text: liveContent(), aborted: true }
    }
    flushStreamHold()
    const liveNow = liveMessage()?.content || ''
    const enforcedReply = browserBlock?.summary || receiptReply || limitReply
    const assistantContent = enforcedReply ? joinRound(enforcedReply) : visibleText(liveNow)
      ? liveNow
      : joinRound(finalText || '')
    // 运行状态把未完成与阻塞合并，必须在终态检查点同时保存任务结果，重启后 CLI 才能区分。
    const outcome = browserBlock ? 'blocked' : limitReply ? 'incomplete' : completion.outcome
    if (outcome === 'incomplete') patchMessage(sessionId, assistantId, { taskOutcome: outcome, content: assistantContent })
    await run.finish(outcome === 'blocked' || outcome === 'incomplete' ? 'blocked' : 'completed', limitReply ? 'budget' : undefined)
    return { text: assistantContent,
      aborted: false, taskOutcome: outcome }
  } catch (error) {
    // A failed registration must not be replayed when the user says "continue".
    // Mask only exact literals in this user turn, never a model guess or history.
    const session = liveSession(sessionId)
    const reply = session?.messages.at(-1)
    const source = session?.messages.at(-2)
    if (session && reply?.id === assistantId && source?.role === 'user' && !source.kind) {
      const mask = pendingCredentials?.takeMask(source.content)
      if (mask) {
        flushStreamHold()
        const maskOption = (quote: AgentQuizOptionQuote) => ({
          ...quote, question: mask(quote.question), text: mask(quote.text),
        })
        source.content = mask(source.content)
        if (source.quotes) source.quotes = source.quotes.map(q => typeof q === 'string' ? mask(q) : maskOption(q))
        if (source.quizOptionQuotes) source.quizOptionQuotes = source.quizOptionQuotes.map(maskOption)
        if (source.modelContent) source.modelContent = mask(source.modelContent)
        reply.content = mask(reply.content)
        if (reply.reasoning) reply.reasoning = mask(reply.reasoning)
        if (session.titleSource === 'local') restoreChatTitle(session)
      }
    }
    if (abort.signal.aborted || isModelStopped(error)) {
      return { text: liveContent(), aborted: true }
    }
    run.fail(error)
    await flushChatCheckpoint().catch(() => undefined)
    return {
      text: liveContent(),
      aborted: false,
      failed: error instanceof Error ? error.message : String(error),
      taskOutcome: completion.active ? 'incomplete' : undefined,
    }
  } finally {
    pendingCredentials?.clear()
    activeModelRequests.delete(assistantId)
    stopApprovalWatch()
    run.dispose()
    flushStreamHold()
    void liveSession(sessionId)
  }
}
