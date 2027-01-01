/** Generic run completion checks. Website semantics are returned by installed packages. */
import { peekAppBrowserUrl } from '../browser/appBrowser'
import { pendingTodos } from './browserTodo'
import { classifyBrowserPage, type BrowserPageKind } from './browserLoop'
import type { AgentSubagentKind, AgentTodoItem } from './chatTypes'
import { videoWatchFor } from '../platform/panelAccess'
import { coursePlanFor, courseProgress } from '../browser/coursePlan'
import type { ImportTaskStep } from '../app/importTasks'
import { currentPageCitation } from './pageCitation'
import { completionRequirements, type CompletionStep } from './taskCompletion'
import { completionIssue, type CompletionEvidence } from './completionEvidence'
import { reviewEvidence } from './observationReview'
export type FinishStatus = 'done' | 'blocked' | 'watching'
export type FinishRole = 'parent' | AgentSubagentKind
export type FinishEvidence = CompletionEvidence & {
  url?: string; kind?: BrowserPageKind; todos?: AgentTodoItem[]; role?: FinishRole
  paused?: boolean; hasVideo?: boolean; watchStatus?: string
  pageSummary?: boolean; planDone?: number
}

export function browserWorkEvidence(browserId: string, sessionId: string) {
  const watch = videoWatchFor(browserId)
  const plan = coursePlanFor(browserId), progress = plan ? courseProgress(plan.items) : null
  const owned = watch?.sessionId === sessionId
  return {
    playing: Boolean(owned && !watch.paused && !watch.ended), paused: watch?.paused,
    hasVideo: Boolean(watch), watching: Boolean(owned && ['watching','paused','stalled'].includes(watch.status)),
    watchStatus: owned ? watch.status : undefined,
    planDone: progress?.done, planTotal: progress?.total, planComplete: progress?.complete,
  }
}
export const collectFinishEvidence = async (browserId: string, sessionId: string,
  extras?: { todos?: AgentTodoItem[]; role?: FinishRole; steps?: ImportTaskStep[]; prior?: CompletionStep[]; observationId?: unknown; goalText?: string; reportOnly?: boolean },
): Promise<FinishEvidence> => {
  const url = browserId ? peekAppBrowserUrl(browserId) : ''
  const steps = extras?.steps || []
  return { url, kind: classifyBrowserPage(url), todos: extras?.todos || [], role: extras?.role || 'parent',
    pageSummary: Boolean(url), ...browserWorkEvidence(browserId, sessionId),
    reportOnly: extras?.reportOnly === true,
    invalidCitation: extras?.observationId !== undefined && !currentPageCitation(steps, browserId, url, extras.observationId),
    ...completionRequirements({ steps, goalText: extras?.goalText, prior: extras?.prior, browserId, url }),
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
  const issue = completionIssue(evidence)
  if (issue) return { ok: false, error: issue.error }
  const pending = pendingTodos(evidence.todos)
  if (evidence.role !== 'explore' && pending.length) return { ok:false,error:`清单还有未完成：${pending.map(row => row.text).join('、')}。请核对任务结果后更新清单，或说明具体阻塞。` }
  if (evidence.role === 'explore' && !evidence.pageSummary) return { ok:false,error:'尚无当前页面摘要，请先读取页面。' }
  // The model judges whether the requested goal is fulfilled from source receipts.
  // This host gate does not interpret platform URLs, job counters or tool names.
  if (evidence.reportOnly && evidence.accessDenied && evidence.accessRead) {
    return { ok: true, status: want, summary: '当前页面返回 HTTP 403，访问被拒绝，未读取到受限内容。' }
  }
  return { ok:true,status:want,summary: evidence.reportOnly && evidence.signedOutRead ? '当前网站未登录。' : text }
}
