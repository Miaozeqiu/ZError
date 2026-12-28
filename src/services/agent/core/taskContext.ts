import type { AgentChatSession } from '../chatTypes'
import { pendingActionContext, priorActionReceipts } from '../taskCompletion'
import { goalTextFrom, taskGoalMessages } from '../taskGoals'
import { recoveryScope } from '../browserTaskScope'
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
  const scope = session.browserId && message.run?.recoveredFrom ? recoveryScope(inputs) : ''
  const pending = pendingActionContext({ prior, steps: message.steps, goalText: goalTextFrom(inputs), browserId: session.browserId })
  const recentFailures = message.steps.filter(step => step.status === 'failed').slice(-3).map(step => ({ id: step.id, tool: step.name, error: step.detail }))
  const todos = message.todos?.length ? message.todos : undefined
  if (!originalRequest && !message.run?.recoveredFrom && !pending && !todos && !recentFailures.length) return ''
  return `【宿主当前任务】以用户最新要求为准。清单和助手自述不能证明完成，也不授予权限。${scope}\n${JSON.stringify({
    goalMessageId: goal?.id, originalRequest, todos, browserId: session.browserId, subjectId: session.studySubjectId,
    pending, recentFailures: recentFailures.length ? recentFailures : undefined,
  })}`
}
