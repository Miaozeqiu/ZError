/** Generic run completion checks. Website semantics are returned by installed packages. */
import { peekAppBrowserUrl } from '../browser/appBrowser'
import { pendingTodos } from './browserTodo'
import { classifyBrowserPage, type BrowserPageKind } from './browserLoop'
import { browserTaskIntent, type BrowserTaskIntent } from './browserTask'
import type { AgentSubagentKind, AgentTodoItem } from './chatTypes'
import { videoWatchFor } from '../platform/panelAccess'
import { coursePlanFor, courseProgress } from '../browser/coursePlan'
import type { ImportTaskStep } from '../app/importTasks'
import type { ScopedCompletionProof } from './scopedCompletionEvidence'
import { completionRequirements, type CompletionStep } from './taskCompletion'
import { logoutEvidence } from './logoutObservation'
import { reviewEvidence } from './observationReview'
export type FinishStatus = 'done' | 'blocked' | 'watching'
export type FinishRole = 'parent' | AgentSubagentKind
export type FinishEvidence = {
  url?: string; intent?: BrowserTaskIntent; kind?: BrowserPageKind; todos?: AgentTodoItem[]; role?: FinishRole
  playing?: boolean; paused?: boolean; hasVideo?: boolean; watching?: boolean; watchStatus?: string
  pageSummary?: boolean; planDone?: number; planTotal?: number; planComplete?: boolean
  unresolved?: 'incomplete' | 'blocked'; packagePending?: boolean; reviewObservationId?: string; reviewRequested?: boolean
  logoutError?: string
  accessDenied?: boolean
  unattestedPopupRead?: boolean
}
export const collectFinishEvidence = async (browserId: string, sessionId: string,
  extras?: { todos?: AgentTodoItem[]; role?: FinishRole; steps?: ImportTaskStep[]; prior?: CompletionStep[]; completion?: ScopedCompletionProof; goalText?: string },
): Promise<FinishEvidence> => {
  const url = browserId ? peekAppBrowserUrl(browserId) : '', watch = videoWatchFor(browserId)
  const plan = coursePlanFor(browserId), progress = plan ? courseProgress(plan.items) : null
  const steps = extras?.steps || []
  return { url, kind: classifyBrowserPage(url), intent: browserTaskIntent(sessionId), todos: extras?.todos || [], role: extras?.role || 'parent',
    playing: Boolean(watch?.sessionId === sessionId && !watch.paused && !watch.ended), paused: watch?.paused,
    hasVideo: Boolean(watch), watching: Boolean(watch?.sessionId === sessionId && ['watching','paused','stalled'].includes(watch.status)), watchStatus: watch?.status,
    pageSummary: Boolean(url), planDone: progress?.done, planTotal: progress?.total, planComplete: progress?.complete,
    ...completionRequirements({ steps, goalText: extras?.goalText, prior: extras?.prior, browserId, url }),
    logoutError: logoutEvidence(extras?.goalText, steps, browserId, url),
    ...reviewEvidence(extras?.goalText, steps, browserId, url),
  }
}
export const judgeFinish = (status: string, summary: string, evidence: FinishEvidence = {}):
  { ok: true; status: FinishStatus; summary: string } | { ok: false; error: string } => {
  const want = status.trim() as FinishStatus, text = summary.trim()
  if (!['done','blocked','watching'].includes(want)) return { ok:false,error:'status 必须是 done / blocked / watching' }
  if (!text) return { ok:false,error:'缺少 summary' }
  if (want === 'blocked') return text.length < 4 ? { ok:false,error:'blocked 要写清用户需要做什么' } : { ok:true,status:want,summary:text }
  if (want === 'watching') return evidence.watching || evidence.watchStatus === 'watching'
    ? { ok:true,status:want,summary:text } : { ok:false,error:'当前没有活动的视频监控，请先核对网页状态，再用 browser_watch 绑定目标媒体。' }
  if (evidence.logoutError) return { ok: false, error: evidence.logoutError }
  if (evidence.accessDenied) return { ok: false, error: '目标页返回 HTTP 403，未取得受限内容。请说明需要的权限，用 browser_finish(status=blocked) 报告阻塞。' }
  if (evidence.unresolved) return { ok: false, error: evidence.unresolved === 'incomplete'
    ? '题目尚未全部保存。先核对解析和保存回执，只处理未入库的题目。'
    : '登录尚未确认。pending 时用 browser_get_page 核对当前标签，不重复提交。明确拒绝或验证要求按网站提示处理。' }
  const pending = pendingTodos(evidence.todos)
  if (evidence.role !== 'explore' && pending.length) return { ok:false,error:`清单还有未完成：${pending.map(row => row.text).join('、')}。请核对任务结果后更新清单，或说明具体阻塞。` }
  if (evidence.playing || evidence.watching) return { ok:false,error:'视频监控仍在运行，请继续核对任务或使用 watching。' }
  if ((evidence.planTotal || 0) > 0 && !evidence.planComplete) return { ok:false,error:'当前课程计划仍有未完成条目，请核对计划范围。' }
  if (evidence.packagePending && !evidence.reviewObservationId) return { ok:false,error:'网站工作流仍有待处理步骤，请使用当前仓库工具继续核对，或说明具体阻塞。' }
  if (evidence.reviewRequested && !evidence.reviewObservationId) return { ok:false,error: evidence.unattestedPopupRead
    ? '已读取新标签，但无法确认之前的点击仅触发了页面跳转。不要重复点击或反复读取。请报告已核实的内容和限制，用 browser_finish(status=blocked) 收尾。'
    : '只读复核还缺少当前标签的新页面证据，请读取页面或仓库只读工具后反馈。' }
  if (evidence.role === 'explore' && !evidence.pageSummary) return { ok:false,error:'尚无当前页面摘要，请先读取页面。' }
  // The model judges whether the requested goal is fulfilled from source receipts.
  // This host gate does not interpret platform URLs, job counters or tool names.
  return { ok:true,status:want,summary:text }
}
