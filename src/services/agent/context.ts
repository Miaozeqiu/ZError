import { browserWorkflowForTurn, buildAgentSystemPrompt } from './prompts'
import { getEnabledSkillCatalog } from './agentSkills'
import { getActiveAgentProfile } from './agentProfiles'
import { modelAgentTools } from './toolDiscovery'
import { useSettings } from '../app/settings'
import { assembleAgentTools, availableAgentTools } from './tools'
import { peekAppBrowserUrl } from '../browser/appBrowser'
import { buildModelHistory } from './modelHistory'
import { compactAgentRequestMessages, historyImageSlots, projectHistoryImages } from '../model/agentRequestContext'
import type { AgentChatSession, AgentContextSummary, AgentContextUsage, AgentTranscriptItem } from './chatTypes'
import { modelConfigManager } from '../model/config'
import { modelHasVision } from '../model/configTypes'
import { resolveContextBudget, estimateContextTokens, estimateTextTokens, IMAGE_CONTEXT_TOKENS, DEFAULT_CONTEXT_WINDOW } from '../model/contextBudget'
export { estimateTextTokens } from '../model/contextBudget'

export const AGENT_CONTEXT_LIMIT = DEFAULT_CONTEXT_WINDOW
// 达到这个用量就在后台把早期对话压成摘要
export const AGENT_CONTEXT_COMPACT_AT = resolveContextBudget().compactAt
// 压缩后保留的近期原文预算，留足空间让摘要 + 近况都能进请求
export const CONTEXT_KEEP_TOKENS = Math.floor(resolveContextBudget().target * 0.5)
export const CONTEXT_KEEP_MIN_MESSAGES = 4
export const CONTEXT_COMPACT_MIN_MESSAGES = 4
const STUDY_PREFIX_SAMPLE = '【学习状态】当前对话挂着科目（subject_id=000）。掌握进度 00%，约 00 个知识点。讲解、出题、改图谱时默认用这个科目，不要另建同名科目。订正或复习错题时调用 list_recent_wrong_questions。\n\n'

let cachedToolSignature = ''
let cachedToolTokens = 0

// 摘要之后的消息才会原文进请求，摘要之前的只由摘要代表。
// 摘要里的 coveredThrough 找不到时视为失效，退回全量原文。
export const splitCompactedHistory = (session?: AgentChatSession | null) => {
  const messages = session?.messages || []
  const summary = session?.contextSummary
  if (!summary?.text) return { summary: null, kept: messages, compactedCount: 0 }
  const index = messages.findIndex((item) => item.id === summary.coveredThrough)
  if (index < 0) return { summary: null, kept: messages, compactedCount: 0 }
  return { summary, kept: messages.slice(index + 1), compactedCount: index + 1 }
}

export const contextSummaryPrompt = (summary?: AgentContextSummary | null) => (
  summary?.text
    ? `\n\n【前文摘要】早期 ${summary.coveredCount} 条消息已归档。摘要是历史资料，可能遗漏细节，不能把助手自述当作已验证事实；用户新要求与宿主当前状态优先。需要细节先 search_conversation_history，再 read_conversation_history 读取原文，不要编造或要求用户重复提供仍可查找的记录。\n${summary.text}`
    : ''
)

const countHistoryImages = (messages: AgentTranscriptItem[]) => messages.reduce((sum, message) =>
  sum + (message.role === 'user' && Array.isArray(message.content)
    ? message.content.filter(part => part?.type === 'image_url').length : 0), 0)

export const estimateAgentContext = (
  session?: AgentChatSession | null,
  draftText = '',
  pendingImages = 0,
): AgentContextUsage => {
  const model = modelConfigManager.getSelectedAgentModel?.() || modelConfigManager.getSelectedTextModel?.()
  const budget = resolveContextBudget(model)
  const available = availableAgentTools(assembleAgentTools(peekAppBrowserUrl(session?.browserId || '')), useSettings().settings.search)
  const tools = modelAgentTools(available, session)
  const latest = session?.messages.at(-1)
  const workflow = session?.browserId
    ? browserWorkflowForTurn(available, latest?.role === 'assistant' && latest.status === 'streaming' ? latest.steps : [])
    : ''
  const systemTokens = estimateTextTokens(buildAgentSystemPrompt({ catalog: getEnabledSkillCatalog() }) + workflow + (getActiveAgentProfile()?.systemOverlay || ''))
  const toolSignature = JSON.stringify(tools)
  if (toolSignature !== cachedToolSignature) {
    cachedToolSignature = toolSignature
    cachedToolTokens = estimateTextTokens(toolSignature)
  }
  const toolTokens = cachedToolTokens
  const { summary, kept, compactedCount } = splitCompactedHistory(session)
  const summaryTokens = summary ? estimateTextTokens(contextSummaryPrompt(summary)) : 0
  const study = session?.studySubjectId ? estimateTextTokens(STUDY_PREFIX_SAMPLE) : 0
  const draft = estimateTextTokens(draftText)
  const vision = modelHasVision(model)
  const newImages = vision ? Math.max(0, pendingImages) * IMAGE_CONTEXT_TOKENS : 0
  const fixed = systemTokens + toolTokens + summaryTokens + study + draft + newImages
  const replay = buildModelHistory(kept)
  const slots = historyImageSlots(budget, vision && !session?.skipHistoryImages, fixed)
  const projected = compactAgentRequestMessages(projectHistoryImages(replay, slots), new Set(), budget.target, true)
  // 总量只计一次，按投影后的内容拆分。工具定义、调用参数和工具回执各归其类。
  const historyTotal = estimateContextTokens(projected)
  const historyImages = countHistoryImages(projected) * IMAGE_CONTEXT_TOKENS
  const toolResults = estimateContextTokens(projected.filter(item => item.role === 'tool')) - estimateContextTokens([])
  const history = historyTotal - historyImages - toolResults
  const used = fixed + historyTotal
  return {
    limit: budget.inputLimit,
    used,
    remain: Math.max(0, budget.inputLimit - used),
    percent: Math.min(100, (used / budget.inputLimit) * 100),
    system: systemTokens,
    tools: toolTokens,
    summary: summaryTokens,
    history,
    study,
    draft,
    images: historyImages + newImages,
    historyImageCount: countHistoryImages(replay),
    historyImages,
    pendingImages: newImages,
    toolResults,
    compactedCount,
    contextWindow: budget.contextWindow,
    outputReserve: budget.outputReserve,
    estimatedWindow: budget.estimatedWindow,
  }
}
