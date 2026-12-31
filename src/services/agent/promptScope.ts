import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import { isFileAttachment } from './folderTokens'
import { parseToolArgs } from './toolArgs'
import { LOAD_AGENT_TOOLS } from './toolDiscovery'
import type { SkillCatalogEntry } from './agentSkills'
import { isReadOnlyReviewGoal } from './taskGoals'
import { plainWebPage } from './plainWebPage'
import { productHelp } from './productHelp'

export type PromptTopic = 'file' | 'study' | 'quiz' | 'campus' | 'navigation' | 'provider' | 'history'
  | 'questionService' | 'courseHelp' | 'bankHelp' | 'guideOnly' | 'configOnly'

// Only select predefined guidance here. Text and discovery never grant permission.
export function promptTopics(text: string, session?: AgentChatSession | null,
  attachments: AgentChatAttachment[] = [], goalId?: string) {
  const goal = goalId && session?.messages.find(item => item.role === 'user' && item.id === goalId)
  const task = goal ? [goal.modelContent || goal.content, text].join('\n') : text
  const topics = new Set<PromptTopic>()
  const help = productHelp(task, session?.messages)
  if (help.server) topics.add('questionService')
  if (help.course) topics.add('courseHelp')
  if (help.bank) topics.add('bankHelp')
  if ((help.guideOnly || help.configOnly) && !attachments.length) {
    topics.add(help.guideOnly ? 'guideOnly' : 'configOnly')
    return topics
  }
  // A stop before the first token leaves a marker in the transcript but
  // nothing to retrieve. Do not send the model looking for a missing reply.
  if (session?.messages.some(message => message.role === 'assistant' && message.status !== 'streaming'
    && (message.status === 'done' || message.content?.trim() || message.steps?.length || message.transcript?.length))) topics.add('history')
  if (attachments.some(isFileAttachment) || /导入|入库|附件|文档|文件解析|import\b|\.pdf\b|\.docx?\b/i.test(task)) topics.add('file')
  if (session?.studySubjectId || /知识点|图谱|科目|题库|目录|文件夹|subject_id|folder_id|knowledge[ _-]graph/i.test(task)) topics.add('study')
  if (/出题|出.{0,6}道题|练习|做题|刷题|错题|讲评|下一题|再来一题|订正|测验|选择题|判断题|quiz/i.test(task)) topics.add('quiz')
  if (/校园|校库|作业|批阅|试卷|上传.{0,8}题|campus|homework/i.test(task)) topics.add('campus')
  if (session?.browserId || /网页|网站|浏览器|官网|登录|网址|刷课|https?:|browser_|browse|login/i.test(task)) topics.add('navigation')
  if (/api[ _-]?(?:key|token)|密钥|令牌|provider_id|access[ _-]?token|\bsk-[\w-]+/i.test(task)) topics.add('provider')
  return topics
}

// The word "homework" on a normal page does not establish which service
// owns it. Keep the registry available without advertising unrelated sites.
export function turnPromptScope(text: string, session: AgentChatSession | null | undefined,
  attachments: AgentChatAttachment[] | undefined, catalog: SkillCatalogEntry[], url: string) {
  const topics = promptTopics(text, session, attachments)
  if (topics.has('guideOnly') || topics.has('configOnly')) return { topics, catalog: [] }
  if (session?.browserId && plainWebPage({ url, text, hasAttachments: !!attachments?.length })
    && isReadOnlyReviewGoal(text) && !topics.has('file') && !topics.has('study') && !/校园|campus/i.test(text)
    && !catalog.some(item => (item.name && text.includes(item.name)) || (item.id && text.includes(item.id)))) {
    topics.delete('campus')
    topics.delete('quiz')
    return { topics, catalog: [] }
  }
  return { topics, catalog }
}

// Follow newly discovered capabilities within a turn, including a browser opened
// mid-task. Do not classify arbitrary web content, tool arguments or error text.
export function additionalTopics(initial: ReadonlySet<PromptTopic>, steps: AgentChatMessage['steps'], browser: boolean) {
  const extra = new Set<PromptTopic>()
  if (browser) extra.add('navigation')
  const record = (name: string) => {
    if (name.includes('_campus_') || name === 'campus-bank') extra.add('campus')
    if (/^(?:get_file_info|read_range|run_file_script|save_questions|question-import)$/.test(name)) extra.add('file')
    if (/quiz|practice|recent_wrong_questions/.test(name)) extra.add('quiz')
    if (/knowledge|subject|folder|study_progress/.test(name)) extra.add('study')
  }
  for (const step of steps) {
    if (step.status !== 'done' || step.kind !== 'tool') continue
    if (step.name === LOAD_AGENT_TOOLS) {
      const loaded = parseToolArgs(step.result || '').loaded
      if (Array.isArray(loaded)) for (const name of loaded) if (typeof name === 'string') record(name)
    } else if (step.name === 'read_agent_skill') {
      record(String(parseToolArgs(step.arguments || '').skill_id || ''))
    } else record(step.name)
  }
  for (const topic of initial) extra.delete(topic)
  return extra
}
