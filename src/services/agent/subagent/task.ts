/** browser_task：父派出隔离子 Agent，同步等待结构化回执。 */
import { listAppBrowsers, peekAppBrowserUrl } from '../../browser/appBrowser'
import { getActiveAgentProfile } from '../agentProfiles'
import { getEnabledSkillCatalog } from '../agentSkills'
import { applyBrowserTodo } from '../browserTodo'
import { formatBrowserLiveContext } from '../browserLoop'
import { observedPageRefs } from '../../browser/engine/pageSnap'
import { packAgentPanel } from '../../platform/panelAccess'
import { nativeWatchFor } from '../../browser/videoWatch'
import type { AgentChatMessage, AgentChatSession, AgentSubagentJob, AgentSubagentKind } from '../chatTypes'
import {
  chatAborts,
  liveSession,
  patchMessage,
  patchSession,
  persistSoon,
  sessions,
} from '../chatStore'
import { hostCapabilitiesFor } from '../hostCapabilities'
import {
  BROWSER_EXECUTE_PROMPT,
  BROWSER_EXPLORE_PROMPT,
  buildBrowserSystemPrompt,
} from '../prompts'
import { assembleBrowserTools } from '../tools'
import type { ChatToolContext } from '../toolContext'
import { acquireBrowser, registerChildAbort, releaseBrowser } from './owner'
import { SUBAGENT_DISABLED_HINT, SUBAGENTS_ENABLED } from './enabled'
import { childOutcome, summarizeSubagentReceipt } from './receipt'
import { newRun } from '../core/run'
import { runAgentTurnLoop } from './runtime'

const DEFAULT_ROUNDS: Record<AgentSubagentKind, number> = {
  explore: 24,
  execute: 40,
}

const promptOf = (kind: AgentSubagentKind) => {
  if (kind === 'explore') return BROWSER_EXPLORE_PROMPT
  return BROWSER_EXECUTE_PROMPT
}

const needsBrowser = (kind: AgentSubagentKind) => kind === 'explore' || kind === 'execute'

export const runBrowserTask = async (input: {
  args: Record<string, unknown>
  ctx: ChatToolContext
  parentStepId?: string
}): Promise<string> => {
  const { args, ctx } = input
  if (!SUBAGENTS_ENABLED) {
    return JSON.stringify({ ok: false, error: SUBAGENT_DISABLED_HINT })
  }
  if (ctx.role && ctx.role !== 'parent') {
    return JSON.stringify({ ok: false, error: '子 Agent 不能再派 browser_task' })
  }
  const kind = String(args.kind || '').trim() as AgentSubagentKind
  if (kind !== 'explore' && kind !== 'execute') {
    return JSON.stringify({
      ok: false,
      error: 'browser_task 只能派 explore 或 execute。站点经验写进 SKILL.md。',
    })
  }
  const goal = String(args.goal || '').replace(/\s+/g, ' ').trim()
  if (!goal) return JSON.stringify({ ok: false, error: '缺少 goal' })
  if (ctx.abort.aborted) return JSON.stringify({ ok: false, error: '父任务已中止' })
  const browserId = ctx.browserId()
  if (!browserId) return JSON.stringify({ ok: false, error: '当前没有浏览器窗口' })

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const maxRounds = Math.min(
    DEFAULT_ROUNDS[kind],
    Math.max(1, Number(args.maxRounds) || DEFAULT_ROUNDS[kind]),
  )
  const held = needsBrowser(kind) ? acquireBrowser(browserId, jobId) : { ok: true as const }
  if (!held.ok) return JSON.stringify({ ok: false, error: held.error })

  const parent = liveSession(ctx.sessionId)
  const job: AgentSubagentJob = {
    id: jobId,
    parentSessionId: ctx.sessionId,
    kind,
    goal,
    todoId: String(args.todoId || '').trim() || undefined,
    status: 'running',
    startedAt: Date.now(),
  }
  const parentTodo = parent?.todos?.find(item => item.id === job.todoId && item.status === 'pending')?.text
  if (parent) {
    patchSession(ctx.sessionId, (session) => ({
      ...session,
      jobs: [...(session.jobs || []), job],
      updatedAt: Date.now(),
    }))
  }

  const childId = `sub-${jobId}`
  const assistantId = `assistant-${jobId}`
  const child: AgentChatSession = {
    id: childId,
    title: `${kind} · ${goal.slice(0, 24)}`,
    messages: [],
    browserId,
    parentId: ctx.sessionId,
    role: kind,
    todos: parent?.todos || [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  const userMessage: AgentChatMessage = {
    id: `user-${jobId}`,
    role: 'user',
    content: goal,
    steps: [],
    status: 'done',
  }
  const assistantMessage: AgentChatMessage = {
    id: assistantId,
    run: { ...newRun(assistantId), goalMessageId: userMessage.id, usedBrowser: false },
    role: 'assistant',
    content: '',
    steps: [],
    status: 'streaming',
    waiting: true,
  }
  child.messages.push(userMessage, assistantMessage)
  sessions.value = [child, ...sessions.value]

  const abort = new AbortController()
  chatAborts.set(childId, abort)
  const unregister = registerChildAbort(ctx.sessionId, abort)
  const onParentAbort = () => {
    if (!abort.signal.aborted) abort.abort()
  }
  ctx.abort.addEventListener('abort', onParentAbort, { once: true })

  try {
    const url = peekAppBrowserUrl(browserId) || listAppBrowsers().find((item) => item.id === browserId)?.url || ''
    const profile = getActiveAgentProfile()
    const catalog = getEnabledSkillCatalog('browser')
    const caps = hostCapabilitiesFor(url)
    const tools = assembleBrowserTools({
      url,
      role: kind,
      capabilities: caps,
    })
    const systemPrompt = [
      buildBrowserSystemPrompt({ catalog }),
      profile.systemOverlay.trim() ? `【附加规则】\n${profile.systemOverlay.trim()}` : '',
      promptOf(kind),
    ].filter(Boolean).join('\n\n')
    const result = await runAgentTurnLoop({
      sessionId: childId,
      assistantId,
      abort,
      modelPrompt: goal,
      history: [],
      systemPrompt,
      tools,
      liveTools: () => assembleBrowserTools({
        url: peekAppBrowserUrl(browserId) || url,
        role: kind,
        capabilities: hostCapabilitiesFor(peekAppBrowserUrl(browserId) || url),
      }),
      liveContext: async () => {
        const currentUrl = peekAppBrowserUrl(browserId) || url
        const parentNow = liveSession(ctx.sessionId)
        const turn = liveSession(childId)?.messages.find(item => item.id === assistantId)
        const refs = observedPageRefs(browserId, currentUrl, turn?.run?.observation)
        return formatBrowserLiveContext({
          url: currentUrl,
          sessionId: ctx.sessionId,
          todos: parentNow?.todos || [],
          panel: packAgentPanel(browserId),
          browserId,
          role: kind,
          refs,
        })
      },
      maxRounds,
      timeoutMs: 15 * 60 * 1000,
      isBrowserChat: true,
      role: kind,
      parentSessionId: ctx.sessionId,
      parentAssistantId: ctx.assistantId,
      parentStepId: input.parentStepId,
      jobId,
    })

    const childNow = liveSession(childId)
    const outcome = childOutcome(childNow?.messages.find(item => item.id === assistantId),
      { ...result, aborted: result.aborted || abort.signal.aborted || ctx.abort.aborted })
    const playback = nativeWatchFor(browserId)
    const receipt = summarizeSubagentReceipt({
      ...outcome,
      kind,
      url: peekAppBrowserUrl(browserId) || url,
      playing: playback ? !playback.paused && !playback.ended : undefined,
      jobs: packAgentPanel(browserId)?.jobLine,
      wrote: childNow?.messages.some((message) => (message.steps || []).some((step) => step.name === 'write_agent_skill_file' && step.status === 'done')),
    })

    patchMessage(childId, assistantId, {
      content: result.text,
      status: result.aborted ? 'stopped' : result.failed ? 'failed' : 'done',
      error: result.failed,
    })
    patchSession(ctx.sessionId, (session) => ({
      ...session,
      jobs: (session.jobs || []).map((item) => (
        item.id === jobId
          ? {
            ...item,
            status: result.aborted ? 'stopped' : receipt.ok ? 'done' : 'failed',
            summary: receipt.summary,
            url: receipt.url,
            error: receipt.error,
            endedAt: Date.now(),
          }
          : item
      )),
      updatedAt: Date.now(),
    }))

    const current = liveSession(ctx.sessionId)?.todos || []
    if (receipt.ok && job.todoId && parentTodo && current.some(item =>
      item.id === job.todoId && item.status === 'pending' && item.text === parentTodo)) {
      const next = applyBrowserTodo(current, { action: 'check', id: job.todoId })
      if (next.ok) {
        patchSession(ctx.sessionId, (session) => ({ ...session, todos: next.todos, updatedAt: Date.now() }))
        patchMessage(ctx.sessionId, ctx.assistantId, { todos: next.todos })
      }
    }

    return JSON.stringify(receipt)
  } catch (error) {
    patchSession(ctx.sessionId, session => ({
      ...session, jobs: (session.jobs || []).map(item => item.id === jobId
        ? { ...item, status: abort.signal.aborted ? 'stopped' : 'failed', endedAt: Date.now() } : item),
      updatedAt: Date.now(),
    }))
    throw error
  } finally {
    unregister()
    ctx.abort.removeEventListener('abort', onParentAbort)
    if (chatAborts.get(childId) === abort) chatAborts.delete(childId)
    releaseBrowser(browserId, jobId)
    sessions.value = sessions.value.filter((item) => item.id !== childId)
    persistSoon(true)
  }
}
