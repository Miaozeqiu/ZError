import { estimateImageTokens } from './imageBudget'
export { IMAGE_CONTEXT_TOKENS } from './imageBudget'

/** Shared estimates for the composer, execution and summarisation. Not billing tokens. */
export const DEFAULT_CONTEXT_WINDOW = 64 * 1024
export const DEFAULT_MODEL_OUTPUT_TOKENS = 16 * 1024
export const resolveModelOutputLimit = (model?: { maxTokens?: number }) => {
  const configured = Number(model?.maxTokens)
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : DEFAULT_MODEL_OUTPUT_TOKENS
}
export const estimateTextTokens = (text: string) => {
  let cjk = 0, other = 0
  for (const ch of String(text || '')) {
    const code = ch.codePointAt(0) || 0
    if (code >= 0x2e80 && code <= 0x9fff || code >= 0xf900 && code <= 0xfaff || code >= 0xff00 && code <= 0xffef) cjk++
    else other++
  }
  return cjk + Math.ceil(other / 4)
}
export const estimateContextTokens = (value: unknown) => {
  let images = 0
  const text = JSON.stringify(value, (key, item) => {
    if (item?.type === 'image_url') { images += estimateImageTokens(item.image_url); return { type: 'image_url', image_url: '[image]' } }
    if (key === '__agentToolImage') return undefined
    return item
  }) || ''
  return estimateTextTokens(text) + images
}
// Classify the user's request once per turn. Tool results and system text must
// never raise the requested output limit. Ambiguous tasks use the normal tier.
export const agentOutputLimit = (task: string, thinking = false) => {
  const text = task.trim()
  const length = Number(text.replace(/(\d),(?=\d{3})/g, '$1').match(/(\d{3,6})\s*(?:字|words?\b|tokens?\b)/i)?.[1])
  if (length >= 10000 || /万字|超长篇|整本书|book-length/i.test(text)) return 32 * 1024
  if (length >= 3000 || /[三四五六七八九]千字|长文|长篇|论文|研究报告|详细分析|深入分析|全面分析|逐章|完整代码|完整实现|深度研究|复杂分析|long[ -]form|in[ -]depth|detailed (?:analysis|report)/i.test(text)) return 16 * 1024
  if (!thinking && text.length <= 60 && /^(?:请|帮我|请帮我)?(?:打开|点击|切换到|刷新|列出|查找|搜索|open |click |list |find |search )[^，。；,;\n]*$/i.test(text)
    && !/然后|并|再|生成|分析|总结|撰写|写出|and |then /i.test(text)) return 4096
  return 8192
}

export const resolveContextBudget = (model?: { contextWindow?: number; maxTokens?: number; context_window?: unknown; contextLength?: unknown; context_length?: unknown }, outputLimit?: number) => {
  const configured = Number(model?.contextWindow ?? model?.context_window ?? model?.contextLength ?? model?.context_length)
  const contextWindow = Number.isFinite(configured) && configured >= 4096 ? Math.floor(configured) : DEFAULT_CONTEXT_WINDOW
  const outputReserve = Math.min(resolveModelOutputLimit(model), Math.floor(contextWindow / 2),
    outputLimit && Number.isFinite(outputLimit) && outputLimit >= 1 ? Math.floor(outputLimit) : Infinity)
  const safety = Math.max(512, Math.ceil(contextWindow * 0.03))
  const inputLimit = contextWindow - outputReserve - safety
  // Use more of large windows while bounding the cost of long-running tasks.
  const target = Math.min(96 * 1024, Math.floor(inputLimit * 0.65), Math.max(24 * 1024, Math.floor(inputLimit * 0.55)))
  return { contextWindow, outputReserve, safety, inputLimit, target, compactAt: Math.min(inputLimit, Math.floor(target * 1.4)), estimatedWindow: !(Number.isFinite(configured) && configured >= 4096) }
}
export class ContextCapacityError extends Error {
  constructor() { super('当前内容超过模型可用上下文，已停止发送。请缩小本次资料范围或配置更大的模型上下文窗口；已执行的操作不会重放。'); this.name = 'ContextCapacityError' }
}

/** Last main request only. Never persist prompts, attachments or provider payloads here. */
export type ContextSample = {
  modelId: string
  estimated: number
  actual?: number
  live: number
  browserId?: string
  browserPrefix?: number
}

export function reportedInputTokens(usage?: Record<string, unknown>): number | undefined {
  const count = Number(usage?.prompt_tokens ?? usage?.input_tokens)
  if (!Number.isSafeInteger(count) || count < 0) return
  // Chat/Responses include cache hits in the total. Messages reports them separately.
  const total = usage?.prompt_tokens != null ? count
    : count + Number(usage?.cache_read_input_tokens ?? 0) + Number(usage?.cache_creation_input_tokens ?? 0)
  return Number.isSafeInteger(total) && total > 0 ? total : undefined
}

// Only add headroom for a recent underestimate. A smaller receipt must never
// allow a request above the unadjusted limit or affect another model.
export function calibratedTokens(tokens: number, modelId: string, sample?: ContextSample) {
  if (!sample?.actual || sample.modelId !== modelId || !Number.isFinite(sample.estimated) || sample.estimated < 1024 || sample.actual <= sample.estimated) return tokens
  return tokens + Math.ceil(Math.min(tokens * 0.25, sample.actual - sample.estimated, tokens * (sample.actual - sample.estimated) / sample.estimated))
}

export function latestContextSample(messages?: { contextSample?: ContextSample }[]) {
  for (let i = (messages?.length || 0) - 1; i >= 0; i--) {
    const sample = messages?.[i].contextSample
    if (sample) return sample
  }
}
