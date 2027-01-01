import type { ModelToolCall } from '../model/runner'
import type { AgentChatAttachment, AgentSubagentKind } from './chatTypes'

export type AgentToolRole = 'parent' | AgentSubagentKind

export type ChatToolContext = {
  sessionId: string
  assistantId: string
  abort: AbortSignal
  browserId: () => string
  ensureBrowser?: () => Promise<string>
  onBrowserNavigation?: () => void
  invokeHostTool?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  browserEpoch?: number
  cliDeleteCallId?: string
  cliServerCall?: { id: string; action: 'start' | 'stop' }
  attachment: () => AgentChatAttachment | null
  importGoalId?: string
  setCampusDirectory?: (covers: Record<number, string>, fullResult?: string) => void
  setCourseCovers?: (covers: Record<string, string>) => void
  addGeneratedImage?: (image: AgentChatAttachment) => void
  setImageProgress?: (status: 'queued' | 'processing') => void
  checkpointImport?: (progress: {result_id:string;file_id?:string;total:number;total_saved:number;remaining:number;complete:boolean;folderId:number}) => Promise<void>
  attachedFiles?: (includeHistory?: boolean) => AgentChatAttachment[]
  importSources?: () => string[]
  currentFileRanges?: (fileId?: string) => string[]
  folders: () => AgentChatAttachment[]
  studySubjectId: () => number | undefined
  setStudySubject: (subjectId?: number | null) => void
  markDrawingGraph: () => void
  scheduleEval: (input: { subjectId: number; hint?: string; stepId: string }) => void
  getTodos?: () => import('./chatTypes').AgentTodoItem[]
  setTodos?: (todos: import('./chatTypes').AgentTodoItem[]) => void
  role?: AgentToolRole
  parentSessionId?: string
  parentAssistantId?: string
  parentStepId?: string
  jobId?: string
}

export type ChatToolHandler = (input: {
  call: ModelToolCall
  args: any
  ctx: ChatToolContext
}) => Promise<string>
