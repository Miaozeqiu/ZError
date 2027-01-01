import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import { isFileAttachment, isFolderAttachment } from './folderTokens'
import { parseToolArgs } from './toolArgs'
import { agentToolGroup, LOAD_AGENT_TOOLS } from './toolDiscovery'

export type PromptTopic = 'file' | 'study' | 'quiz' | 'campus' | 'navigation' | 'history'

const skillTopics = new Map<string, PromptTopic>([
  ['campus-bank', 'campus'], ['question-import', 'file'], ['quiz-practice', 'quiz'],
  ['knowledge-graph', 'study'], ['folder-admin', 'study'],
])
const groupTopics = new Map<string, PromptTopic>([
  ['文件', 'file'], ['导入模板', 'file'], ['练习错题', 'quiz'],
  ['目录', 'study'], ['本地查题', 'study'], ['本地存题', 'study'],
  ['科目', 'study'], ['查看图谱', 'study'], ['编辑图谱', 'study'],
  ['应用内校园题库课程', 'campus'], ['校园试卷', 'campus'], ['校园题目', 'campus'],
])

// Initial guidance follows attached resources, the current session and a
// linked unfinished task. Free text belongs to the model, not this selector.
export function promptTopics(session?: AgentChatSession | null, attachments: AgentChatAttachment[] = [],
  prior?: { goalHistory: AgentChatMessage[]; recoveryMessage?: AgentChatMessage }, message?: AgentChatMessage) {
  const topics = new Set<PromptTopic>()
  if (session?.messages.some(item => item.role === 'assistant' && item.status !== 'streaming'
    && (item.status === 'done' || item.content?.trim() || item.steps?.length || item.transcript?.length))) topics.add('history')
  if (session?.browserId) topics.add('navigation')
  if (session?.studySubjectId) topics.add('study')
  const resources = [...attachments, ...(prior?.goalHistory.flatMap(item => item.attachments || []) || [])]
  if (resources.some(isFileAttachment)) topics.add('file')
  if (resources.some(isFolderAttachment)) topics.add('study')
  if (message?.quizAttemptRef || message?.quizOptionQuotes?.length || message?.quotes?.some(q => typeof q !== 'string')) topics.add('quiz')
  if (prior?.recoveryMessage?.steps) recordTopics(topics, prior.recoveryMessage.steps)
  return topics
}

function recordTopics(topics: Set<PromptTopic>, steps: AgentChatMessage['steps']) {
  const record = (name: string) => {
    const group = agentToolGroup(name)
    const topic = group && groupTopics.get(group)
    if (topic) topics.add(topic)
    if (name === 'save_questions') topics.add('file')
  }
  for (const step of steps) {
    if (step.status !== 'done' || step.kind !== 'tool') continue
    if (step.name === LOAD_AGENT_TOOLS) {
      const loaded = parseToolArgs(step.result || '').loaded
      if (Array.isArray(loaded)) for (const name of loaded) if (typeof name === 'string') record(name)
    } else if (step.name === 'read_agent_skill') {
      const skillId = parseToolArgs(step.arguments || '').skill_id
      const topic = typeof skillId === 'string' && skillTopics.get(skillId)
      if (topic) topics.add(topic)
    } else record(step.name)
  }
}

// Only foreground tools and successfully loaded capabilities can add guidance.
// Third-party tool names, arbitrary arguments and page content are never searched.
export function additionalTopics(initial: ReadonlySet<PromptTopic>, steps: AgentChatMessage['steps'], browser: boolean) {
  const extra = new Set<PromptTopic>()
  if (browser) extra.add('navigation')
  recordTopics(extra, steps)
  for (const topic of initial) extra.delete(topic)
  return extra
}
