import { shallowReactive } from 'vue'
import { ApprovalAbortedError } from './core/run'
import { getAgentPolicy, setAgentPolicy } from './agentPolicy'

export type AgentApprovalKind = 'agreement' | 'submit' | 'write_skill' | 'delete_folder' | 'delete_subject' | 'question_server'

export type AgentApprovalRequest = {
  id: string
  sessionId: string
  websiteSubmission?: boolean
  submissionTrigger?: 'declared' | 'target' | 'both'
  kind: AgentApprovalKind
  serverAction?: 'start' | 'stop'
  title: string
  detail: string
}

type PendingApproval = {
  request: AgentApprovalRequest
  finish: (decision: boolean | 'abort') => void
}

// 同一会话按操作顺序确认；切换会话、等待超时都不能代替用户作答。
const queues = shallowReactive(new Map<string, PendingApproval[]>())

// 完全访问仅限本次运行中的指定对话，不从消息、工具参数或历史记录恢复。
const automaticSessions = shallowReactive(new Set<string>())
export const approvesAutomatically = (sessionId?: string | null) => !!sessionId && automaticSessions.has(sessionId)
export function setAutomaticApproval(sessionId: string, enabled: boolean) {
  if (enabled) automaticSessions.add(sessionId)
  else automaticSessions.delete(sessionId)
}

const serverPermission = (action: AgentApprovalRequest['serverAction']) =>
  action === 'start' ? 'alwaysStartQuestionServer' : action === 'stop' ? 'alwaysStopQuestionServer' : undefined

export const pendingAgentApproval = (sessionId?: string) =>
  sessionId ? queues.get(sessionId)?.[0]?.request : undefined

export const requestAgentApproval = (input: {
  sessionId: string
  websiteSubmission?: boolean
  submissionEvidence?: { declared: boolean; target: boolean }
  kind: AgentApprovalKind
  serverAction?: AgentApprovalRequest['serverAction']
  title: string
  detail?: string
  signal?: AbortSignal
}) => new Promise<boolean>((resolve, reject) => {
  const { sessionId, signal } = input
  if (signal?.aborted) {
    reject(new ApprovalAbortedError())
    return
  }
  const serverAction = input.kind === 'question_server' ? input.serverAction : undefined
  const permission = serverPermission(serverAction)
  if (approvesAutomatically(sessionId) || (permission && getAgentPolicy()[permission] === true)) {
    resolve(true)
    return
  }
  // Diagnostics only. This does not grant the CLI a website submission.
  const evidence = input.kind === 'submit' ? input.submissionEvidence : undefined
  let trigger: AgentApprovalRequest['submissionTrigger']
  if (evidence?.declared) trigger = evidence.target ? 'both' : 'declared'
  else if (evidence?.target) trigger = 'target'
  const request: AgentApprovalRequest = {
    id: crypto.randomUUID(),
    sessionId,
    ...(input.websiteSubmission ? { websiteSubmission: true } : {}),
    ...(trigger ? { submissionTrigger: trigger } : {}),
    kind: input.kind,
    ...(serverAction ? { serverAction } : {}),
    title: input.title,
    detail: String(input.detail || '').trim(),
  }
  const onAbort = () => finish('abort')
  const finish: PendingApproval['finish'] = decision => {
    signal?.removeEventListener('abort', onAbort)
    const remaining = queues.get(sessionId)?.filter(item => item.request.id !== request.id)
    if (remaining?.length) queues.set(sessionId, remaining)
    else queues.delete(sessionId)
    if (decision === 'abort') reject(new ApprovalAbortedError())
    else resolve(decision === true)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  queues.set(sessionId, [...(queues.get(sessionId) || []), { request, finish }])
})

export const resolveAgentApproval = (sessionId: string, id: string, decision: boolean | 'always') => {
  const current = queues.get(sessionId)?.[0]
  if (!current || current.request.id !== id) return
  if (decision === 'always') {
    const permission = serverPermission(current.request.serverAction)
    if (!permission) return
    setAgentPolicy({ [permission]: true })
  }
  current.finish(decision === true || decision === 'always')
}

export const cancelApprovalsForSession = (sessionId: string) => {
  for (const item of queues.get(sessionId) || []) item.finish(false)
}
