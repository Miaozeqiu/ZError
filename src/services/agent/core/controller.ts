import { visibleToolCall } from '../../security/credentialCall'
import { parseToolArgs } from '../toolArgs'
import { activateTabChecks, ApprovalAbortedError, assertBudget, atRunLimit, classifyFailure, DEFAULT_RUN_LIMITS, interruptRun, recoveryHint, traceRun, transitionRun, verifyOperation, type FailureCode, type RunCheckpoint, type RunLimits, type RunStatus } from './run'
import { changesPage, observationTool } from './browserEffects'
import { createActionBatch } from './actionBatch'
import { LiveOperationProof, type OperationDocument } from './operationEvidence'
import { failedToolReceipt, receiptToolName } from './receipt'
import { createReadProgress, createRepeatedRoundLimit, createSnapshotProgress, siteBlockKey, siteStalled } from './readProgress'
import { createRunTiming } from './runTiming'
import { captureReviewClick, newTextHint, singleClickRef, type BrowserReadScope } from './clickReview'
import { captureStationaryScroll } from './scrollReview'
import { isWebsiteHostCommand } from '../websiteRuntime/protocol'
import { savePackageCheckpoint } from '../websiteRuntime/submissionWait'
export type CoreToolCall = { id: string; name: string; arguments: string }
export type ToolMiddleware = { before?: (call: Readonly<CoreToolCall>) => void | Promise<void>; after?: (call: Readonly<CoreToolCall>, result: string) => void | Promise<void> }
const object: (raw: string) => Record<string, any> = parseToolArgs
// A read can explain a block without being proof of an earlier write.
// Apply this stricter gate only while an operation is unconfirmed. Normal
// login, navigation and partial reads still expose their own observations.
function verificationView(row: Record<string, any>) {
  return !row.denied && !row.error && !row.empty && !row.resultUncertain && !row.pendingOperations?.length &&
    !row.tabChanged && !row.requiresRefresh && !row.userTakeover && !row.noProgress && !(row.httpStatus >= 400) &&
    !row.sensitive && !row.captcha && !row.challenge && !row.protectedSnapshot && !row.loginRequired &&
    !row.document_list_only && !row.authentication_only && !row.navigation_only && !row.workflowPending &&
    !row.busy && !row.loading && !row.pageLoadTimedOut && !row.snapshotStale && !row.snapshotError &&
    !['pending', 'loading', 'waiting', 'login_required'].includes(row.status)
}

/** Mandatory lifecycle/receipt gates surround optional middleware; hooks cannot bypass them. */
export const createRunController = (input: {
  run: RunCheckpoint; changed: (run: RunCheckpoint) => void; checkpoint: () => Promise<unknown>
  validateTool?: (call: Readonly<CoreToolCall>) => string | undefined | Promise<string | undefined>
  browserReadScope?: BrowserReadScope
  liveProof?: LiveOperationProof
  readOperationDocument?: (id: string) => Promise<OperationDocument | undefined>
  readOnlyReview?: boolean
  popupNavigation?: (opener: string, ref: string) => ((child: string) => boolean) | undefined
  browserId: () => string; prepareBrowser?: () => Promise<string>; browserTabs?: () => string[]; selectBrowser?: (id: string) => Promise<boolean>; signal: AbortSignal; limits?: RunLimits; middleware?: ToolMiddleware[]
}) => {
  let run: RunCheckpoint = JSON.parse(JSON.stringify(input.run))
  const limits = input.limits || DEFAULT_RUN_LIMITS
  let recentSnapshot = ''
  // The live page/revision stays in memory. Do not persist a URL or a piece
  // of page text in the checkpoint just to validate an observation.
  const scopeKey = (id: string) => JSON.stringify(input.browserReadScope?.(id))
  const evidence = input.liveProof ?? new LiveOperationProof()
  let observationGeneration = 0
  let savingVerification = false
  const unresolved = () => run.operations.some(op => op.state === 'uncertain' || op.state === 'pending')
  const batch = createActionBatch(input.browserId, input.browserReadScope)
  const progress = createReadProgress()
  const readRounds = createRepeatedRoundLimit()
  const compareSnapshot = createSnapshotProgress()
  const repeatedObservation = (tool: string, period: number, hint: string) => {
    run.usage.repeatedObservations = (run.usage.repeatedObservations || 0) + 1
    traceRun(run, 'observation', { tool, code: 'repeated_observation' })
    return { code: 'repeated_observation', period, hint }
  }
  const time = createRunTiming()
  let recoveryReminders = 0
  const publish = () => { run.browserId = input.browserId() || run.browserId; input.changed(JSON.parse(JSON.stringify(run))) }
  // 未通过校验的请求不计作工具执行，也不能绕过连续失败预算。
  const rejected = () => {
    readRounds.record(false)
    run.usage.rejectedTools = (run.usage.rejectedTools || 0) + 1
    run.usage.failures++
    traceRun(run, 'failure', { code: 'invalid_tool_call' })
    publish()
  }
  const state = (status: RunStatus) => { time(run, status === 'failed' ? 'stop' : 'state'); transitionRun(run, status); publish() }
  let finishingFrom: RunStatus | undefined
  const stop = () => {
    time(run, 'stop')
    if (finishingFrom) run.status = finishingFrom
    run = interruptRun(run); publish()
  }
  input.signal.addEventListener('abort', stop, { once: true })
  const blocked = (error: string, reason = 'verification_required') => {
    rejected()
    return JSON.stringify({ ok: false, dispatched: false, reason, error,
      operations: run.operations.filter(op => op.state === 'uncertain' || op.state === 'pending').map(({ id, tool, browserId }) => ({ id, tool, browserId })) })
  }
  const staleBatch = () => {
    run.needsObservation = true
    run.observation = undefined
    return blocked('页面或目标已改变，这一步没有执行。请先读取当前页面，再按最新内容决定下一步，不重放之前成功的操作。', 'stale')
  }
  return {
    state, rejected,
    roundStart() { batch.begin(); readRounds.begin() },
    repeatedReadLimit: () => readRounds.reached() && !run.needsObservation &&
      !run.operations.some(op => op.state === 'pending' || op.state === 'uncertain'),
    atLimit: () => atRunLimit(run, limits),
    repeatedRead: (tool: string) => {
      // 此处只统计被抑制的重复读取，不重复计为实际执行，也不覆盖网页自己的进度统计。
      run.usage.repeatedReads = (run.usage.repeatedReads || 0) + 1
      traceRun(run, 'failure', { code: 'repeated_read', tool })
      publish()
    },
    finish: async (status: 'completed' | 'blocked', failure?: FailureCode) => {
      if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
      time(run, 'stop')
      const previous = JSON.parse(JSON.stringify(run)) as RunCheckpoint
      if (!transitionRun(run, status)) return
      if (status === 'blocked' && failure) {
        run.failure = failure
        traceRun(run, 'failure', { code: failure })
      }
      finishingFrom = previous.status
      publish()
      try {
        await input.checkpoint()
        if (input.signal.aborted) {
          stop(); await input.checkpoint()
          throw new DOMException('已停止', 'AbortError')
        }
      } catch (error) {
        // A rejected completion write must remain recoverable, while takeover
        // wins over a late completion acknowledgement or storage failure.
        if (!input.signal.aborted) { run = previous; publish() }
        throw error
      } finally { finishingFrom = undefined }
    },
    beforeComplete: () => {
      if (!run.needsObservation && !run.operations.some(op => op.state === 'pending' || op.state === 'uncertain')) return
      if (++recoveryReminders > 2) throw new Error('恢复检查尚未完成：仍缺新页面证据或不确定操作核对。已停止空转，不能声明完成。')
      return '【尚未完成恢复核对】先读取当前页面并核对结果不确定的操作，使用新 observation_id 验证；无法核对时明确 browser_finish(blocked)，不可直接口头结束。'
    },
    request: (tokens: number) => {
      assertBudget(run, limits)
      time(run, 'request')
      run.usage.requests++
      run.usage.inputTokens += Math.max(0, tokens)
      traceRun(run, 'request'); publish()
      if (run.usage.inputTokens > limits.inputTokens) assertBudget(run, limits)
    },
    responseEnd: () => time(run, 'response_end'),
    toolStart: () => time(run, 'tool_start'),
    toolEnd: () => time(run, 'tool_end'),
    usage: (tokens: number, reportedInput?: number) => {
      if (reportedInput !== undefined && Number.isSafeInteger(reportedInput) && reportedInput > 0) {
        run.usage.reportedRequests = (run.usage.reportedRequests || 0) + 1
        run.usage.reportedInputTokens = (run.usage.reportedInputTokens || 0) + reportedInput
      }
      run.usage.outputTokens += Math.max(0, tokens)
      traceRun(run, 'usage'); publish()
    },
    compacted: (before: number, after: number) => {
      run.usage.compactions = (run.usage.compactions || 0) + 1
      run.usage.contextBefore = before; run.usage.contextAfter = after
      traceRun(run, 'compaction'); publish()
    },
    fail: (error: unknown) => { run.failure = classifyFailure(error); traceRun(run, 'failure', { code: run.failure }); state('failed') },
    dispose: () => {
      input.signal.removeEventListener('abort', stop)
      if (!input.liveProof || run.status !== 'completed' || !run.observation || !unresolved()) evidence.clear()
    },
    context: () => {
      const unresolved = run.operations.filter(op => op.state === 'uncertain' || op.state === 'pending')
        .map(({ id, tool, browserId }) => ({ id, tool, browserId }))
      const usage = run.usage
      const remaining: Record<string, number> = {}
      // 仅在接近上限时提示剩余额度。硬限制仍由 assertBudget 逐次执行。
      const check = (key: keyof RunLimits, used: number) => {
        if (used >= limits[key] * 0.8) remaining[key] = Math.max(0, limits[key] - used)
      }
      for (const key of ['requests', 'inputTokens', 'outputTokens', 'tools'] as const) check(key, usage[key])
      check('consecutiveFailures', usage.failures)
      check('noProgressActions', usage.noProgress || 0)
      const nearLimit = Object.keys(remaining).length > 0
      const deferred = run.deferredOperations?.some(op => op.browserId === input.browserId())
      if (!run.needsObservation && !unresolved.length && !nearLimit && !deferred) return ''
      return `【宿主运行状态】${JSON.stringify({
        ...(deferred ? { hint: '当前标签有未核实的写入。仅在再次使用该标签时先读取页面并核验，不重复发送。本地任务无需访问网页。' } : {}),
        needsObservation: run.needsObservation || undefined,
        unresolved: unresolved.length ? unresolved : undefined,
        remaining: nearLimit ? remaining : undefined,
      })}`
    },
    execute: async (call: CoreToolCall, execute: (browserId?: string) => Promise<string>): Promise<string> => {
      if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
      // A tool rejected by the live registry never reached the browser. Validate
      // before creating a pending action, including calls from package runners.
      const invalid = input.validateTool ? await input.validateTool(call) : undefined
      if (invalid) {
        rejected()
        return JSON.stringify({ ok: false, reason: 'invalid', dispatched: false, error: invalid })
      }
      if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
      const internal = isWebsiteHostCommand(call.name)
      const compare = compareSnapshot(call.name)
      // Nested package reads and checklist edits don't change the model's observation sequence.
      const candidate = observationTool(call.name) && !internal
      const progressRead = candidate || (!internal && call.name === 'browser_find')
      if (!progressRead && !internal && !['browser_todo', 'browser_run_status', 'load_agent_tools'].includes(call.name)) {
        progress.reset()
        readRounds.record(false)
      }
      if (call.name.startsWith('browser_')) run.usedBrowser = true
      // Deterministic package commands have their own invocation limit; one model tool
      // must not consume hundreds of model-tool slots merely by reading a paper.
      assertBudget(run, internal ? { ...limits, tools: Infinity } : limits)
      let browserId = input.browserId()
      if (call.name.startsWith('browser_') && !['browser_select_tab', 'browser_todo', 'browser_run_status'].includes(call.name)) {
        activateTabChecks(run, browserId)
      }
      // Controller-handled tools also consume model tool slots. Only count
      // accepted calls; blocked calls already have their own failure record.
      const recordTool = () => {
        if (internal) run.usage.hostCommands = (run.usage.hostCommands || 0) + 1
        else run.usage.tools++
        traceRun(run, 'tool', { tool: call.name })
      }
      if (call.name === 'browser_run_status') {
        recordTool()
        publish()
        return JSON.stringify({ ok: true, run, tabs: input.browserTabs?.() || [], tokenAccounting: 'inputTokens 为预算估算。reportedInputTokens 只累计有输入用量回执的 reportedRequests 次请求。输出优先使用服务回执。不包含计费金额。' })
      }
      if (call.name === 'browser_select_tab') {
        const id = String(object(call.arguments).browser_id || '')
        if (!id || !await input.selectBrowser?.(id)) return blocked('此标签页不存在或不属于当前对话。先 browser_run_status 查看标签 ID。', 'invalid')
        activateTabChecks(run, id)
        recordTool()
        observationGeneration++
        run.needsObservation = true; run.observation = undefined; publish()
        return JSON.stringify({ ok: true, browser_id: id, hint: '已切换到本对话的现有标签；先读取新页面。' })
      }
      if (call.name === 'browser_verify_operation') {
        const args = object(call.arguments)
        const id = String(args.operation_id || '')
        const seen = run.observation
        const invalid = () => blocked('先在原标签读取新的页面或截图，再提供 observation_id、operation_id、outcome 和具体页面证据；不能猜测操作结果。')
        if (savingVerification || !seen || seen.id !== args.observation_id || seen.browserId !== browserId ||
          !run.operations.some(op => op.id === id && op.browserId === browserId && op.state === 'uncertain')) return invalid()
        const proof = evidence.get(seen)
        const stale = () => {
          evidence.clear()
          run.observation = undefined
          run.needsObservation = true
          return blocked('读取后页面、会话或控制权发生变化，或证据已过期。请在原标签重新读取结果。')
        }
        if (!proof || proof.scope !== scopeKey(browserId)) return stale()
        if (!proof.matches(args.evidence, args.outcome)) {
          const retry = input.liveProof ? '请重新读页核对。' : '可用同一回执更正。'
          return blocked(`证据不足或与结论不符。请在 evidence 摘录明确的结果原文或回执字段。仅在原文明确说明失败或未完成时使用 not_completed。标题、空列表和网络超时不能证明失败。${retry}结果不明时不要重试写入。`)
        }
        if (input.readOperationDocument) {
          const current = await input.readOperationDocument(browserId)
          if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
          // A newer observation can complete while the live view is being read.
          if (run.observation !== seen || evidence.get(seen) !== proof) return invalid()
          if (!current || !proof.document || current.url !== proof.document.url || current.started !== proof.document.started ||
            browserId !== input.browserId() || proof.scope !== scopeKey(browserId)) return stale()
        }
        if (savingVerification || !verifyOperation(run, id, browserId, args.outcome, args.observation_id)) return invalid()
        savingVerification = true
        try {
          recordTool()
          traceRun(run, 'observation', { code: args.outcome })
          publish()
          await input.checkpoint()
        } catch (error) {
          // A failed acknowledgement must not unlock a retry, even in memory.
          const op = run.operations.find(item => item.id === id)
          if (op) op.state = 'uncertain'
          run.observation = undefined
          run.needsObservation = true
          publish()
          throw error
        } finally { savingVerification = false }
        return JSON.stringify({ ok: true, outcome: args.outcome, hint: args.outcome === 'completed' ? '不要重复已完成的操作。' : '页面证据已核对；仅在用户授权范围内重试。' })
      }
      const mutates = changesPage(call)
      const resolvesDialog = mutates && call.name === 'browser_dialog'
      if (mutates || run.needsObservation) progress.reset()
      if (!resolvesDialog && (mutates || call.name === 'browser_watch' || call.name === 'browser_course_plan' || (call.name === 'browser_finish' && object(call.arguments).status === 'done')) && run.needsObservation) return blocked('任务恢复后先读取当前页面、截图或仓库只读工具。')
      if (!resolvesDialog && (mutates || (call.name === 'browser_finish' && object(call.arguments).status === 'done')) && (savingVerification || unresolved())) return blocked('存在结果不确定的网页操作。先观察原标签中的页面回执，再 browser_verify_operation；不可直接重试或声明完成。')
      if (mutates) {
        browserId = input.prepareBrowser ? await input.prepareBrowser() : browserId
        if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
        if (!browserId || browserId !== input.browserId()) return blocked('网页操作未执行：无法确认当前标签页，请重新读取页面。', 'invalid')
        activateTabChecks(run, browserId)
        // Another tool may have started while the browser was being prepared.
        if (!resolvesDialog && (savingVerification || unresolved() || run.needsObservation)) {
          return blocked('网页状态已改变或上一操作仍待核对，本次未执行。请先检查原操作回执。')
        }
        if (batch.stale(call.name, object(call.arguments))) return staleBatch()
      }
      const observing = candidate || call.name === 'browser_workflows'
      // A late read from before or during a write cannot prove its result.
      // Preserve the outer site's observation across its own nested calls.
      if (mutates && !internal) observationGeneration++
      const generation = observing ? ++observationGeneration : 0
      const duringWrite = observing && run.operations.some(op => op.state === 'pending')
      const startingScope = observing ? scopeKey(browserId) : undefined
      const recovering = observing && run.operations.some(op => op.state === 'uncertain')
      let readDocument: OperationDocument | undefined
      if (recovering) {
        // A failed, cancelled or still-loading refresh cannot leave an older
        // proof available for a write whose outcome is still unknown.
        run.observation = undefined
        run.needsObservation = true
        evidence.clear()
      }
      recordTool()
      const service = call.name === 'browser_package_act' ? object(call.arguments) : undefined
      const generatesText = service?.action === 'service' && service.service_op === 'model.generate'
      // A resumed run may keep its ID while its tool counters restart.
      // Only mutations own an operation, and their IDs must remain unique
      // even for dialog actions allowed during recovery.
      const baseId = `${run.id}/operation/${run.usage.tools}${internal ? '-host-' + run.usage.hostCommands : ''}`
      let operationId = baseId
      if (mutates) {
        for (let n = 1; run.operations.some(item => item.id === operationId); n++) operationId = `${baseId}-${n}`
      }
      // A model request can consume quota, but it cannot leave a form changed.
      const op: RunCheckpoint['operations'][number] | undefined = mutates
        ? { id: operationId, tool: call.name, browserId, at: Date.now(), sequence: run.sequence, state: 'pending' }
        : undefined
      if (op) {
        run.operations = run.operations.filter(item => item.state === 'uncertain' || item.state === 'pending' || item.at >= (run.observation?.at || 0)).slice(-80)
        run.operations.push(op)
      }
      publish()
      // A failed durable write prevents dispatch. No action may precede this await.
      // Account only for durable action receipts, never the command's own
      // execution, network, or user approval time. No command data is logged.
      const saveOperation = async () => {
        const started = performance.now()
        try {
          if (internal) await savePackageCheckpoint(browserId, input.checkpoint)
          else await input.checkpoint()
        } finally {
          run.usage.actionCheckpoints = (run.usage.actionCheckpoints ?? 0) + 1
          run.usage.actionCheckpointMs = (run.usage.actionCheckpointMs ?? 0) + Math.round(performance.now() - started)
        }
      }
      if (op) {
        try { await saveOperation() } catch (error) { run.operations = run.operations.filter(item => item.id !== operationId); publish(); throw error }
      }
      let raw: string
      let dispatched = false
      let popup: ((child: string) => boolean) | undefined
      let reviewClick: ReturnType<typeof captureReviewClick>
      let reviewScroll: ReturnType<typeof captureStationaryScroll>
      const hookCall = Object.freeze({ ...visibleToolCall(call) })
      try {
        for (const hook of input.middleware || []) await hook.before?.(hookCall)
        if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
        if (op && batch.stale(call.name, object(call.arguments))) {
          op.state = 'not_completed'
          const receipt = staleBatch()
          await saveOperation()
          return receipt
        }
        if (op && browserId !== input.browserId()) throw new Error('网页操作未执行：当前标签页已改变，请重新读取页面。')
        if (call.name === 'browser_click') {
          const args = object(call.arguments)
          const ref = singleClickRef(args)
          if (ref) popup = input.popupNavigation?.(browserId, ref)
          reviewClick = captureReviewClick(browserId, args, input.browserReadScope)
        }
        if (call.name === 'browser_scroll' && input.readOnlyReview && run.observation?.browserId === browserId) {
          reviewScroll = captureStationaryScroll(browserId, run.observation.id, input.browserReadScope)
        }
        // Don't probe normal actions, only reads that could prove a lost receipt.
        if (recovering && candidate && input.readOperationDocument) {
          readDocument = await input.readOperationDocument(browserId)
          if (input.signal.aborted) throw new DOMException('已停止', 'AbortError')
          if (browserId !== input.browserId() || startingScope !== scopeKey(browserId)) return staleBatch()
        }
        dispatched = true
        raw = await execute(op ? browserId : undefined)
      } catch (error) {
        const current = op && run.operations.find(item => item.id === operationId)
        if (current && generatesText) run.operations = run.operations.filter(item => item.id !== operationId)
        else if (current) {
          const awaitingConsent = error instanceof ApprovalAbortedError && (call.name === 'browser_click'
            || call.name === 'browser_click_text' || call.name === 'browser_press' || call.name === 'browser_set_checked'
            || service?.action === 'click')
          current.state = dispatched && !awaitingConsent ? 'uncertain' : 'not_completed'
        }
        if (!input.signal.aborted) {
          run.usage.failures++
          traceRun(run, 'failure', { tool: call.name, code: classifyFailure(error) })
        }
        publish(); await input.checkpoint(); throw error
      }
      if (input.signal.aborted) { stop(); await input.checkpoint(); throw new DOMException('已停止', 'AbortError') }
      const result = object(raw)
      if (op && result.resultUncertain) {
        result.ok = false
        if (result.dispatched === false) delete result.dispatched
        raw = JSON.stringify(result)
      }
      const failed = failedToolReceipt(call.name, result)
      const activeTab = input.browserId()
      if (call.name === 'browser_scroll') {
        const proof = !failed && activeTab === browserId && reviewScroll?.(call.id, result)
        if (proof || 'stationaryReview' in result || (input.readOnlyReview && result.ok === true)) {
          delete result.stationaryReview
          if (proof) result.stationaryReview = proof
          else if (input.readOnlyReview && result.ok === true && !failed) {
            result.hint = [result.hint, '原快照不能证明滚动后的内容。到目标位置后用 browser_get_page 核对再回复。'].filter(Boolean).join(' ')
          }
          raw = JSON.stringify(result)
        }
      }
      const click = call.name === 'browser_click' || call.name === 'browser_click_text'
      if (click && ('popupNavigation' in result || 'tabChanged' in result || 'disclosure' in result || 'linkNavigation' in result || 'panelView' in result || 'selectedPage' in result)) {
        // Only the host can attest a navigation, expansion or panel change.
        delete result.popupNavigation
        delete result.tabChanged
        delete result.disclosure
        delete result.linkNavigation
        delete result.panelView
        delete result.selectedPage
        raw = JSON.stringify(result)
      }
      if (reviewClick && !failed && browserId === activeTab) {
        const proof = reviewClick(call.id, result)
        if (proof) {
          const { lines, ...receipt } = proof
          Object.assign(result, receipt)
          if (lines.length && !run.needsObservation && !run.operations.some(item => item.id !== operationId
            && (item.state === 'pending' || item.state === 'uncertain'))) {
            result.hint = newTextHint(lines, result.hint)
          }
          raw = JSON.stringify(result)
        }
      }
      if (click && activeTab && browserId && activeTab !== browserId) {
        if (popup && !failed && result.ok === true && popup(activeTab)) {
          result.popupNavigation = { from: browserId, to: activeTab, call: call.id }
        }
        // The old refs are invalid even if the click timed out after dispatch.
        run.needsObservation = true
        run.observation = undefined
        delete result.snapshot
        delete result.busyCleared
        delete result.refs
        delete result.url
        delete result.title
        result.tabChanged = true
        result.hint = '点击后当前标签已切换，先用 browser_get_page 核对新标签，勿在新页重复点击。'
        if (input.readOnlyReview && !failed && !result.popupNavigation) {
          result.hint += '未取得原链接目标，无法证明上次点击只触发了跳转。核对所需字段后请用 browser_finish(status=blocked) 报告已读内容和这个限制，勿反复重读。'
        }
        raw = JSON.stringify(result)
      }
      const siteTool = receiptToolName(call.name, result)
      const stalled = !failed && !!siteTool && siteStalled(result)
      if (stalled) result.result.noProgress = true
      if (progressRead) {
        if (failed || !browserId || browserId !== input.browserId() || run.needsObservation
          || run.operations.some(op => op.state === 'pending' || op.state === 'uncertain')) {
          progress.reset()
          readRounds.record(false)
        } else {
          const scope = JSON.stringify([browserId, input.browserReadScope?.(browserId)])
          const period = progress.observe(call.name, object(call.arguments), result, scope)
          readRounds.record(Boolean(period && !stalled && !result.recovery),
            stalled && siteTool ? siteBlockKey(siteTool, result, scope) : '')
          if (period && !result.result?.noProgress && !result.recovery) {
            result.recovery = repeatedObservation(call.name, period,
              '连续三次得到相同结果。已有足够信息就直接回答，未读完则检查范围和翻页位置。仍需等待时使用页面事件，不要原样重复查询。')
            raw = JSON.stringify(result)
          }
        }
      }
      // Successful reads do not erase a failing action loop. Only successful work resets it.
      if (failed) run.usage.failures++
      else if (mutates || !call.name.startsWith('browser_') || (siteTool && result.read_only === false)) run.usage.failures = 0
      const current = op && run.operations.find(item => item.id === operationId)
      if (current) {
        // Only explicit non-dispatch receipts are safe; all ambiguous failures must be observed.
        const rejected = !result.resultUncertain && !result.clickDispatched && result.dispatched !== true &&
          (result.dispatched === false || result.denied === true || result.requiresRefresh === true || result.userTakeover === true ||
            /^(not_found|ambiguous|disabled|covered|invalid|stale|verification_required)$/.test(result.reason || ''))
        // 模型请求仍需权限和持久化检查点。收到生成结果后，网页上没有需要另行核对的操作。
        if (generatesText) current.state = failed ? 'not_completed' : 'verified'
        // Opening a local shortcut has a complete receipt once the target
        // is visible. Resuming after credentials still needs a fresh read,
        // but must not require a write receipt from the sign-in page.
        else if (click && !failed && !internal && browserId === activeTab && result.localShortcut === true &&
          result.ok === true && result.navigated === true && !result.busy && !result.snapshotStale && !result.snapshotError &&
          !result.pageLoadTimedOut && typeof result.snapshot === 'string' && result.snapshot.trim() &&
          /^https:\/\//i.test(result.url || '') && input.browserReadScope?.(browserId)?.url === result.url) current.state = 'verified'
        else current.state = failed ? (rejected ? 'not_completed' : 'uncertain') : 'dispatched'
      }
      // Count business-level stalls once per package invocation. Nested DOM
      // reads and checklist updates say nothing about the requested outcome.
      if (stalled) {
        const count = (run.usage.noProgress || 0) + 1
        run.usage.noProgress = count
        result.recovery = {
          code: 'no_progress',
          hint: count > 1
            ? '网站工具仍未推进任务。先处理回执指出的前置条件，不要只换目标反复尝试。没有安全路径时用 browser_finish(status=blocked) 说明具体阻塞。不要重复读取或手动重放工具内部操作。'
            : '网站工具已执行，但目标尚未达成。按返回的候选或阻塞原因处理，不要重复原调用。',
        }
        raw = JSON.stringify(result)
      } else if (!failed && siteTool && result.ok === true && result.observed === true) {
        run.usage.noProgress = 0
      }
      if (compare && !failed && !result.recovery && browserId && browserId === activeTab && !run.needsObservation
        && !run.operations.some(op => op.state === 'pending' || op.state === 'uncertain')) {
        const match = compare(object(call.arguments), result, JSON.stringify([browserId, input.browserReadScope?.(browserId)]))
        if (match?.repeated) result.recovery = repeatedObservation(call.name, 1, match.hint)
        else if (match) result.hint = [result.hint, match.hint].filter(Boolean).join(' ')
        if (match) raw = JSON.stringify(result)
      }
      if (!failed && typeof result.snapshot === 'string' && result.snapshot.trim()) {
        const snap = result.snapshot.replace(/ref=e\d+/g, 'ref=[current]')
        if (snap !== recentSnapshot) run.usage.noProgress = 0
        else if (mutates && call.name !== 'browser_type' && call.name !== 'browser_set_checked') run.usage.noProgress = (run.usage.noProgress || 0) + 1
        recentSnapshot = snap
      }
      const failure = failed ? classifyFailure(result) : undefined
      if (failure) traceRun(run, 'failure', { tool: call.name, code: failure })
      const hasObservation = call.name === 'browser_screenshot'
        ? typeof result.image === 'string' && result.image.startsWith('data:image/')
        : call.name === 'browser_package_read'
          ? result.ok === true && ['query', 'media_read'].includes(String(object(call.arguments).action))
        : siteTool
          ? result.ok === true && result.observed === true
          : typeof result.snapshot === 'string' && Boolean(result.snapshot.trim()) && !result.empty
      const settled = !result.snapshotStale && !result.snapshotError && !result.busy && !result.loading
        && !result.pageLoadTimedOut && !result.result?.pageLoadTimedOut && !result.result?.loading
      const uncertain = run.operations.some(op => op.state === 'uncertain')
      // An observation may be useful for navigation but not for lifting a
      // write barrier. In particular a sign-in page is not a save receipt.
      const currentScope = uncertain && observing ? input.browserReadScope?.(browserId) : undefined
      const proofUrl = readDocument?.url ?? currentScope?.url
      const recoveryProof = !uncertain || (!internal && startingScope === JSON.stringify(currentScope) &&
        (!input.readOperationDocument || !!readDocument) &&
        (!proofUrl || !result.url || proofUrl === result.url) && verificationView(result) &&
        (!siteTool || (result.read_only === true && result.result && verificationView(result.result))))
      if (!failed && observationTool(siteTool || call.name) && hasObservation && settled && browserId === input.browserId()
        && (!observing || (generation === observationGeneration && !duringWrite)) && recoveryProof
        && !run.operations.some(item => item.state === 'pending')) {
        run.needsObservation = false
        run.observation = { id: call.id, browserId: input.browserId(), at: Date.now(), sequence: run.sequence + 1 }
        if (uncertain) evidence.remember(run.observation, scopeKey(browserId), call.name, result, readDocument)
        traceRun(run, 'observation')
        raw = JSON.stringify({ ...result, observation_id: call.id, observed_browser_id: browserId, observed_at: run.observation.at,
          ...(run.operations.some(op => op.state === 'uncertain') ? { pendingOperations: run.operations.filter(op => op.state === 'uncertain').map(({ id, tool, browserId }) => ({ id, tool, browserId })) } : {}) })
      } else if (observing && (uncertain || 'observation_id' in result || 'observed_browser_id' in result || 'observed_at' in result)) {
        if (uncertain && !failed) result.hint = [result.hint,
          '本次读取不能核实上一次操作，勿重试写入。先在原标签取得有效回执，无法核实时报告结果未确认。'].filter(Boolean).join(' ')
        delete result.observation_id
        delete result.observed_browser_id
        delete result.observed_at
        raw = JSON.stringify(result)
      }
      publish(); if (op) await saveOperation()
      for (const hook of input.middleware || []) await hook.after?.(hookCall, raw)
      if (failure) {
        const code = failure
        const hint = call.name === 'save_questions' && result.result_id && result.remaining > 0
          ? '核对保存失败原因，修复后在原目录用原 result_id 续传，不能重发整批。'
          : recoveryHint(code)
        raw = JSON.stringify({ ...object(raw), recovery: { code, hint },
          ...(current?.state === 'uncertain' ? { operation_id: current.id, resultUncertain: true, hint: '操作可能已送达。先读取页面回执，再 browser_verify_operation；不要重复提交。' } : {}) })
      }
      return raw
    },
  }
}
