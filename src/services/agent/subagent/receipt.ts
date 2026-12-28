import type { AgentChatMessage, AgentSubagentKind } from '../chatTypes'
import { unverifiedOperations } from '../core/run'
import { currentTaskFinish, type AgentTaskOutcome } from '../taskCompletion'

/** A successful tool invocation may have reported blocked or watching.
 * Only a committed, current done receipt can advance the parent checklist. */
export function childOutcome(message: AgentChatMessage | undefined,
  turn: { aborted: boolean; failed?: string; taskOutcome?: AgentTaskOutcome }) {
  const fail = (error: string) => ({ ok: false, summary: error, error })
  if (turn.aborted) return fail('子任务已中止')
  if (turn.failed) return fail(turn.failed)
  const run = message?.run
  if (!message || !run) return fail('子任务缺少运行记录')
  const finish = currentTaskFinish({ steps: message.steps, todos: message.todos || [] })
  const step = [...message.steps].reverse().find(step => step.name === 'browser_finish')
  let summary = ''
  if (finish && step?.result) {
    const receipt = JSON.parse(step.result)
    if (typeof receipt?.summary === 'string') summary = receipt.summary.trim()
  }
  if (finish === 'blocked') return fail(summary || '子任务受阻')
  if (run.needsObservation || unverifiedOperations(run).length) return fail('子任务仍有未核实的操作')
  if (run.status !== 'completed' || turn.taskOutcome !== 'completed' || finish !== 'done' || !summary) {
    return fail('未取得子任务的有效完成回执')
  }
  return { ok: true, summary, error: undefined }
}

export const summarizeSubagentReceipt = (input: {
  ok: boolean
  kind: AgentSubagentKind
  summary: string
  url?: string
  error?: string
  playing?: boolean
  jobs?: unknown
  wrote?: boolean
}) => ({
  ok: input.ok,
  kind: input.kind,
  summary: String(input.summary || '').slice(0, 400),
  url: input.url || '',
  playing: input.playing,
  jobs: input.jobs,
  wrote: input.wrote,
  error: input.error,
})
