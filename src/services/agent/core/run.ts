/** UI-free run state. Only enums, counters and opaque IDs may enter diagnostics. */
export type RunStatus = 'preparing' | 'running' | 'waiting_video' | 'waiting_user' | 'interrupted' | 'completed' | 'blocked' | 'failed'
export type FailureCode = 'cancelled' | 'credentials' | 'credit' | 'rate_limit' | 'network' | 'service_error' | 'stale_target' | 'loading' | 'budget' | 'unknown'
export type Operation = { id: string; tool: string; browserId: string; state: 'pending' | 'dispatched' | 'uncertain' | 'verified' | 'not_completed'; at: number; sequence: number }
export type RunTrace = { sequence: number; at: number; event: 'state' | 'request' | 'usage' | 'tool' | 'failure' | 'observation' | 'compaction'; code?: string; tool?: string }
export type RunCheckpoint = {
  version: 1; id: string; status: RunStatus; startedAt?: number; updatedAt: number; browserId?: string
  usedBrowser?: boolean; goalMessageId?: string; recoveredFrom?: string; needsObservation: boolean; observation?: { id: string; browserId: string; at: number; sequence: number }
  operations: Operation[]; trace: RunTrace[]; sequence: number
  /** Unconfirmed writes from a different task. They become active only
   * when this conversation accesses their original tab again. */
  deferredOperations?: Operation[]
  usage: {
    requests: number; inputTokens: number; outputTokens: number
    reportedRequests?: number; reportedInputTokens?: number
    modelMs?: number; toolMs?: number; userWaitMs?: number; videoWaitMs?: number
    tools: number; hostCommands?: number; rejectedTools?: number; repeatedReads?: number; repeatedObservations?: number
    failures: number; noProgress?: number; compactions?: number; contextBefore?: number; contextAfter?: number
    actionCheckpoints?: number; actionCheckpointMs?: number
  }
  failure?: FailureCode
}
export type RunLimits = { requests: number; inputTokens: number; outputTokens: number; tools: number; consecutiveFailures: number; noProgressActions: number }
export const DEFAULT_RUN_LIMITS: RunLimits = { requests: 120, inputTokens: 2_000_000, outputTokens: 150_000, tools: 400, consecutiveFailures: 8, noProgressActions: 8 }
const terminal = new Set<RunStatus>(['completed', 'blocked', 'failed', 'interrupted'])
const transitions: Record<RunStatus, RunStatus[]> = {
  preparing: ['running', 'interrupted', 'failed'], running: ['waiting_video', 'waiting_user', 'interrupted', 'completed', 'blocked', 'failed'],
  waiting_video: ['running', 'waiting_user', 'interrupted', 'blocked', 'failed'], waiting_user: ['running', 'waiting_video', 'interrupted', 'blocked', 'failed'],
  interrupted: [], completed: [], blocked: [], failed: [],
}
export class RunBudgetError extends Error {
  constructor(message = '本次任务已达到执行预算，已停止新增操作。可发送“继续”在核对当前状态后续跑。') { super(message); this.name = 'RunBudgetError' }
}
export const classifyFailure = (value: unknown): FailureCode => {
  const text = value instanceof Error ? `${value.name} ${value.message}` : String(value || '')
  if (/RunBudgetError|ContextCapacityError|执行预算|超过模型可用上下文|上下文反复压缩/.test(text)) return 'budget'
  if (/AbortError|ModelStoppedError|已终止|已停止/.test(text)) return 'cancelled'
  // A failed provider response may mention another service's status or an
  // opaque request ID. Prefer the actual HTTP status over numbers in its body.
  const status = text.match(/\bHTTP(?:\/\d(?:\.\d)?)?\s+(\d{3})\b/i)?.[1]
  if (status?.startsWith('5')) return 'service_error'
  if (status === '429') return 'rate_limit'
  if (status === '402') return 'credit'
  if (status === '401' || status === '403') return 'credentials'
  if (/\b40[13]\b|invalid.api.key|unauthorized|密钥无效|凭据|安全存储|授权/i.test(text)) return 'credentials'
  if (/\b402\b|insufficient|balance|quota.exceeded|余额|额度不足/i.test(text)) return 'credit'
  if (/\b429\b|rate.limit|限流/i.test(text)) return 'rate_limit'
  if (/stale|requiresRefresh|frame.*不存在|Node with given id|(?:ref|截图).*失效/i.test(text)) return 'stale_target'
  if (/loading|加载中|尚未就绪/i.test(text)) return 'loading'
  if (/timeout|network|fetch|connection|reset|超时|网络/i.test(text)) return 'network'
  return 'unknown'
}
export const recoveryHint = (code: FailureCode) => ({
  service_error: '服务端返回错误。服务恢复后先核对已有回执，避免重复点击或提交。',
  cancelled: '操作已停止；继续前重新核对页面。', credentials: '检查对应服务配置或恢复安全存储后再继续。', credit: '处理服务额度后再继续。',
  rate_limit: '服务限流，稍后重试；不要重复执行已发出的网页操作。', network: '连接中断；先核对已执行操作，再重试未完成部分。',
  stale_target: '重新读取当前页面并使用新 ref。按坐标操作时先重新截图。', loading: '短等页面就绪后重新观察。',
  budget: '保存当前进度；用户继续时重新核对页面再执行。', unknown: '保留实际错误，核对工具回执。不要原样循环重试。',
}[code])
// 会话可以一直开着网页。只对用过网页的任务进行页面核对，未知的旧中断记录保守处理。
const needsBrowserRecovery = (run?: RunCheckpoint) => Boolean(run && (
  run.needsObservation || run.observation || run.operations.length || run.status === 'waiting_video'
  || (run.usedBrowser ?? Boolean(run.browserId || run.trace.some(entry => entry.tool?.startsWith('browser_'))))
))
export const unverifiedOperations = (run?: RunCheckpoint) => run?.operations.filter(op =>
  op.state === 'pending' || op.state === 'uncertain'
  || (op.state === 'dispatched' && (!run.observation || op.browserId !== run.observation.browserId || op.at >= run.observation.at))) || []

export function activateTabChecks(run: RunCheckpoint, browserId: string) {
  const checks = run.deferredOperations
  if (!checks?.length || !browserId) return
  const current = checks.filter(op => op.browserId === browserId)
  if (!current.length) return
  run.deferredOperations = checks.filter(op => op.browserId !== browserId)
  if (!run.deferredOperations.length) delete run.deferredOperations
  run.operations.push(...current.map(op => ({ ...op, state: 'uncertain' as const, sequence: 0 })))
  run.observation = undefined
  run.needsObservation = true
}
export const newRun = (id: string, now = Date.now(), previous?: RunCheckpoint): RunCheckpoint => ({
  version: 1, id, status: 'preparing', startedAt: now, updatedAt: now, needsObservation: needsBrowserRecovery(previous), recoveredFrom: previous?.id,
  operations: unverifiedOperations(previous).map(op => ({ ...op, sequence: 0, state: 'uncertain' })),
  trace: [], sequence: 0, usage: { requests: 0, inputTokens: 0, outputTokens: 0, tools: 0, failures: 0 },
})
export const traceRun = (run: RunCheckpoint, event: RunTrace['event'], fields: Pick<RunTrace, 'code' | 'tool'> = {}, now = Date.now()) => {
  run.trace.push({ sequence: ++run.sequence, at: now, event, ...fields }); run.trace = run.trace.slice(-200); run.updatedAt = now
}
export const transitionRun = (run: RunCheckpoint, status: RunStatus, now = Date.now()) => {
  if (run.status === status || terminal.has(run.status)) return false
  if (!transitions[run.status].includes(status)) throw new Error(`Invalid run transition: ${run.status} -> ${status}`)
  run.status = status; traceRun(run, 'state', { code: status }, now); return true
}
export const interruptRun = (run: RunCheckpoint, now = Date.now()): RunCheckpoint => {
  const next: RunCheckpoint = JSON.parse(JSON.stringify(run))
  if (!terminal.has(next.status)) { next.needsObservation = needsBrowserRecovery(next) || next.usedBrowser == null; next.status = 'interrupted'; traceRun(next, 'state', { code: 'interrupted' }, now) }
  next.operations.forEach(op => { if (op.state === 'pending') op.state = 'uncertain' })
  return next
}
export const atRunLimit = (run: RunCheckpoint, limits: RunLimits = DEFAULT_RUN_LIMITS) => {
  const u = run.usage
  return u.requests >= limits.requests || u.inputTokens >= limits.inputTokens || u.outputTokens >= limits.outputTokens
    || u.tools >= limits.tools || u.failures >= limits.consecutiveFailures || (u.noProgress || 0) >= limits.noProgressActions
}
export const assertBudget = (run: RunCheckpoint, limits: RunLimits = DEFAULT_RUN_LIMITS) => {
  if (atRunLimit(run, limits)) throw new RunBudgetError()
}
export const browserMutation = (name: string) => /^browser_(package_act|click|click_text|hover|set_checked|type|press|navigate|reload|go_back|go_forward|home_shortcuts|open_tab|close_tab|scroll|select_option|drag|upload)$/.test(name)
export const observationTool = (name: string) => /^browser_site_[a-z0-9_]+__[a-z][a-z0-9_]{0,23}$/.test(name) || /^(browser_package_read|browser_get_page|browser_screenshot)$/.test(name)
export const OPERATION_EVIDENCE_TTL_MS = 120_000
export const verifyOperation = (run: RunCheckpoint, id: string, browserId: string, outcome: string, evidenceId: string) => {
  if (run.needsObservation || run.operations.some(item => item.state === 'pending')) return false
  const op = run.operations.find(item => item.id === id && item.state === 'uncertain')
  const seen = run.observation
  if (!op || !seen || !browserId || !op.browserId || seen.id !== evidenceId || seen.browserId !== browserId || op.browserId !== browserId || seen.sequence <= op.sequence) return false
  const age = Date.now() - seen.at
  if (!Number.isFinite(age) || age < 0 || age > OPERATION_EVIDENCE_TTL_MS) return false
  if (outcome !== 'completed' && outcome !== 'not_completed') return false
  op.state = outcome === 'completed' ? 'verified' : 'not_completed'
  return true
}
export const runRecoveryContext = (run?: RunCheckpoint) => !run ? '' : !needsBrowserRecovery(run)
  // Before the first tool call the host cannot infer that the task was local.
  ? '【任务恢复检查点】沿用用户原目标和最新要求，只处理未完成的部分。已有写入先核对保存回执。'
  : [
  '【任务恢复检查点】此前执行已中断。不能复用旧 ref、定时器或监控登记。先 browser_get_page 核对当前页面，再决定下一步；需要等待视频时重新确认在播并 browser_watch。',
  run.operations.some(op => op.state === 'uncertain' || op.state === 'pending')
    ? `以下操作结果不确定，先核对页面回执，不可直接重试；使用 browser_verify_operation 提交新快照证据：${JSON.stringify(run.operations.filter(op => op.state === 'uncertain' || op.state === 'pending').map(({ id, tool, browserId }) => ({ id, tool, browserId })))}` : '',
].filter(Boolean).join('\n')
