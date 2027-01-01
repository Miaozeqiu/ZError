import type { ImportTaskStep } from '../app/importTasks'
import type { HomeworkProgress } from './homeworkProgress'

export interface AgentQuizAttempt {
  subject_id?: number
  stepId: string
  uid: string
  question_id?: number
  question: string
  options?: string
  selected: string
  answer: string
  correct?: boolean
  note?: string
  explanation?: string
  index?: number
  total?: number
  kind?: 'submit' | 'note'
}

export interface AgentQuizAttemptRef {
  messageId: string
  stepId: string
  uid: string
}

export interface AgentQuizOptionQuote extends AgentQuizAttemptRef {
  question_id?: number
  question: string
  key: string
  text: string
}

export type AgentChatQuote = string | AgentQuizOptionQuote

export interface AgentStudyEvalNote {
  status: 'running' | 'done' | 'empty' | 'failed'
  text: string
  updated?: number
}

export interface AgentChatAttachment {
  kind?: 'file' | 'folder' | 'image'
  filePath: string
  fileName: string
  fileId?: string
  folderId?: number
  folderName?: string
  folderPath?: string
  imageUrl?: string
  /** 生成结果随助手消息加密保存，模型只接收工具回执。 */
  generatedBy?: { modelId: string; displayName: string; toolCallId: string; questionCalls?: number }
  /** 已加密的图片附件引用，旧记录只包含 imageUrl。 */
  imageRef?: { id: string }
  mimeType?: string
}

export interface AgentTodoItem {
  id: string
  text: string
  status: 'pending' | 'done' | 'cancelled'
  reason?: string
}

export type AgentTranscriptItem = {
  role: string
  content?: unknown
  name?: string
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
}

export interface AgentChatMessage {
  importTemplateOffers?: import('./importTemplateTypes').ImportTemplateOffer[]
  run?: import('./core/run').RunCheckpoint
  contextSample?: import('../model/contextBudget').ContextSample
  skillEvidence?: import('./core/experience').ExperienceEvidence[]

  id: string
  role: 'user' | 'assistant'
  content: string
  /** Redacted reasoning text returned by the model provider, for display. */
  reasoning?: string
  reasoningDurationMs?: number
  kind?: 'watch' | 'tool'
  /** 未完成凭据脱敏的发送占位，不能进入历史、概括或任务恢复。 */
  inputUnavailable?: true
  /** 完整的模型输入，供含引用的消息和监控钩子回放。 */
  modelContent?: string
  attachments?: AgentChatAttachment[]
  steps: ImportTaskStep[]
  /** 本轮按模型回合回放的 assistant / tool 消息 */
  transcript?: AgentTranscriptItem[]
  todos?: AgentTodoItem[]
  quizAttempts?: AgentQuizAttempt[]
  quizAttemptRef?: AgentQuizAttemptRef
  /** 引用按用户添加顺序存放，兼容旧对话的 quizOptionQuotes。 */
  quotes?: AgentChatQuote[]
  quizOptionQuotes?: AgentQuizOptionQuote[]
  quizReported?: boolean
  studyEval?: AgentStudyEvalNote
  status: 'streaming' | 'done' | 'failed' | 'stopped'
  waiting?: boolean
  awaitingVideo?: boolean
  /** 消息生成结束与任务实际完成分别记录；旧消息没有此字段。 */
  taskOutcome?: 'completed' | 'blocked' | 'incomplete'
  stopReason?: 'user' | 'browser-takeover' | 'steer'
  error?: string
}

export interface AgentContextSummary {
  text: string
  // 摘要覆盖到哪条消息（含）。用 id 而不是下标，避免消息增删后错位
  coveredThrough: string
  coveredCount: number
  tokens: number
  updatedAt: number
}

export type AgentSubagentKind = 'explore' | 'execute'

export type AgentSubagentJobStatus = 'running' | 'done' | 'failed' | 'stopped'

export interface AgentSubagentJob {
  id: string
  parentSessionId: string
  kind: AgentSubagentKind
  goal: string
  todoId?: string
  status: AgentSubagentJobStatus
  summary?: string
  url?: string
  card?: unknown
  error?: string
  startedAt: number
  endedAt?: number
}

export interface AgentChatSession {
  id: string
  title: string
  titleSource?: 'local' | 'model' | 'custom'
  messages: AgentChatMessage[]
  attachments?: AgentChatAttachment[]
  studySubjectId?: number
  browserId?: string
  /** 当前对话拥有的标签页；browserId 为当前操作的标签。 */
  browserIds?: string[]
  parentId?: string
  role?: 'parent' | AgentSubagentKind
  todos?: AgentTodoItem[]
  jobs?: AgentSubagentJob[]
  homework?: HomeworkProgress[]
  contextSummary?: AgentContextSummary
  /** 仅本会话回放历史时跳过图片，用户本轮新附的图片仍正常发送。 */
  skipHistoryImages?: boolean
  createdAt: number
  updatedAt: number
}

export type AgentContextUsage = {
  compactAt: number
  adjustment: number
  lastInput?: number
  live: number
  contextWindow?: number
  outputReserve?: number
  estimatedWindow?: boolean
  limit: number
  used: number
  remain: number
  percent: number
  system: number
  tools: number
  summary: number
  history: number
  toolResults: number
  historyImages: number
  historyImageCount: number
  pendingImages: number
  study: number
  draft: number
  images: number
  compactedCount: number
}
