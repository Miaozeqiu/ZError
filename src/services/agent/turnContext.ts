import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import { composePrompt } from './core/prompt'
import { buildAgentSystemPrompt } from './prompts'
import type { PromptTopic } from './promptScope'
import type { SkillCatalogEntry } from './agentSkills'
import { newRun, runRecoveryContext, unverifiedOperations } from './core/run'
import { taskGoalMessages, type recoveryMode } from './taskGoals'
import { isFileAttachment, isFolderAttachment } from './folderTokens'

export function turnRecovery(messages: AgentChatMessage[], mode: ReturnType<typeof recoveryMode>) {
  const last = [...messages].reverse().find(message => message.role === 'assistant' && message.run)
  const unfinished = last?.run?.status !== 'completed' ? last : undefined
  const recoveryMessage = mode === 'resume' ? unfinished : undefined
  const recovery = recoveryMessage?.run
  // 换目标只解除原任务的业务要求。已经派发且结果未知的网页操作仍必须核对。
  const changedGoal = mode === 'replace' && !!unfinished
  const checkpoint = changedGoal && unverifiedOperations(unfinished.run).length ? unfinished.run : recovery
  const goalHistory = recoveryMessage ? taskGoalMessages(messages, recoveryMessage.id) : []
  // Carry only genuinely uncertain operations across an independent request.
  // An unrelated local question must neither clear them nor trigger a web read.
  const deferredOperations = [...(last?.run?.deferredOperations || [])]
  if (!checkpoint) {
    for (const op of last?.run?.operations || []) {
      if (op.state === 'uncertain' || op.state === 'pending') deferredOperations.push(op)
    }
  }
  return { recoveryMessage, recovery, changedGoal, checkpoint, goalHistory, deferredOperations }
}

export function startTurnRun(id: string, userId: string, prior: ReturnType<typeof turnRecovery>) {
  const run = newRun(id, Date.now(), prior.checkpoint)
  run.usedBrowser = false
  run.goalMessageId = prior.recovery?.goalMessageId || userId
  if (!prior.recovery) delete run.recoveredFrom
  if (prior.deferredOperations.length) run.deferredOperations = prior.deferredOperations.map(op => ({ ...op }))
  return run
}

export function recoveryPrompt({ goalHistory, checkpoint, changedGoal }: ReturnType<typeof turnRecovery>, kept: AgentChatMessage[]) {
  // Preserve amendments that have fallen out of replay along with the original goal.
  const replayed = new Set(kept.map(item => item.id))
  const missingGoal = goalHistory.filter(row => !replayed.has(row.id)).map(row => row.modelContent || row.content).join('\n')
  return [runRecoveryContext(checkpoint),
    missingGoal ? `原任务目标和补充要求（以最新要求为准）：${missingGoal}` : '',
    changedGoal ? '用户已更换目标。旧任务仅供核对，不要继续执行已放弃的操作。' : ''].filter(Boolean).join('\n')
}

export function turnSystemContext(options: {
  topics: ReadonlySet<PromptTopic>; catalog: SkillCatalogEntry[]; overlay: string
  platforms: { id: string; name: string }[]; summary: string; recovery: string; environment: string
}) {
  const { topics, catalog, overlay, summary, recovery, environment } = options
  const index = topics.has('provider') ? options.platforms.map(({ id, name }) => ({ id, name })) : null
  const core = buildAgentSystemPrompt({ topics, catalog, overlay, hasSummary: !!summary })
  return composePrompt([
    { id: 'core', priority: 0, trust: 'system', text: core },
    { id: 'providers', priority: 20, trust: 'context', text: index
      ? `【API Key 服务索引】provider_id 可用 search/exa、search/deepseek、search/tavily、search/brave、search/you 或模型平台 ID ${JSON.stringify(index)}。` : '' },
    { id: 'summary', priority: 30, trust: 'context', text: summary },
    { id: 'recovery', priority: 40, trust: 'context', text: recovery },
    { id: 'environment', priority: 50, trust: 'context', text: environment },
  ])
}

export function turnAttachments(session?: AgentChatSession | null, pending: AgentChatAttachment[] = []) {
  const seen = new Set<number>()
  const folders: AgentChatAttachment[] = []
  const files = (pending.length ? pending : session?.attachments || []).filter(isFileAttachment)
  let remembered: AgentChatAttachment | undefined
  const addFolders = (items?: AgentChatAttachment[]) => {
    for (const item of items || []) {
      if (!isFolderAttachment(item) || item.folderId == null || seen.has(item.folderId)) continue
      seen.add(item.folderId)
      folders.push(item)
    }
  }
  addFolders(pending)
  addFolders(session?.attachments)
  for (const message of session?.messages || []) {
    addFolders(message.attachments)
    if (!pending.length && !files.length) remembered = message.attachments?.find(isFileAttachment) || remembered
  }
  if (remembered) files.push(remembered)
  return [...folders, ...files]
}
