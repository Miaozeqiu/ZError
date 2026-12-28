import { toolRegistry, validateToolCall, type ToolDefinition } from '../agent/core/tools'
import { DEFAULT_RUN_LIMITS, RunBudgetError } from '../agent/core/run'
import { isZEPlatform } from './builtinPlatforms'
import { createBuiltinProvider } from './providers'
import { secureFetch } from '../security/secureFetch'
import { redactNative } from '../security/secureStore'
import { redactObject, redactText } from '../security/secretRedaction'
import { resolveExecutableModelJsCode, resolveRuntimeModelId } from './protocol'
import { modelConfigManager, modelHasVision, type AIModel } from './config'
import { settingsManager } from '../app/settings'
import { logAgentDebug } from '../agent/debugLog'
import { takeToolImages, visionAttachParts } from './toolImages'
import { createDeadlineReview } from './pageDeadlines'
import { mergeToolCalls } from './toolCallMerge'
import { changesQuestionBank, createToolStepIds, toolBatchLocks } from './toolScheduling'
import { estimateRequestTextTokens, compactAgentRequestMessages, historyImageBudget, projectHistoryImages } from './agentRequestContext'
import { resolveContextBudget, agentOutputLimit, calibratedTokens, reportedInputTokens, type ContextSample, estimateContextTokens, ContextCapacityError } from './contextBudget'
import { compactExecutionContext, isContextOverflow, isPinnedContextMessage } from './contextCompaction'
import { SUMMARY_SYSTEM, summarizeRecord, summaryChunkTokens } from './contextSummary'
import { redactReplayMessages, replayAsBackground, thinkingBlocksOf, type ThinkingBlock } from './replayState'

export interface ModelToolCall {
  id: string
  name: string
  arguments: string
  /** Host-only constraint on an inline tab read, never taken from model arguments. */
  hostReadTab?: string
}

export type ModelRunEvent =
  | { type: 'round_start' }
  | { type: 'request'; inputTokens: number; modelName: string }
  | { type: 'response_end' }
  | { type: 'usage'; outputTokens: number; reportedInputTokens?: number }
  | { type: 'context_compacted'; beforeTokens: number; afterTokens: number }
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; durationMs: number }
  | { type: 'tool_pending'; name?: string }
  | { type: 'tool_rejected'; name: string }
  | { type: 'tool_stalled'; name: string; consecutive: number }
  | { type: 'tool_start'; id: string; name: string; arguments: string }
  | { type: 'tool_end'; id: string; name: string; result: string; error?: string }

export const MODEL_STOPPED_MESSAGE = '已终止对话'

export class ModelStoppedError extends Error {
  constructor() {
    super(MODEL_STOPPED_MESSAGE)
    this.name = 'ModelStoppedError'
  }
}

export const isModelStopped = (error: unknown) => {
  if (error instanceof ModelStoppedError) return true
  if (error instanceof Error && error.name === 'ModelStoppedError') return true
  const message = error instanceof Error ? error.message : String(error)
  return message === MODEL_STOPPED_MESSAGE
}

export interface RunTextModelOptions {
  /** Internal archive requests never recursively compact themselves. */
  contextSummaryOnly?: boolean
  disableThinking?: boolean
  outputTokenLimit?: number
  agentTask?: string
  previousContext?: ContextSample
  onContextSample?: (sample: ContextSample) => void
  /** A summary belongs to the same model as the ongoing run. */
  contextModel?: AIModel
  validateTools?: boolean
  /** Agent 可按宿主当前目录校验未随本次请求发送的长工具定义。 */
  resolveAvailableTool?: (name: string) => ToolDefinition | undefined | Promise<ToolDefinition | undefined>
  /** 聊天步骤跨轮、跨会话独立编号，出站副本仍按服务商协议配对。 */
  independentToolStepIds?: boolean
  beforeComplete?: (remainingRounds: number, response: string) => string | undefined | Promise<string | undefined>
  /** Check after acquiring the batch lock. A skipped call still needs a matching provider receipt. */
  skipTool?: (call: ModelToolCall) => string | undefined
  /** A host-enforced reply after all queued tool receipts have been recorded. */
  replyAfterTools?: (allSkipped: boolean) => string | undefined
  compactBrowserContext?: boolean
  /** A real host read from this turn, projected as a tool pair, never as system instructions. */
  openingObservation?: () => Promise<{ id: string; result: string; current: () => boolean } | undefined>
  timeoutMs?: number
  tools?: any[]
  systemPrompt?: string
  history?: Array<{
    role: string
    content?: unknown
    name?: string
    tool_call_id?: string
    tool_calls?: unknown[]
  }>
  userContent?: unknown
  maxRounds?: number
  useAgentModel?: boolean
  useVisionModel?: boolean
  signal?: AbortSignal
  /** 每轮发给模型前刷新（浏览器图谱/解析器等），返回文本会写入独立 system 消息 */
  liveContext?: () => string | Promise<string>
  /** 每轮发给模型前按当前页刷新工具列表（进学习通后再挂上 study_*） */
  liveTools?: (features?: { vision: boolean }) => any[] | Promise<any[]>
  executeTool?: (call: ModelToolCall) => Promise<string>
  /** 宿主等待视频等外部事件时暂停响应超时；用户接管仍直接终止任务。 */
  subscribePause?: (changed: (paused: boolean) => void) => () => void
  onEvent?: (event: ModelRunEvent) => void
  /** 本轮追加的 assistant / tool 消息，供跨轮按回合回放 */
  onTurnTranscript?: (messages: import('../agent/chatTypes').AgentTranscriptItem[]) => void
}

const collectContent = (result: any): string => {
  if (typeof result === 'string') return result
  if (typeof result?.content === 'string') return result.content
  // 不能把空响应、工具参数、统计字段或思考文本显示成最终回答。
  if (result == null || typeof result !== 'object' || !Object.keys(result).length
    || ['content', 'choices', 'usage', 'reasoning_content', 'thinking_blocks', 'tool_calls', 'function_calls', 'status'].some(key => key in result)) return ''
  try {
    return JSON.stringify(result)
  } catch {
    return String(result)
  }
}

const formatRunnerError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  const name = error instanceof Error ? error.name : ''
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /cancelled|canceled|aborted|abort|超时|timeout/i.test(message)
  ) {
    return new Error('模型请求中断或超时，本次响应未完成。请检查连接或模型服务状态后重试。')
  }
  if (/Repetitive tool calls|相同参数|infinite loops/i.test(message)) {
    return new Error('模型重复调用了同一个工具，已中止。请再试一次，或换个说法继续。')
  }
  if (/error sending request for url/i.test(message)) {
    return new Error(
      `模型接口网络请求失败（连接被中断或暂时不可达，已自动重试）。${message}`,
    )
  }
  return error instanceof Error ? error : new Error(message)
}

const REPEAT_READ_TOOLS = new Set(['get_file_info', 'list_folders'])
const REPEAT_NUDGE = '相同的只读查询已经执行过。先使用已有结果，根据用户目标选择下一步；需要更新信息时调整查询范围。只有确实缺少必要信息、权限或遇到阻塞时才向用户说明，不能凭空扩大操作范围。'

const LIVE_CONTEXT_MARK = '\u200B【实时网页状态】'
// 同一轮的连接、HTTP、读响应和流式重连共享预算，避免多层独立重试。
const MAX_NETWORK_RETRIES = 2
const MAX_RETRY_DELAY_MS = 8000
const waitMs = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
  signal.addEventListener('abort', abort, { once: true })
})

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const isRetryableNetworkError = (error: unknown, aborted: boolean) => {
  if (aborted || isModelStopped(error)) return false
  const message = errorText(error)
  const name = error instanceof Error ? error.name : ''
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'ModelRefusalError') return false
  if (/已终止对话|Request canceled|Request cancelled|模型响应超时|模型请求中断/i.test(message)) return false
  return /error sending request|failed to fetch|network|connection|reset|broken pipe|timed out|timeout|dns|tls|ssl|eof|closed before|temporarily|unavailable|hyper_util|reqwest|ConnectError|SendRequest/i.test(message)
}

export const isRetryableHttpStatus = (status: number) => (
  status === 408 || status === 425 || status === 429
  || status === 500 || status === 502 || status === 503 || status === 504 || status === 524
)

const networkBackoffMs = (attempt: number) => {
  const base = Math.min(MAX_RETRY_DELAY_MS, 400 * (2 ** Math.min(attempt, 4)))
  return base + Math.floor(Math.random() * 300)
}

const retryAfterMs = (value?: string | null) => {
  if (!value?.trim()) return 0
  const delay = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(delay) ? 0 : Math.max(0, delay)
}

const applyLiveContext = async (
  messages: any[],
  liveContext?: () => string | Promise<string>,
) => {
  if (!liveContext) return -1
  const text = String(await liveContext() || '').trim()
  const idx = messages.findIndex((item) => (
    item?.role === 'system' && String(item.content || '').startsWith(LIVE_CONTEXT_MARK)
  ))
  if (idx >= 0) {
    messages.splice(idx, 1)
  }
  // 动态网页状态放在尾部，避免每轮改写长历史前面的缓存前缀。
  if (text) messages.push({ role: 'system', content: `${LIVE_CONTEXT_MARK}\n${text}` })
  return idx
}

const sortJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortJson)
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortJson((value as Record<string, unknown>)[key])
        return acc
      }, {})
  }
  return value
}

const toolSignature = (name: string, raw: string) => {
  const args = String(raw || '').trim()
  try {
    return `${name}:${JSON.stringify(sortJson(JSON.parse(args || '{}')))}`
  } catch {
    return `${name}:${args.replace(/\s+/g, '')}`
  }
}

const isRepetitiveToolError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  return /Repetitive tool calls|相同参数|infinite loops/i.test(message)
}

const normalizeToolCalls = (result: any): any[] => {
  if (Array.isArray(result?.tool_calls) && result.tool_calls.length) return result.tool_calls
  if (Array.isArray(result?.function_calls) && result.function_calls.length) return result.function_calls
  return []
}

export async function runTextModel(
  prompt: string,
  onDelta?: (text: string) => void,
  options?: RunTextModelOptions
): Promise<string> {
  const pickVisionModel = () => {
    const vision = modelConfigManager.getSelectedVisionModel()
    if (vision) return vision
    const agent = modelConfigManager.getSelectedAgentModel()
    if (agent && modelHasVision(agent)) return agent
    const text = modelConfigManager.getSelectedTextModel()
    if (text && modelHasVision(text)) return text
    return agent || text || modelConfigManager.getSelectedModel()
  }
  await modelConfigManager.ready
  const selectedModel = options?.contextModel || (options?.useVisionModel
    ? pickVisionModel()
    : options?.useAgentModel
      ? (modelConfigManager.getSelectedAgentModel() || modelConfigManager.getSelectedTextModel())
      : (modelConfigManager.getSelectedTextModel() || modelConfigManager.getSelectedModel()))
  // Short structured responses and summaries can opt out of reasoning for this request only.
  const model = selectedModel && (options?.contextSummaryOnly || options?.disableThinking)
    ? { ...selectedModel, enableThinking: false } : selectedModel
  if (!model) {
    throw new Error(
      options?.useVisionModel
        ? '请先在模型设置里选择一个能看图的模型'
        : options?.useAgentModel
          ? '请先在模型设置的 agent 里选择一个模型'
          : '请先在设置里选择一个答题模型',
    )
  }

  const platform = modelConfigManager.getSettings().platforms.find((item) =>
    item.models.some((itemModel) => itemModel.id === model.id)
  )
  if (!platform) {
    throw new Error('未找到模型所属平台')
  }
  const apiKey = modelConfigManager.getPlatformApiKey(platform)
  if (!apiKey?.trim() && !isZEPlatform(platform)) {
    throw new Error('当前平台还没有填写 API Key')
  }

  const inputHasImage = Array.isArray(options?.userContent) && options.userContent.some((part: any) => part?.type === 'image_url')
  if (inputHasImage && !modelHasVision(model)) throw new Error('当前模型未配置视觉能力，图片未发送。请在模型设置选择支持视觉的模型后重试。')
  if (options?.tools?.length && model.supportsTools === false) throw new Error('当前模型不支持工具调用，请选择支持工具的 Agent 模型。')
  const runtimeModelId = resolveRuntimeModelId(model)
  const executableCode = resolveExecutableModelJsCode(model, platform)
  if (!executableCode) {
    throw new Error('当前模型没有可用的调用配置')
  }

  const messages: any[] = []
  if (options?.systemPrompt) {
    messages.push({ role: 'system', content: options.systemPrompt })
  }
  // Project old tool payloads while they still have tool roles. Background
  // replay must not turn them into unbounded, apparently user-authored text.
  const agentLimit = options?.agentTask == null ? Infinity : agentOutputLimit(options.agentTask, model.enableThinking)
  const contextBudget = resolveContextBudget(model, Math.min(agentLimit, options?.outputTokenLimit ?? Infinity))
  let sample = options?.previousContext
  const fixedTokens = estimateContextTokens({ messages: [...messages, { role: 'user', content: options?.userContent ?? prompt }], tools: options?.tools })
  const imageBudget = historyImageBudget(contextBudget, modelHasVision(model), fixedTokens)
  const history = projectHistoryImages(options?.history || [], imageBudget)
  const projectedHistory = options?.compactBrowserContext
    ? compactAgentRequestMessages(history, new Set(), contextBudget.target, true)
    : history
  const priorHistory = model.enableThinking || model.apiProtocol === 'anthropic' || platform.apiProtocol === 'anthropic'
    ? replayAsBackground(projectedHistory) : projectedHistory
  for (const item of priorHistory) {
    if (item.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: item.tool_call_id,
        name: item.name,
        content: item.content ?? '',
      })
      continue
    }
    if (item.role === 'assistant') {
      const toolCalls = Array.isArray(item.tool_calls) ? item.tool_calls : []
      const content = item.content ?? ''
      if (!toolCalls.length && (content === '' || content == null)) continue
      messages.push({
        role: 'assistant',
        content,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      })
      continue
    }
    if (item.role === 'user' && item.content) {
      messages.push({ role: 'user', content: item.content,
        ...((item as any).__agentHistory ? { __agentHistory: true } : {}),
      })
    }
  }
  messages.push({ role: 'user', content: options?.userContent ?? prompt })
  let transcriptFrom = messages.length
  const toolImageMessages = new Set<any>()

  const emitTurnTranscript = (spoken: string) => {
    const turn: NonNullable<RunTextModelOptions['history']> = input.messages
      .slice(transcriptFrom)
      .filter((item) => item?.role === 'assistant' || item?.role === 'tool')
      .map((item) => ({
        role: String(item.role),
        content: item.content,
        name: item.name,
        tool_call_id: item.tool_call_id,
        tool_calls: item.tool_calls,
      }))
    const text = String(spoken || '').trim()
    if (text && !turn.some((item) => item.role === 'assistant' && !item.tool_calls?.length && item.content === text)) {
      turn.push({ role: 'assistant', content: text })
    }
    if (turn.length) options?.onTurnTranscript?.(redactObject(turn) as import('../agent/chatTypes').AgentTranscriptItem[])
    transcriptFrom = input.messages.length
  }

  const input: any = {
    messages,
    model: runtimeModelId,
    stream: true,
    tools: options?.tools || [],
  }
  const redactMessages = (items: any[]) => redactReplayMessages(items, value => redactNative(redactObject(value)))
  const reportReasoning = async (text: string, durationMs: number) => {
    if (!text.trim() || !options?.onEvent) return
    const visible = await redactNative(redactText(text)).catch(() => '')
    if (visible.trim()) options.onEvent({ type: 'reasoning', text: visible, durationMs })
  }
  const config = {
    ...model,
    apiKey,
    customHeaders: platform.customHeaders,
    baseUrl: platform.baseUrl,
    model: runtimeModelId,
    modelId: runtimeModelId,
    maxTokens: contextBudget.outputReserve,
    includeUsage: !!options?.onContextSample,
  }
  const configuredMs = Number(settingsManager.get('modelResponseTimeout') ?? 40) * 1000
  // 调用方显式给了超时就照用（视觉转写等短任务不能被 180s 下限拖死）
  const timeoutMs = options?.timeoutMs
    ? Math.max(options.timeoutMs, 5000)
    : Math.max(configuredMs > 0 ? configuredMs : 40000, 180000)
  const abortController = new AbortController()
  const throwIfStopped = () => {
    if (options?.signal?.aborted) throw new ModelStoppedError()
  }
  if (options?.signal) {
    if (options.signal.aborted) {
      abortController.abort(options.signal.reason)
    } else {
      options.signal.addEventListener('abort', () => {
        abortController.abort(options.signal?.reason)
      }, { once: true })
    }
  }
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null
  let suspended = false
  const armTimeout = () => {
    if (timeoutHandle) clearTimeout(timeoutHandle)
    if (suspended) { timeoutHandle = null; return }
    timeoutHandle = setTimeout(() => {
      abortController.abort(new DOMException(`模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`, 'TimeoutError'))
    }, timeoutMs)
  }
  armTimeout()
  let stopPause: (() => void) | undefined
  throwIfStopped()


  let retriesUsed = 0
  const waitForRetry = async (delay = 0) => {
    await waitMs(Math.max(delay, networkBackoffMs(retriesUsed++)), abortController.signal)
    throwIfStopped()
    reportRequest()
  }
  let requestReturnedResponse = false
  const reportRequest = () => options?.onEvent?.({
    type: 'request', inputTokens: requestTokens, modelName: model.displayName || runtimeModelId,
  })
  const reportResponseEnd = () => options?.onEvent?.({ type: 'response_end' })
  const tauriFetch = async (request: RequestInfo | URL, init: RequestInit = {}) => {
    for (;;) {
      throwIfStopped()
      try {
        const response = await secureFetch(request as any, {
          ...init,
          // 连接阶段单独加长；默认过短时 CDN 抖一下就会 “error sending request”
          connectTimeout: typeof (init as { connectTimeout?: number }).connectTimeout === 'number'
            ? (init as { connectTimeout?: number }).connectTimeout
            : 30_000,
          credentials: init.credentials ?? 'include',
          signal: init.signal ?? abortController.signal,
        } as any)
        const retryDelay = retryAfterMs(response?.headers?.get?.('Retry-After'))
        if (response && isRetryableHttpStatus(response.status)
          && retriesUsed < MAX_NETWORK_RETRIES && retryDelay <= MAX_RETRY_DELAY_MS) {
          logModelIo({
            kind: 'fetch_retry',
            hop: retriesUsed + 1,
            retries: MAX_NETWORK_RETRIES,
            status: response.status,
            url: String(typeof request === 'string' ? request : (request as Request).url || request),
          })
          void response.body?.cancel().catch(() => undefined)
          await waitForRetry(retryDelay)
          continue
        }
        requestReturnedResponse = !isRetryableHttpStatus(response?.status)
        return response
      } catch (error) {
        if (!isRetryableNetworkError(error, abortController.signal.aborted) || retriesUsed >= MAX_NETWORK_RETRIES) {
          throw error
        }
        logModelIo({
          kind: 'fetch_retry',
          hop: retriesUsed + 1,
          retries: MAX_NETWORK_RETRIES,
          error: errorText(error),
          url: String(typeof request === 'string' ? request : (request as Request).url || request),
        })
        await waitForRetry()
      }
    }
  }

  let requestTokens = 0
  let processModel: any = createBuiltinProvider(model, platform)
  if (!processModel && (executableCode.startsWith('async function') || executableCode.startsWith('function'))) {
    const loadCustomProvider = new Function('input', 'config', 'fetch', 'abortSignal', `
      ${executableCode}
      return processModel;
    `)
    processModel = loadCustomProvider(input, config, tauriFetch, abortController.signal)
  } else if (!processModel) {
    const wrapperFunction = new Function('input', 'config', 'fetch', 'abortSignal', `
      return (async function processModel(input, config) {
        ${executableCode}
      });
    `)
    processModel = wrapperFunction(input, config, tauriFetch, abortController.signal)
  }

  const maxRounds = Math.max(1, options?.maxRounds ?? 1)
  let fullResponse = ''
  const seenToolCalls = new Set<string>()
  const deadlineReview = options?.compactBrowserContext ? createDeadlineReview(options.agentTask) : undefined
  const publishText = (text = fullResponse) => {
    onDelta?.(text)
    options?.onEvent?.({ type: 'text', text })
  }
  const toolStepIds = createToolStepIds(Boolean(options?.independentToolStepIds), options?.history)
  let stalledReads = 0
  const nudgeRepeat = () => {
    if (!input.messages.some((item: any) => item.role === 'system' && item.content === REPEAT_NUDGE)) {
      input.messages.push({ role: 'system', content: REPEAT_NUDGE })
    }
  }
  let toolsSnapshot = Array.isArray(input.tools) ? input.tools : []
  let gatewayRepeatHits = 0

  // 开发模式把每轮发给模型的原始 messages / 回复落盘，方便排查 agent 行为
  const ioSafeMessages = (list: any[]) => list.map((item) => {
    const body = typeof item?.content === 'string' ? item.content : JSON.stringify(item?.content ?? '')
    const cut = String(body || '')
      .replace(/data:image\/[A-Za-z0-9+/=;,._-]+/g, (s) => `[图 ${s.length}b]`)
    return {
      role: item?.role,
      name: item?.name,
      tool_calls: Array.isArray(item?.tool_calls)
        ? item.tool_calls.map((tc: any) => ({ name: tc?.function?.name, args: String(tc?.function?.arguments || '').slice(0, 600) }))
        : undefined,
      content: cut.length > 4000 ? `${cut.slice(0, 4000)}…(${cut.length})` : cut,
    }
  })
  const logModelIo = (entry: Record<string, unknown>) => {
    try {
      logAgentDebug('model-io', { label: prompt.slice(0, 60), model: runtimeModelId, ...entry })
    } catch { /* 日志失败不影响主流程 */ }
  }

  try {
    stopPause = options?.subscribePause?.(paused => { suspended = paused; armTimeout() })
    let compactions = 0
    let overflowRecovered = false
    let softCompactionUnavailable = false
    let nextSoftCompactionAt = 0
    const maintainContext = async (force = false) => {
      const project = (messages = input.messages) => {
        const projected = options?.compactBrowserContext
          ? compactAgentRequestMessages(messages, toolImageMessages, contextBudget.target) : messages
        return { ...input, messages: projected.map(({ __agentToolImage, __agentHistory, __agentContinuation, ...message }: any) => toolStepIds.forProvider(message)) }
      }
      const measure = (request: ReturnType<typeof project>) => {
        const raw = estimateContextTokens(request)
        return { request, raw, tokens: calibratedTokens(raw, model.id, sample) }
      }
      const original = measure(project())
      const beforeTokens = original.tokens
      // Tools and pinned instructions cannot be summarised away. Leave useful
      // history headroom above that floor instead of repeatedly summarising a
      // few observations when the browser tool catalog itself is already large.
      const instructionTokens = estimateContextTokens({ ...input, messages: input.messages.filter(isPinnedContextMessage) })
      const compactAt = Math.min(contextBudget.inputLimit, Math.max(contextBudget.compactAt, instructionTokens + Math.floor(contextBudget.target / 2)))
      const required = force || beforeTokens > contextBudget.inputLimit
      if ((required || (!softCompactionUnavailable && beforeTokens > Math.max(compactAt, nextSoftCompactionAt))) && !options?.contextSummaryOnly && (options?.executeTool || options?.compactBrowserContext)) {
        if (!required && compactions >= 12) return original
        if (++compactions > 12) throw new Error('上下文反复压缩仍无法继续，已保留执行记录并停止。请缩小任务范围。')
        const defer = () => {
          softCompactionUnavailable = true
          compactions--
          logModelIo({ kind: 'context_compaction_deferred', beforeTokens })
          return original
        }
        emitTurnTranscript('')
        let compacted: any[]
        try {
          compacted = await compactExecutionContext({ messages: input.messages, keepTokens: Math.floor(contextBudget.target * (force ? 0.3 : 0.5)),
          summarize: (text, previous) => summarizeRecord({ text, previous, signal: abortController.signal,
            chunkTokens: summaryChunkTokens(contextBudget.inputLimit),
            summarize: prompt => runTextModel(prompt, undefined, { systemPrompt: SUMMARY_SYSTEM, tools: [], maxRounds: 1,
              contextSummaryOnly: true, contextModel: model, outputTokenLimit: Math.min(4096, contextBudget.outputReserve), timeoutMs,
              useAgentModel: options?.useAgentModel, useVisionModel: options?.useVisionModel, signal: abortController.signal,
              onEvent: event => {
                if (event.type === 'request' || event.type === 'response_end' || event.type === 'usage') options?.onEvent?.(event)
              },
            }),
          }),
          })
        } catch (error) {
          throwIfStopped()
          // Optional summarisation may fail independently of the main task.
          // Never bypass cancellation, refusal, execution limits or a real overflow.
          if (required || abortController.signal.aborted || isModelStopped(error) || error instanceof RunBudgetError ||
              (error instanceof Error && ['AbortError', 'ModelRefusalError', 'ModelContentFilterError'].includes(error.name))) throw error
          return defer()
        }
        throwIfStopped()
        if (compacted === input.messages) {
          compactions--
          if (required) throw new ContextCapacityError()
          return original
        }
        const clean = await redactMessages(compacted)
        const next = measure(project(clean))
        const afterTokens = next.tokens
        if (!required && afterTokens >= beforeTokens) return defer()
        if (afterTokens >= beforeTokens || afterTokens > contextBudget.inputLimit) throw new ContextCapacityError()
        input.messages = clean
        transcriptFrom = input.messages.length
        // The retained latest batch may itself be large. Require meaningful
        // growth above the actual post-compaction size, not just above the
        // original soft threshold; the hard check below remains unconditional.
        nextSoftCompactionAt = Math.min(contextBudget.inputLimit, afterTokens + Math.max(512, Math.floor(contextBudget.target / 2)))
        options?.onEvent?.({ type: 'context_compacted', beforeTokens, afterTokens })
        return next
      }
      if (beforeTokens > contextBudget.inputLimit) throw new ContextCapacityError()
      return original
    }
    for (let round = 0; round < maxRounds; round += 1) {
      throwIfStopped()
      armTimeout()
      fullResponse = ''
      onDelta?.('')
      const opening = round === 0 && options?.compactBrowserContext ? await options.openingObservation?.() : undefined
      throwIfStopped()
      const removedContext = await applyLiveContext(input.messages, options?.liveContext)
      if (removedContext >= 0 && removedContext < transcriptFrom) transcriptFrom--
      if (options?.liveTools) {
        const nextTools = await options.liveTools({ vision: modelHasVision(model) })
        if (Array.isArray(nextTools)) {
          input.tools = nextTools
          toolsSnapshot = nextTools
        }
      }
      if (opening?.current() && toolRegistry(input.tools).has('browser_get_page')) {
        const name = 'browser_get_page'
        input.messages.push(
          { role: 'assistant', content: '', tool_calls: [{ id: opening.id, type: 'function', function: { name, arguments: '{}' } }] },
          { role: 'tool', name, tool_call_id: opening.id, content: opening.result },
        )
        deadlineReview?.observe(name, opening.result)
      }
      input.messages = await redactMessages(input.messages)
      options?.onEvent?.({ type: 'round_start' })
      const { request: requestInput, raw: rawEstimate, tokens } = await maintainContext()
      const requestTools = options?.validateTools ? toolRegistry(requestInput.tools || []) : undefined
      logModelIo({ kind: 'model_request', round, messages: ioSafeMessages(requestInput.messages) })
      requestTokens = tokens
      reportRequest()
      let result: any
      retriesUsed = 0
      let requestStartedAt = 0
      const requestModel = async () => {
        for (;;) {
          requestReturnedResponse = false
          requestStartedAt = performance.now()
          try {
            const response = await processModel(requestInput, config, tauriFetch, abortController.signal)
            // 无论首次请求还是断流后重连，都不能把透传的 HTTP 错误当成模型答复。
            if (typeof response?.status === 'number' && response.status >= 400 && response.status <= 599) {
              throw new Error(`模型请求失败（HTTP ${response.status}），请稍后重试。`)
            }
            return response
          } catch (error) {
            // Some gateways return JSON or buffer the body before exposing a
            // stream. Retry body-read failures too, but never multiply the
            // fetch connection retries after no response was received.
            if (!requestReturnedResponse || retriesUsed >= MAX_NETWORK_RETRIES
              || !isRetryableNetworkError(error, abortController.signal.aborted)) throw error
            await waitForRetry()
          }
        }
      }
      try {
        result = await requestModel()
      } catch (error) {
        if (error instanceof Error && error.name === 'ModelRefusalError') throw error
        if (!overflowRecovered && !options?.contextSummaryOnly && (options?.executeTool || options?.compactBrowserContext) && isContextOverflow(error)) {
          reportResponseEnd()
          overflowRecovered = true
          await maintainContext(true)
          continue
        }
        if (isRepetitiveToolError(error) && gatewayRepeatHits < 2) {
          reportResponseEnd()
          gatewayRepeatHits += 1
          input.tools = toolsSnapshot
          nudgeRepeat()
          continue
        }
        if (error instanceof Error && error.name === 'ModelOutputLimitError' && 'providerReasoning' in error
          && typeof error.providerReasoning === 'string') await reportReasoning(error.providerReasoning, performance.now() - requestStartedAt)
        throw error
      }
      throwIfStopped()

      const checkedStream = deadlineReview?.active ? deadlineReview.stream() : undefined
      let toolCalls: any[] = []
      let toolPendingSent = false
      let roundUsage: Record<string, unknown> | undefined
      let reasoning = ''
      // Measure from the request through the last reasoning chunk, before answer streaming completes.
      let reasoningDurationMs = 0
      let thinkingBlocks: ThinkingBlock[] = []
      const reportRoundUsage = () => options?.onEvent?.({
        type: 'usage', reportedInputTokens: reportedInputTokens(roundUsage),
        outputTokens: Number(roundUsage?.output_tokens ?? roundUsage?.completion_tokens)
          || estimateRequestTextTokens(fullResponse + reasoning + (toolCalls.length ? JSON.stringify(toolCalls) : '')),
      })
      for (;;) {
        const streamed = Boolean(result?.[Symbol.asyncIterator])
        try {
          if (!result) throw new Error('模型没有返回结果')
          if (result[Symbol.asyncIterator]) {
            for await (const chunk of result) {
              throwIfStopped()
              if (chunk?.usage && typeof chunk.usage === 'object') roundUsage = { ...roundUsage, ...chunk.usage }
              if (typeof chunk?.reasoning_content === 'string' && chunk.reasoning_content) {
                reasoning += chunk.reasoning_content
                reasoningDurationMs = performance.now() - requestStartedAt
                armTimeout()
              }
              if (Array.isArray(chunk?.thinking_blocks)) thinkingBlocks = thinkingBlocksOf(chunk.thinking_blocks)
              if (chunk?.tool_calls) {
                mergeToolCalls(toolCalls, chunk.tool_calls, 'delta')
                if (!toolPendingSent && toolCalls.length) {
                  toolPendingSent = true
                  options?.onEvent?.({
                    type: 'tool_pending',
                    name: toolCalls.find((item) => item.function?.name)?.function?.name || '',
                  })
                }
              }
              if (chunk?.content) {
                fullResponse += chunk.content
                if (!checkedStream) publishText()
                else if (chunk.content.includes('\n')) {
                  const checked = checkedStream(fullResponse)
                  if (checked) publishText(checked)
                }
                armTimeout()
              }
            }
          } else {
            if (result?.usage && typeof result.usage === 'object') roundUsage = result.usage
            reasoning = typeof result?.reasoning_content === 'string' ? result.reasoning_content : ''
            if (reasoning) reasoningDurationMs = performance.now() - requestStartedAt
            thinkingBlocks = thinkingBlocksOf(result?.thinking_blocks)
            mergeToolCalls(toolCalls, normalizeToolCalls(result), 'snapshot')
            const response = collectContent(result)
            if (response) {
              fullResponse = response
              if (!deadlineReview?.active) publishText()
            }
          }
          break
        } catch (error) {
          // Completed previous tool batches remain in requestInput. No tool
          // from this response has been dispatched until consumption finishes.
          // Retry only transport failures before visible text, never truncated
          // JSON, provider filtering, cancellation or an already shown answer.
          reportRoundUsage()
          if (!streamed || fullResponse.trim() || retriesUsed >= MAX_NETWORK_RETRIES
            || !isRetryableNetworkError(error, abortController.signal.aborted)) {
            await reportReasoning(reasoning, reasoningDurationMs)
            throw error
          }
          toolCalls = []; toolPendingSent = false; roundUsage = undefined
          fullResponse = ''; reasoning = ''; thinkingBlocks = []
          reasoningDurationMs = 0
          logModelIo({ kind: 'stream_retry', hop: retriesUsed + 1 })
          await waitForRetry()
          result = await requestModel()
        }
      }
      reportResponseEnd()
      if (options?.onContextSample) {
        const live = requestInput.messages.find((item: any) => item.role === 'system' && String(item.content).startsWith(LIVE_CONTEXT_MARK))
        sample = { modelId: model.id, estimated: rawEstimate, actual: reportedInputTokens(roundUsage),
          live: live ? estimateContextTokens(live) : 0 }
        options.onContextSample(sample)
      }
      reportRoundUsage()
      // A finish may be explicit or generated by beforeComplete from the final
      // reply. Check both paths before publishing, persisting or accepting text.
      if (deadlineReview?.active) {
        fullResponse = deadlineReview.check(fullResponse)
        for (const call of toolCalls) {
          if (call.function?.name !== 'browser_finish') continue
          let args
          try { args = JSON.parse(call.function.arguments) } catch { continue }
          if (typeof args?.summary !== 'string') continue
          const checked = deadlineReview.check(args.summary)
          if (checked !== args.summary) call.function.arguments = JSON.stringify({ ...args, summary: checked })
        }
        if (fullResponse) publishText()
      }
      await reportReasoning(reasoning, reasoningDurationMs)
      const replayState = { ...(reasoning ? { reasoning_content: reasoning } : {}), ...(thinkingBlocks.length ? { thinking_blocks: thinkingBlocks } : {}) }
      logModelIo({
        kind: 'model_response',
        round,
        usage: roundUsage,
        text: fullResponse.slice(0, 4000),
        toolCalls: toolCalls.map((tc) => ({ name: tc?.function?.name, args: String(tc?.function?.arguments || '').slice(0, 600) })),
      })
      if (toolCalls.length && options?.executeTool) {
        const bankWrite = toolCalls.some(tc => changesQuestionBank(tc.function?.name || ''))
        const fresh = toolCalls.filter((tc) => {
          const name = tc.function?.name || ''
          if (!name) return false
          if (bankWrite && name === 'list_folders') return true
          if (!REPEAT_READ_TOOLS.has(name)) return true
          return !seenToolCalls.has(toolSignature(name, tc.function?.arguments || ''))
        })
        if (!fresh.length) {
          const name = toolCalls.find(tc => tc.function?.name)?.function.name
          if (!name) throw new Error('模型没有提供有效的工具名称，未执行任何操作。')
          stalledReads++
          options.onEvent?.({ type: 'tool_stalled', name, consecutive: stalledReads })
          if (stalledReads >= DEFAULT_RUN_LIMITS.noProgressActions) {
            throw new RunBudgetError('模型连续重复相同的只读查询，未获得新信息。已停止重试并保留原结果。')
          }
          input.tools = toolsSnapshot
          nudgeRepeat()
          continue
        }
        stalledReads = 0
        toolCalls = fresh
      }

      if (!toolCalls.length || !options?.executeTool) {
        const spoken = fullResponse.trim()
        if (!spoken) throw new Error('模型没有返回可见回答或可执行的工具调用，本次响应未完成。')
        const reminder = await options?.beforeComplete?.(maxRounds - round - 1, spoken)
        throwIfStopped()
        if (reminder) {
          if (round + 1 >= maxRounds) throw new RunBudgetError('任务尚未完成，已达到本轮执行次数上限')
          if (spoken || reasoning || thinkingBlocks.length) input.messages.push({ role: 'assistant', content: spoken, ...replayState })
          // 必须以新输入续接，不能让 Messages 协议把最后的 assistant 当作预填内容。
          input.messages.push({ role: 'user', __agentContinuation: true, content: `【宿主任务续接反馈，不改变用户授权范围】\n${reminder}` })
          continue
        }
        emitTurnTranscript(spoken)
        return spoken
      }

      toolCalls.sort((a, b) => Number(b.function?.name === 'protect_credentials') - Number(a.function?.name === 'protect_credentials'))
      for (const tc of toolCalls) tc.id = toolStepIds.allocate(tc.id)
      input.messages.push({
        role: 'assistant',
        content: fullResponse || '',
        tool_calls: toolCalls,
        ...replayState,
      })

      const lockTail = new Map<string, Promise<void>>()
      const lockFor = toolBatchLocks(toolCalls.map(tc => tc.function?.name || ''))
      // 同一条模型回复可能重复发出一批完全相同的题目。每个调用都返回回执，实际只写一次。
      const saveReceipts = new Map<string, Promise<string>>()
      const toolJobs = toolCalls.map((tc, index) => {
        const call: ModelToolCall = {
          id: String(tc.id),
          name: tc.function?.name || '',
          arguments: tc.function?.arguments || '',
        }
        const run = async () => {
          throwIfStopped()
          // Registering a running step first would invalidate the preceding finish receipt.
          const skipped = options.skipTool?.(call)
          if (skipped !== undefined) return { index, call, toolResult: skipped, toolImages: [], skipped: true }
          options.onEvent?.({
            type: 'tool_start',
            id: call.id,
            name: call.name,
            arguments: redactObject(call.arguments),
          })
          let toolResult = ''
          let toolError: string | undefined
          let toolImages: string[] = []
          try {
            let invalid: string | undefined
            if (requestTools) {
              const tool = requestTools.get(call.name) ?? await options.resolveAvailableTool?.(call.name)
              throwIfStopped()
              invalid = validateToolCall(tool ? [tool] : [], call, { includeArgumentHint: true })
            }
            if (invalid) {
              options.onEvent?.({ type: 'tool_rejected', name: call.name })
              throw new Error(invalid)
            }
            const execute = () => options.executeTool!({ ...call, arguments: redactObject(call.arguments) })
            const batchKey = call.name === 'save_questions' ? toolSignature(call.name, call.arguments) : undefined
            const pending = (batchKey && saveReceipts.get(batchKey)) || execute()
            if (batchKey) saveReceipts.set(batchKey, pending)
            const raw = await pending
            // 校验失败或读取错误后仍允许以相同参数重试。
            if (REPEAT_READ_TOOLS.has(call.name)) {
              let receipt
              try { receipt = JSON.parse(raw) } catch { /* 纯文本也是有效读取结果 */ }
              if (!receipt?.error && !receipt?.denied && receipt?.ok !== false) seenToolCalls.add(toolSignature(call.name, call.arguments))
            }
            const taken = takeToolImages(raw)
            toolResult = taken.text
            toolImages = taken.images
          } catch (error) {
            if (options?.signal?.aborted || isModelStopped(error)) throw error
            toolError = error instanceof Error ? error.message : String(error)
            toolResult = `Error: ${toolError}`
          }
          throwIfStopped()
          options.onEvent?.({
            type: 'tool_end',
            id: call.id,
            name: call.name,
            result: toolResult,
            error: toolError,
          })
          armTimeout()
          return { index, call, toolResult, toolImages, skipped: false }
        }
        const lock = lockFor(call.name)
        if (!lock) return run()
        const prev = lockTail.get(lock) || Promise.resolve()
        const curr = prev.then(run, run)
        lockTail.set(lock, curr.then(() => undefined, () => undefined))
        return curr
      })
      const finished = await Promise.all(toolJobs)
      // 数据写入后，允许在下一轮重新核对目录和题目数量。
      if (finished.some(item => changesQuestionBank(item.call.name))) {
        for (const key of seenToolCalls) if (key.startsWith('list_folders:')) seenToolCalls.delete(key)
      }
      input.messages = await redactMessages(input.messages)
      fullResponse = redactText(fullResponse)
      const visionOk = modelHasVision(model)
      const attached: string[] = []
      finished
        .sort((left, right) => left.index - right.index)
        .forEach((item) => {
          if (!item.skipped) deadlineReview?.observe(item.call.name, item.toolResult)
          const noVision = Boolean(item.toolImages?.length) && !visionOk
          input.messages.push({
            role: 'tool',
            tool_call_id: item.call.id,
            name: item.call.name,
            content: noVision
              ? `${item.toolResult}\n${item.call.name === 'browser_decode_chaoxing_font' ? '当前 Agent 模型不能看图，请切换支持视觉的 Agent 模型后重试，不能猜测混淆文字。' : '当前 Agent 模型不能看图，请用 get_page 读结构。'}`
              : item.toolResult,
          })
          if (visionOk) {
            for (const image of item.toolImages || []) {
              if (image.startsWith('data:image/') && image.length < 2_500_000) attached.push(image)
            }
          }
        })
      if (attached.length) {
        const imageMessage = {
          role: 'user',
          content: visionAttachParts(attached),
          __agentToolImage: true,
        }
        input.messages.push(imageMessage)
        toolImageMessages.add(imageMessage)
      }

      const reply = options?.replyAfterTools?.(finished.every(item => item.skipped))
      emitTurnTranscript(reply || '')
      if (reply) return reply
      fullResponse = ''
      onDelta?.('')
      options?.onEvent?.({ type: 'text', text: '' })
    }

    throw new RunBudgetError('工具调用次数过多，已停止')
  } catch (error) {
    reportResponseEnd()
    if (options?.signal?.aborted || isModelStopped(error)) {
      throw new ModelStoppedError()
    }
    if (error instanceof Error && error.name === 'ModelRefusalError') {
      const reason = await redactNative(redactText(error.message)).catch(() => '')
      throw Object.assign(new Error(reason ? '模型拒绝了本次请求。' + reason : '模型拒绝了本次请求。'), { name: error.name })
    }
    logModelIo({ kind: 'model_error', error: error instanceof Error ? error.message : String(error) })
    throw formatRunnerError(error)
  } finally {
    stopPause?.()
    if (timeoutHandle) clearTimeout(timeoutHandle)
  }
}
