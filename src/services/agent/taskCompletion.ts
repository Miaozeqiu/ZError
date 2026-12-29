/** 一次模型回复结束前的任务检查；不发模型请求，也不执行网页操作。 */
import type { AgentChatSession, AgentTodoItem } from './chatTypes'
import { failedToolReceipt, receiptToolName, stepReceipt, type ToolReceipt } from './core/receipt'
import { browserMutation, RunBudgetError, unverifiedOperations, type RunCheckpoint } from './core/run'
import { isWebsiteRuntimeToolName, websiteUrlInScope } from './websiteRuntime/protocol'
import { logoutGoal, requestsLocalImport, requestsWorkflowCompletion } from './taskGoals'
import { logoutEvidence, webOrigin } from './logoutObservation'
import { verifiedPopupReturn } from './tabReadback'
import { completionIssue, type CompletionEvidence } from './completionEvidence'

export type AgentTaskOutcome = 'completed' | 'blocked' | 'incomplete'
export type CompletionStep = { id: string; name: string; status: string; result?: string; arguments?: string; receipt?: ToolReceipt }
type TaskSnapshot = CompletionEvidence & {
  prior?: CompletionStep[]; goalText?: string; todos: AgentTodoItem[]; steps: CompletionStep[]
  browserId?: string; url?: string
}

const object = (raw?: string): Record<string, unknown> => {
  try { return JSON.parse(raw || '{}') || {} } catch { return {} }
}
// 只读问答和网站资料维护可以直接答复；实际网页操作需要网页收尾回执。
const observation = /^(browser_select_tab|browser_run_status|browser_verify_operation|browser_get_state|browser_get_page|browser_find|browser_screenshot|browser_eval|browser_wait|browser_site_graph)$/
const needsReceipt = (step: CompletionStep) => step.name.startsWith('browser_') && !observation.test(step.name)

// 明确只问当前登录状态时，观察到“未登录”也可以回答。不能把登录操作失败解释为查询成功。
const loginStatusOnly = (goal = '') => /(?:是否|有没有|是不是)(?:已经|已)?登录|登录(?:了[吗没]|状态)|登上了吗/.test(goal)
  && !/(?:然后|之后|再帮|并且|并帮|如果|就帮|尝试登录|重新登录|帮我登录|自动登录|完成登录)/.test(goal)

const fileTool = (name: string) => name === 'get_file_info' || name === 'read_range' || name === 'run_file_script'
const siteTool = (name: string) => name === 'browser_workflows' || isWebsiteRuntimeToolName(name)

// 继续同一目标时只沿用业务结果，不复用旧标签、页面观察或 browser_finish。
export function priorActionReceipts(session: AgentChatSession | undefined, assistantId: string) {
  const index = session?.messages.findIndex(message => message.id === assistantId) ?? -1
  if (!session || index < 1) return []
  const run = session.messages[index].run
  if (!run?.recoveredFrom || !run.goalMessageId) return []
  return session.messages.slice(0, index).flatMap(row =>
    row.role === 'assistant' && row.run?.goalMessageId === run.goalMessageId
      ? row.steps.filter(step => fileTool(step.name) || step.name === 'save_questions' || siteTool(step.name))
      : [])
}

type GoalSnapshot = Pick<TaskSnapshot, 'steps' | 'prior' | 'goalText' | 'browserId' | 'url'>
type PendingWorkflow = { id?: string; requiresCompletion: boolean }
type PendingImport = Pick<ToolReceipt, 'result_id' | 'folderId' | 'total' | 'total_saved' | 'remaining'>

/** 用同一套回执生成结束判定与恢复提示。旧回执能保留待办，不能替代本轮网页观察。 */
function pendingActions({ steps, goalText, prior = [], browserId, url }: GoalSnapshot) {
  const saves = new Map<string, PendingImport>()
  const logins = new Set<string>()
  const uncertain = new Map<string, { host: string; tool: string; step: CompletionStep }>()
  const workflows = new Map<string, PendingWorkflow>()
  const requiresCompletion = requestsWorkflowCompletion(goalText)
  const requestsSignOut = Boolean(logoutGoal(goalText))
  let rejectedSave = false
  let fileToolUsed = false
  let saved = false
  for (const step of prior.length ? [...prior, ...steps] : steps) {
    if (fileTool(step.name)) {
      fileToolUsed = true
      if (step.name === 'run_file_script' && step.status === 'failed') saved = false
    }
    if (step.name === 'save_questions') {
      const receipt = stepReceipt(step)
      const { result_id, folderId, total, total_saved, remaining } = receipt
      const id = result_id || object(step.arguments).result_id
      // 主动停止可能先把步骤标为失败，后到的宿主写入回执仍能证明整批已落库。
      const committed = receipt.complete === true && result_id && total && total === total_saved && remaining === 0
      const failed = (step.status !== 'done' && !committed) || failedToolReceipt(step.name, receipt) || Boolean(object(step.result).error)
      if (failed) {
        // 参数错误可由修正后的请求消除。真实批次只由同一 ID 的完整回执解除。
        if (typeof id === 'string' && id) {
          if (result_id) saves.set(id, { result_id, folderId, total, total_saved, remaining })
          else if (!saves.has(id)) saves.set(id, {})
        } else if (total_saved || remaining) saves.set(step.id, {})
        else rejectedSave = true
      } else if (receipt.complete === true) {
        saved = true
        rejectedSave = false
        if (typeof id === 'string') saves.delete(id)
      }
      continue
    }
    if (!siteTool(step.name) || step.status === 'running') continue
    const host = stepReceipt(step)
    const name = receiptToolName(step.name, host)
    if (!name) continue
    const result = host.result
    const site = host.repository?.id || name.split('__')[0]
    if (!requestsSignOut && host.ok && (result?.loggedIn === false || result?.loginRequired || result?.challenge)) {
      if (!(loginStatusOnly(goalText) && host.read_only && host.observed && !result.challenge)) {
        logins.add(site)
        uncertain.delete(site)
        if (step.status === 'done' && result.status === 'pending' && result.loggedIn === false
          && !result.challenge && !result.loginRequired && result.ok !== false && host.repository?.host
          && host.observed && host.observation_id === step.id && browserId && host.observed_browser_id === browserId) {
          uncertain.set(site, { host: host.repository.host, tool: name, step })
        }
      }
    } else if (host.ok && result?.loggedIn === true && step.status === 'done' && result.ok !== false) {
      logins.delete(site)
      uncertain.delete(site)
    }

    // 同一仓库工具的待办跨轮保留。其他工具、普通快照和缺字段的空回执均不能消除。
    if (browserId && host.observed_browser_id && host.observed_browser_id !== browserId) continue
    if (host.observation_id && host.observation_id !== step.id) continue
    const previous = workflows.get(name)
    if (previous?.id && previous.id !== host.workflow_id) continue
    const incomplete = requiresCompletion && result?.complete === false
    const open = host.workflowPending || result?.workflowPending
    if (open || incomplete) {
      workflows.set(name, { id: open ? host.workflow_id : undefined, requiresCompletion: incomplete || !!previous?.requiresCompletion })
      continue
    }
    if (!previous || step.status !== 'done' || !host.ok || result?.ok === false
      || host.observation_id !== step.id || !host.observed_browser_id) continue
    const closed = host.workflowPending === false || result?.workflowPending === false
    if (result?.complete === true || (closed && !previous.requiresCompletion)) workflows.delete(name)
  }
  // Only a newer, host-stamped observation on this tab may resolve an ambiguous login.
  // A restored task retains the pending action but never inherits a previous page snapshot.
  for (const [site, pending] of uncertain) {
    const page = latestLoginPage(steps, pending.step, browserId!, pending.host, url)
    if (page === 'signed_in') logins.delete(site)
    if (page === 'signed_out') uncertain.delete(site)
  }
  const missingSave = rejectedSave || (!saved && requestsLocalImport(goalText || '', fileToolUsed))
  return { saves, logins, workflows, missingSave, uncertain }
}

function latestLoginPage(steps: CompletionStep[], pending: CompletionStep, browserId: string, host: string, url?: string) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step === pending) return
    if (step.status === 'running') continue
    if (step.name === 'browser_get_page') {
      const page = stepReceipt(step)
      if (step.status !== 'done' || page.ok === false || page.observation_id !== step.id
        || page.observed_browser_id !== browserId || !page.accountOrigin || !websiteUrlInScope(page.accountOrigin, host)
        || (url !== undefined && webOrigin(url) !== page.accountOrigin)) return
      return page.accountPage
    }
    if (browserMutation(step.name) || ['browser_select_tab', 'browser_dialog', 'browser_eval'].includes(step.name)
      || (siteTool(step.name) && !stepReceipt(step).read_only)) return
  }
}

export function loginRetryHint(state: GoalSnapshot, name: string) {
  const { uncertain, logins } = pendingActions(state)
  for (const [site, pending] of uncertain) {
    if (state.url && !websiteUrlInScope(state.url, pending.host)) continue
    if (siteTool(name) && name !== pending.tool && name !== 'browser_site_' + site + '__login') continue
    return logins.has(site)
      ? '登录待核对。用 browser_get_page 检查当前标签，确认仍在登录表单后才可再次填写。'
      : '当前页面已经确认登录，不要再次填写或提交。请继续用户目标或结束任务。'
  }
}

export function pendingActionContext(state: GoalSnapshot) {
  const { saves, logins, workflows, missingSave, uncertain } = pendingActions(state)
  if (!saves.size && !workflows.size && !logins.size && !missingSave) return
  // 只提供宿主回执中的引用和计数，不把模型参数、题目或网页正文放进系统上下文。
  const imports = [...saves.values()].filter(row => row.result_id).slice(0, 16)
  return {
    imports: imports.length ? imports : undefined,
    importHint: imports.length ? '只用原 result_id 在原目录续传未入库题，不能重发整批。' : missingSave ? '尚未取得完整的题目入库回执。' : undefined,
    loginHint: [...uncertain.keys()].some(site => logins.has(site))
      ? '登录结果待核对。先 browser_get_page 查看原标签，已登录就继续目标，不要重复填密、提交或打开课程试探。' : undefined,
    logins: logins.size ? [...logins].slice(0, 8) : undefined,
    workflows: workflows.size ? [...workflows].slice(0, 16).map(([tool, { id }]) => ({ tool, id })) : undefined,
  }
}

// A limit report is local and non-authoritative. Never echo model guesses, URLs or page text.
export function budgetSummary(state: TaskSnapshot, run?: RunCheckpoint, cause?: 'repeated_observation') {
  const parts = [cause === 'repeated_observation'
    ? '连续多轮读取都没有获得新信息，已停止重复查询。任务尚未完成。'
    : '已达到本轮执行上限，任务尚未完成。']
  const pending = pendingActionContext(state)
  if (unverifiedOperations(run).length) {
    parts.push('有已发出但未确认结果的操作。继续时会先核对原页面，不会自动重发。')
  } else if (pending?.imports?.length) {
    const saved = pending.imports.at(-1)!
    if (typeof saved.remaining === 'number' && Number.isSafeInteger(saved.remaining) && saved.remaining > 0) {
      parts.push(`最近一批还有 ${saved.remaining} 道题待入库。`)
    }
  } else if (pending?.workflows?.length) {
    parts.push('网站流程尚未核对完毕，继续时会先检查原任务的进度。')
  } else if (state.browserId) {
    for (const step of [...state.steps].reverse()) {
      if (browserMutation(step.name) || ['browser_select_tab', 'browser_dialog', 'browser_eval'].includes(step.name)) break
      if (!siteTool(step.name)) continue
      const host = stepReceipt(step)
      if (!host.read_only || host.observed_browser_id !== state.browserId) break
      if (host.result?.loginRequired || host.result?.challenge || host.result?.loggedIn === false) break
      if (step.status !== 'done' || !host.ok || !host.observed || host.observation_id !== step.id
        || host.result?.noProgress || host.result?.ok === false) continue
      const result = object(step.result).result as Record<string, unknown> | undefined
      if (Array.isArray(result?.items)) {
        const page = typeof result.page === 'number' && Number.isSafeInteger(result.page) && result.page > 0
          ? `第 ${result.page} 页` : '最近一次列表'
        parts.push(`${page}读到 ${result.items.length} 项。`)
        if (result.has_next_page === true) parts.push('后续页面尚未核对。')
      }
      break
    }
  }
  const remaining = state.todos.filter(item => item.status === 'pending').length
  if (remaining) parts.push(`清单还有 ${remaining} 项待处理。`)
  // A plain page or a search can loop without producing a package
  // checkpoint or a checklist. Stop that loop too, but do not promise a
  // resumable cursor. For other limits retain the original hard error.
  if (parts.length === 1) return cause === 'repeated_observation' ? parts[0] : undefined
  parts.push('发送“继续”可以从已保留的进度接着处理。')
  return parts.join('')
}

// 无论模型显式收尾、宿主代为收尾，还是直接给出自然语言，都采用同一组证据。
export function completionRequirements(state: GoalSnapshot) {
  const { saves, logins, workflows, missingSave } = pendingActions(state)
  const unresolved: 'incomplete' | 'blocked' | undefined = saves.size || missingSave ? 'incomplete' : logins.size ? 'blocked' : undefined
  return {
    unresolved, packagePending: workflows.size > 0,
    agreementDeclined: state.steps.some(step => object(step.result).reason === 'agreement_declined'),
    logoutError: logoutEvidence(state.goalText, state.steps, state.browserId, state.url),
  }
}

const unmetGoal = (state: TaskSnapshot) => completionIssue({ ...state, ...completionRequirements(state) })?.outcome

// A website read can answer a question just like browser_get_page. The
// observation has already been checked against the tab, time and installation.
// Never extend that shortcut to navigation, authentication or other actions.
function verifiedSiteRead(state: TaskSnapshot) {
  if (!state.reviewRequested || !state.reviewObservationId || !state.browserId || !state.url) return false
  let proven = false
  for (const step of state.steps) {
    if (step.status !== 'done') return false
    if (!needsReceipt(step)) continue
    if (!isWebsiteRuntimeToolName(step.name)) return false
    const host = step.receipt
    if (!host?.ok || !host.observed || !host.read_only || host.navigation_only || host.authentication_only
      || host.observed_browser_id !== state.browserId || host.observation_id !== step.id || !host.repository?.sha256
      || host.workflowPending || host.result?.workflowPending || host.result?.watching || host.result?.challenge
      || host.result?.noProgress || host.result?.status === 'pending' || host.result?.ok === false) return false
    if (step.id === state.reviewObservationId) proven = true
  }
  return proven
}

// A plain final reply proposes completion. Only submit it to the normal finish
// gate after a successful business action; a checklist or a challenge alone is insufficient.
export function canReviewFinalReply(state: TaskSnapshot) {
  const { steps, todos } = state
  if (unmetGoal(state)) return false
  if (todos.some(item => item.status === 'pending') || steps.some(step => step.status === 'running')) return false
  if (logoutGoal(state.goalText)) return true
  if (verifiedSiteRead(state)) return false
  const actions = steps.filter(step => needsReceipt(step) && step.name !== 'browser_todo')
  const action = actions.at(-1)
  if (!action || action.name === 'browser_finish') return false
  // A verified popup round trip has fresh evidence in both tabs. A bare
  // tab switch or a failed follow-up still cannot confirm an older action.
  const subsequent = steps.slice(steps.lastIndexOf(action))
  const popupRead = action.name === 'browser_click' && object(action.result).popupNavigation
    && ((state.reviewRequested && state.reviewObservationId && subsequent.at(-1)?.id === state.reviewObservationId)
      || (!state.reviewRequested && verifiedPopupReturn(subsequent, state.browserId, state.url)))
  if (subsequent.some(step => {
    const result = object(step.result)
    return step.status === 'failed' || result.ok === false || result.error || result.denied || (step.name === 'browser_select_tab' && !popupRead)
  })) return false
  const result = object(action.result)
  const siteResult = stepReceipt(action).result
  return action.status === 'done' && result.ok === true && !result.challenge
    && !siteResult?.watching && !siteResult?.noProgress
    && result.loggedIn !== false && !result.loginRequired && !result.watching
}

export const currentTaskFinish = (state: TaskSnapshot): 'done' | 'blocked' | undefined => {
  const { steps, todos } = state
  const reverseIndex = [...steps].reverse().findIndex(step => step.name === 'browser_finish')
  if (reverseIndex < 0) return
  const index = steps.length - reverseIndex - 1
  const step = steps[index]!
  const result = object(step.result)
  if (step.status !== 'done' || result.ok !== true || result.finished !== true || result.error) return
  // 旧回执不能覆盖之后的新操作、失败、清单修改，或并发执行中的操作。
  if (steps.some((item, at) => item.name.startsWith('browser_') && (at > index || item.status === 'running'))) return
  if (result.status === 'blocked') return 'blocked'
  if (result.status === 'done' && !unmetGoal(state) && !todos.some(item => item.status === 'pending')) return 'done'
}

export const createTaskCompletionCheck = (read: () => TaskSnapshot) => {
  let previous = ''
  let idleStops = 0
  let outcome: AgentTaskOutcome | undefined
  return {
    get outcome() { return outcome },
    get active() { const state = read(); return Boolean(logoutGoal(state.goalText) || state.todos.length || state.steps.some(needsReceipt)) },
    terminal: () => currentTaskFinish(read()),
    beforeComplete: (remainingRounds: number, continuation?: string): string | undefined => {
      const state = read()
      const finish = currentTaskFinish(state)
      if (finish) { outcome = finish === 'done' ? 'completed' : 'blocked'; return }
      const pending = state.todos.filter(item => item.status === 'pending')
      const requirements = completionRequirements(state)
      const unresolved = completionIssue({ ...state, ...requirements })?.outcome
      const { logoutError } = requirements
      if (unresolved && !continuation && (unresolved === 'blocked' || (!logoutError && !pending.length))) { outcome = unresolved; return }
      if (!continuation && !pending.length && !unresolved && verifiedSiteRead(state)) { outcome = 'completed'; return }
      if (!logoutError && !continuation && !pending.length && !state.steps.some(needsReceipt)) {
        const calls = state.steps.filter(step => step.name !== 'load_agent_tools' || step.status === 'failed')
        if (calls.length && calls.every(step => step.status === 'failed')) outcome = 'blocked'
        return
      }

      outcome = 'incomplete'
      const progress = JSON.stringify([state.todos, state.steps.map(step => [step.id, step.status])])
      idleStops = progress === previous ? idleStops + 1 : 1
      previous = progress
      if (remainingRounds <= 0) throw new RunBudgetError('任务尚未完成：已达到本轮执行次数上限，未完成步骤已保留。')
      if (idleStops >= 3) throw new Error('任务尚未完成：模型连续只输出说明，未继续执行或报告有效阻塞，已停止重试。未完成步骤已保留。')
      if (continuation) return continuation
      if (logoutError) return `【退出尚未确认】${logoutError} 不要只在回复中宣称退出成功。`
      return pending.length
        ? `【任务仍在进行】还有未完成步骤：${pending.map(item => item.text).join('；')}。刚才的文字仅是进展说明。根据已有工具结果继续下一步，操作失败先修复；实际完成并核对结果后再 check。确实无法继续时 browser_finish(status=blocked, summary=具体阻塞原因)。不要为了结束而批量勾选、清空或取消清单。`
        : '【尚未确认任务结束】网页操作或收尾尝试尚无有效的最终回执。根据已有结果核对目标，成功后 browser_finish(status=done)，确实受阻则 browser_finish(status=blocked)。若之前收尾被拒绝，处理返回原因；不要重复已成功的操作，也不能改成普通文字绕过检查。'
    },
  }
}
