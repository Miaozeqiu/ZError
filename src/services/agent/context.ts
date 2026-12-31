import { browserWorkflowForTurn } from './prompts'
import { turnPromptScope } from './promptScope'
import { getEnabledSkillCatalog } from './agentSkills'
import { getActiveAgentProfile } from './agentProfiles'
import { modelAgentTools } from './toolDiscovery'
import { installedWebsiteRuntimeTool } from './websiteRepository'
import { useSettings } from '../app/settings'
import { assembleAgentTools, availableAgentTools } from './tools'
import { peekAppBrowserUrl } from '../browser/appBrowser'
import { recoveryPrompt, turnAttachments, turnRecovery, turnSystemContext } from './turnContext'
import { goalTextFrom, recoveryMode } from './taskGoals'
import { isImageAttachment } from './folderTokens'
import { estimateImageTokens } from '../model/imageBudget'
import { replayAsBackground } from '../model/replayState'
import { buildModelHistory, modelUserContent } from './modelHistory'
import { compactAgentRequestMessages, historyImageBudget, projectHistoryImages } from '../model/agentRequestContext'
import type { AgentChatAttachment, AgentChatSession, AgentContextSummary, AgentContextUsage, AgentTranscriptItem } from './chatTypes'
import { modelConfigManager } from '../model/config'
import { modelHasVision } from '../model/configTypes'
import { agentOutputLimit, calibratedTokens, latestContextSample, resolveContextBudget, estimateContextTokens, estimateTextTokens, IMAGE_CONTEXT_TOKENS, DEFAULT_CONTEXT_WINDOW } from '../model/contextBudget'
export { estimateTextTokens } from '../model/contextBudget'

export const AGENT_CONTEXT_LIMIT = DEFAULT_CONTEXT_WINDOW
// 达到这个用量就在后台把早期对话压成摘要
export const AGENT_CONTEXT_COMPACT_AT = resolveContextBudget(undefined, agentOutputLimit('')).compactAt
// 压缩后保留的近期原文预算，留足空间让摘要 + 近况都能进请求
export const CONTEXT_KEEP_TOKENS = Math.floor(resolveContextBudget(undefined, agentOutputLimit('')).target * 0.5)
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
    ? `\n\n【前文摘要】以用户最新要求和宿主当前状态为准。助手自述不能作为完成证据。缺少细节时先用 search_conversation_history 定位，再用 read_conversation_history 查原文，不猜测或要求用户重复提供能查到的信息。\n${summary.text}`
    : ''
)

const countHistoryImages = (messages: AgentTranscriptItem[]) => messages.reduce((sum, message) =>
  sum + (message.role === 'user' && Array.isArray(message.content)
    ? message.content.filter(part => part?.type === 'image_url').length : 0), 0)

export const estimateAgentContext = (
  session?: AgentChatSession | null,
  draftText = '',
  pending: number | AgentChatAttachment[] = [],
): AgentContextUsage => {
  const model = modelConfigManager.getSelectedAgentModel?.() || modelConfigManager.getSelectedTextModel?.()
  const budget = resolveContextBudget(model, agentOutputLimit(draftText, model?.enableThinking))
  const platforms = modelConfigManager.getSettings?.().platforms || []
  const previous = latestContextSample(session?.messages)
  const sample = model && previous?.modelId === model.id ? previous : undefined
  const sameBrowser = sample && sample.browserId === session?.browserId
  const { summary, kept, compactedCount } = splitCompactedHistory(session)
  const browserUrl = peekAppBrowserUrl(session?.browserId || '')
  const available = availableAgentTools(assembleAgentTools(browserUrl), useSettings().settings.search)
  const attachments = Array.isArray(pending) ? pending : []
  const messages = session?.messages || []
  const recovery = turnRecovery(messages, recoveryMode(draftText))
  const taskText = goalTextFrom([...recovery.goalHistory, { content: draftText }])
  const scope = turnPromptScope(taskText, session, attachments, getEnabledSkillCatalog(), browserUrl)
  const tools = scope.topics.has('guideOnly') ? [] : scope.topics.has('configOnly')
    ? available.filter(t => t.function.name === 'get_question_server_config')
    : modelAgentTools(available, session, { content: taskText, attachments }, installedWebsiteRuntimeTool, browserUrl, modelHasVision(model))
  const latest = session?.messages.at(-1)
  const workflow = session?.browserId && !sameBrowser
    ? browserWorkflowForTurn(available, latest?.role === 'assistant' && latest.status === 'streaming' ? latest.steps : [],
      { url: browserUrl, text: taskText, hasAttachments: Boolean(attachments.length) })
    : ''
  const summaryText = contextSummaryPrompt(summary)
  const summaryTokens = estimateTextTokens(summaryText)
  const system = turnSystemContext({
    ...scope,
    overlay: (getActiveAgentProfile()?.systemOverlay || '').trim(),
    platforms, summary: summaryText, recovery: recoveryPrompt(recovery, kept), environment: '',
  })
  const systemTokens = estimateContextTokens({ role: 'system', content: system }) - summaryTokens
  const live = sameBrowser ? sample.live + (sample.browserPrefix || 0) : estimateTextTokens(workflow + (session?.browserId ? browserUrl : ''))
  const toolSignature = JSON.stringify(tools)
  if (toolSignature !== cachedToolSignature) {
    cachedToolSignature = toolSignature
    cachedToolTokens = estimateTextTokens(toolSignature)
  }
  const toolTokens = cachedToolTokens
  const study = session?.studySubjectId ? estimateTextTokens(STUDY_PREFIX_SAMPLE) : 0
  const body = modelUserContent(draftText, turnAttachments(session, attachments))
  const draft = body || attachments.length ? estimateContextTokens({ role: 'user', content: `【消息ID：user-${'0'.repeat(36)}】\n${body}` }) : 0
  const vision = modelHasVision(model)
  const newImages = !vision ? 0 : typeof pending === 'number' ? Math.max(0, pending) * IMAGE_CONTEXT_TOKENS
    : pending.reduce((sum, item) => sum + (isImageAttachment(item) && item.imageUrl ? estimateImageTokens(item.imageUrl) : 0), 0)
  const fixed = systemTokens + toolTokens + summaryTokens + study + draft + newImages + live
  const replay = buildModelHistory(kept)
  // 实时状态在历史图片投影之后加入，与发送顺序一致。
  const imageBudget = historyImageBudget(budget, vision && !session?.skipHistoryImages, fixed - (sameBrowser ? sample.live : live))
  const historyWithImages = projectHistoryImages(replay, imageBudget)
  const projected = compactAgentRequestMessages(historyWithImages, new Set(), budget.target, true)
  const background = model?.enableThinking || model?.apiProtocol === 'anthropic'
    || platforms.find(item => item.id === model?.platformId)?.apiProtocol === 'anthropic'
  const sent = background ? replayAsBackground(projected) : projected
  // 总量只计一次，按投影后的内容拆分。工具定义、调用参数和工具回执各归其类。
  const historyTotal = sent.length ? estimateContextTokens(sent) : 0
  let historyImages = 0
  for (const message of projected) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue
    for (const part of message.content) if (part.type === 'image_url') historyImages += estimateImageTokens(part.image_url)
  }
  const toolResults = estimateContextTokens(sent.filter((_, i) => projected[i].role === 'tool')) - estimateContextTokens([])
  const history = historyTotal - historyImages - toolResults
  const total = fixed + historyTotal
  const used = model ? calibratedTokens(total, model.id, sample) : total
  return {
    compactAt: budget.compactAt,
    adjustment: used - total,
    lastInput: sample?.actual,
    live,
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
