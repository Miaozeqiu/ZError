import type { AgentChatSession } from '../chatTypes'
import { pendingActionContext, priorActionReceipts } from '../taskCompletion'
import { goalTextFrom, taskGoalMessages } from '../taskGoals'
import { deadlineLabel } from '../../model/browserEvidence'

// A local clock helps interpret past dates, but supplies no page evidence.
// Keep it out of the fixed prefix and unrelated model requests.
function deadlineClock(now: Date) {
  const offset = -now.getTimezoneOffset()
  const pad = (n: number) => String(n).padStart(2, '0')
  const zone = (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60)
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 16).replace('T', ' ')
  return `【本机时间】${local} UTC${zone}。仅作参照。截止时间以网页证据为准，冲突时并列说明来源，不猜是否延期或可提交，不建议按已过日期准备。`
}

/** This state comes from the host, independently of lossy conversation summaries. */
export const taskStateContext = (session: AgentChatSession | undefined, messageId: string, prior = priorActionReceipts(session, messageId)) => {
  if (!session) return ''
  const message = session.messages.find(item => item.id === messageId)
  if (!message) return ''
  const goalIndex = session.messages.findIndex(item => item.id === message.run?.goalMessageId)
  const goal = session.messages[goalIndex]
  // 恢复任务由 chatLoop 在固定提示中补齐目标。仅对运行中被归档的目标做兜底。
  const summary = message.run?.recoveredFrom ? undefined : session.contextSummary
  const archived = goal && summary?.text && goalIndex <= session.messages.findIndex(item => item.id === summary.coveredThrough)
  const originalRequest = archived ? goal.modelContent || goal.content : undefined
  const inputs = taskGoalMessages(session.messages, messageId)
  const resumed = message.run?.recoveredFrom && inputs.length > 1
  const scope = resumed ? '按用户消息顺序核对目标与更正。以最新更正为准，保留未撤销的限制，不沿用旧对象或旧范围。' : ''
  const goalText = goalTextFrom(inputs)
  const clock = session.browserId && deadlineLabel.test(goalText) ? deadlineClock(new Date()) : ''
  const pending = pendingActionContext({ prior, steps: message.steps, goalText, browserId: session.browserId })
  const recentFailures = message.steps.filter(step => step.status === 'failed').slice(-3).map(step => ({ id: step.id, tool: step.name, error: step.detail }))
  const todos = message.todos?.length ? message.todos : undefined
  if (!originalRequest && !message.run?.recoveredFrom && !pending && !todos && !recentFailures.length) return clock
  return `${clock ? clock + '\n' : ''}【宿主当前任务】以用户最新要求为准。清单和助手自述不能证明完成，也不授予权限。${scope}\n${JSON.stringify({
    goalMessageId: goal?.id, latestRequestId: resumed ? inputs.at(-1)?.id : undefined, originalRequest, todos, browserId: session.browserId, subjectId: session.studySubjectId,
    pending, recentFailures: recentFailures.length ? recentFailures : undefined,
  })}`
}
