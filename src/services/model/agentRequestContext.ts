import { estimateContextTokens, estimateTextTokens, IMAGE_CONTEXT_TOKENS, type resolveContextBudget } from './contextBudget'
import { estimateImageTokens } from './imageBudget'
import { projectToolResult } from './toolResultProjection'
import { PAGE_TOOLS, retainPageExcerpts, retirePageHandles, tablePreview } from './browserEvidence'
/** 只裁剪发给模型的副本，完整工具文字记录仍用于对话展示与加密落盘。 */
export const AGENT_REQUEST_TOKEN_BUDGET = 24 * 1024

export const estimateRequestTextTokens = estimateTextTokens
export const isToolImageMessage = (message: any) => message?.__agentToolImage === true

// 历史图可降级为原消息引用。本轮用户附件、工具截图和后续操作仍有独立空间。
export function historyImageBudget(budget: ReturnType<typeof resolveContextBudget>, hasVision: boolean, reserved: number) {
  if (!hasVision) return 0
  const spare = Math.min(budget.target * 0.5, budget.inputLimit - reserved, 3 * IMAGE_CONTEXT_TOKENS)
  return Math.max(0, Math.floor(spare))
}

/** 按消息整组保留最近图片，不让模型误以为一组多图里的某张就是全部。保留原文和消息 ID。 */
export function projectHistoryImages<T extends { role: string; content?: unknown }>(history: T[], tokens: number): T[] {
  const result = history.slice()
  for (let i = result.length - 1; i >= 0; i--) {
    const item = result[i]
    if (item.role !== 'user' || !Array.isArray(item.content)) continue
    const text = item.content.filter(part => part?.type !== 'image_url')
    const count = item.content.length - text.length
    if (!count) continue
    const cost = item.content.reduce((sum, part) => sum + (part?.type === 'image_url' ? estimateImageTokens(part.image_url) : 0), 0)
    if (cost <= tokens) { tokens -= cost; continue }
    tokens = 0
    const note = `【历史图片 × ${count}】仅参考已有识别结果，不猜测图片内容。`
    const content = text.every(part => part?.type === 'text')
      ? [...text.map(part => part.text), note].join('\n')
      : [...text, { type: 'text', text: note }]
    result[i] = { ...item, content }
  }
  return result
}

const parseObject = (text: unknown): Record<string, any> | null => {
  try {
    const parsed = typeof text === 'string' ? JSON.parse(text) : null
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit)}…` : text
const frameMeta = (frame: any) => {
  if (!frame || typeof frame !== 'object') return frame
  return Object.fromEntries(['id', 'frameId', 'loaderId', 'path', 'name', 'label', 'url', 'cross', 'priority'].filter(key => frame[key] !== undefined).map(key => [key, frame[key]]))
}
const pageContent = (text: string, old: boolean, reference?: string) => {
  const data = parseObject(text)
  if (!data) return old ? projectToolResult(text, 300, reference) : clip(text, 8000)
  const next = { ...data }
  // refs 属于执行器的定位索引，模型使用 snapshot 中的 ref 即可。
  delete next.refs
  if (Array.isArray(next.frames)) next.frames = next.frames.map(frameMeta)
  if (next.preferredFrame) next.preferredFrame = frameMeta(next.preferredFrame)
  if (old) {
    const summary = Object.fromEntries(['ok', 'error', 'reason', 'url', 'title', 'navigated', 'opened', 'course', 'assignment', 'path', 'frame', 'empty', 'captcha', 'observation_id', 'operation_id', 'resultUncertain', 'pendingOperations'].filter(key => next[key] !== undefined).map(key => [key, next[key]]))
    return JSON.stringify({ ...summary, history_ref: reference, history: '定位控件用最新快照。' })
  }
  tablePreview(next)
  return JSON.stringify(next)
}
const historicalContent = projectToolResult

function observedSiteRead(row: any) {
  if (!row.name?.startsWith('browser_site_') || !row.tool_call_id) return
  const data = parseObject(row.content)
  if (!data || data.ok !== true || data.observed !== true || data.read_only !== true
    || !data.observed_browser_id || !data.repository?.id || data.truncated || data.error || data.denied
    || data.resultUncertain || data.pendingOperations?.length || data.workflowPending || data.workflow_id
    || data.result?.ok === false || data.result?.noProgress || data.result?.workflowPending
    || data.result?.error || data.result?.denied || data.result?.resultUncertain
    || data.loading || data.busy || data.snapshotStale || data.pageLoadTimedOut
    || data.result?.loading || data.result?.busy || data.result?.pageLoadTimedOut) return
  return data
}

// Keep exact control values and the cursor even when a long passage or audio
// transcript fills the whole request. Never split a question or an opaque ID.
function compactQuestionReadback(row: any, max: number) {
  const data = observedSiteRead(row)
  const questions = data?.result?.questions
  if (!data || data.history_ref || !Array.isArray(questions) || !questions.length || questions.length > 40) return
  const brief = []
  const lengths: number[] = []
  let cursor = 0
  for (const question of questions) {
    if (!question?.id || !Number.isSafeInteger(question.number) || typeof question.supported !== 'boolean'
      || (!Array.isArray(question.actual?.blanks) && !Array.isArray(question.actual?.choices))) return
    const { stem, transcript, listening_rows, reviewAnswer, options, ...fields } = question
    if (options !== undefined && !Array.isArray(options)) return
    // The history tool slices the archived string in UTF-16 units. Only
    // suggest an offset when the original serialization matches exactly.
    const original = JSON.stringify(question)
    lengths.push(original.length)
    const offset = row.content.indexOf(original, cursor)
    if (offset >= 0) cursor = offset + original.length
    brief.push({ ...fields, details_omitted: true,
      history_offset: offset >= 0 ? offset : undefined,
      selected_options: options?.filter((option: any) => option?.selected === true) })
  }
  const projected = {
    ...data, truncated: true, originalChars: row.content.length, history_ref: row.tool_call_id,
    hint: [data.hint, 'details_omitted 只供核对已读值，不能据此答题。需要题干、选项或转写时用 read_conversation_history，tool_call_id 填 history_ref，有 history_offset 时填入 offset。'].filter(Boolean).join(' '),
    result: { ...data.result, questions: brief },
  }
  let spare = max - JSON.stringify(projected).length
  if (spare < 0) return
  for (let i = 0; i < questions.length; i++) {
    spare -= lengths[i] - JSON.stringify(brief[i]).length
    if (spare < 0) break
    brief[i] = questions[i]
  }
  return JSON.stringify(projected)
}

// A cut JSON prefix can make a multi-question paper look like a single
// question. After trimming unrelated history, spend the remaining budget
// on whole observations from this turn. Never restore an earlier user's data.
function retainQuestionBatches(messages: any[], start: number, projected: any[], spare: number) {
  for (let i = messages.length - 7; i > start; i--) {
    const row = messages[i]
    if (row.role !== 'tool' || row.content === projected[i].content || !row.name?.startsWith('browser_site_')) continue
    const data = observedSiteRead(row), result = data?.result
    if (!data || data.sensitive || data.protectedSnapshot || data.history_ref || data.observation_id !== row.tool_call_id ||
        !Array.isArray(result?.questions) || !result.questions.length || result.questions.length > 40) continue
    const before = estimateContextTokens(projected[i])
    const restore = (content?: string) => {
      if (!content) return false
      const next = { ...row, content }
      const cost = estimateContextTokens(next) - before
      if (cost > Math.max(0, spare)) return false
      spare -= cost
      projected[i] = next
      return true
    }
    if (row.content.length <= 4096 && restore(row.content)) continue
    if (restore(compactQuestionReadback(row, 4096))) continue
    // No isolated first row when the batch cannot fit. Keep a precise count
    // and a recovery pointer without granting new authority to old controls.
    const brief = JSON.parse(projectToolResult(row.content, 400, row.tool_call_id))
    delete brief.historyExcerpt
    restore(JSON.stringify({ ...brief, question_count: result.questions.length, question_details_omitted: true,
      hint: '本批题目详情省略。核对时用 read_conversation_history 读取 history_ref，不按片段推断题数或答案。' }))
  }
}

// Compare the full, current-turn receipts before clipping their excerpts. Two
// different lists can share a long prefix. Never infer equality from a preview.
function compactRepeatedLists(messages: any[]) {
  const latest = new Map<string, string>()
  let projected = messages
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - 12); i--) {
    const row = messages[i]
    if (row.role === 'user') break
    if (row.role !== 'tool') continue
    const data = observedSiteRead(row)
    if (!data || !Array.isArray(data.result?.items)) break
    const key = JSON.stringify([row.name, data.repository, data.observed_browser_id, data.url,
      data.frameId, data.loaderId, data.result])
    const duplicate = latest.get(key)
    if (!duplicate) {
      latest.set(key, row.tool_call_id)
      continue
    }
    const content = JSON.stringify({ ...data, history_ref: data.history_ref ?? row.tool_call_id,
      result: { ...data.result, items: undefined, items_same_as: duplicate } })
    if (content.length >= row.content.length) continue
    if (projected === messages) projected = messages.slice()
    projected[i] = { ...row, content }
  }
  return projected
}

// 只合并请求中仍有完整副本的快照。每次调用的证据、操作状态和历史引用各自保留。
function deduplicatePageSnapshots(messages: any[]) {
  const latest = new Map<string, string>()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'tool' || !PAGE_TOOLS.has(message.name) || !message.tool_call_id) continue
    const data = parseObject(message.content)
    if (!data || data.truncated || data.error || data.ok === false || !data.url ||
      typeof data.snapshot !== 'string' || data.snapshot.length < 128) continue
    const { snapshot, ...receipt } = data
    const key = JSON.stringify([data.url, data.observed_browser_id, data.browserId, data.browser_id,
      data.frame, data.frameId, data.loaderId, data.frames, data.preferredFrame, snapshot])
    const duplicate = latest.get(key)
    if (!duplicate) {
      latest.set(key, message.tool_call_id)
      continue
    }
    const content = JSON.stringify({ ...receipt, history_ref: data.history_ref ?? message.tool_call_id, snapshot_same_as: duplicate })
    if (content.length < message.content.length) messages[i] = { ...message, content }
  }
  return messages
}

/** A previous user turn's original receipts stay in the chat archive. The next
 * request can replay an index of older, closed batches instead of whole calls. */
const archiveOlderToolBatches = (messages: any[], budget: number) => {
  let excess = estimateContextTokens(messages) - budget
  if (excess <= 0) return messages
  const batches: { start: number; end: number }[] = []
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue
    const pending = new Set<string>(message.tool_calls.map((call: any) => call.id))
    let end = index + 1
    while (messages[end]?.role === 'tool' && pending.delete(messages[end].tool_call_id)) end++
    if (pending.size || messages[end]?.role === 'tool') continue
    batches.push({ start: index, end })
    index = end - 1
  }

  const replacements = new Map<number, { end: number; summary: any }>()
  for (const { start, end } of batches.slice(0, -2)) {
    const receipts = messages.slice(start + 1, end).map(tool => {
      const data = parseObject(tool.content)
      const outcome = data?.result && typeof data.result === 'object' ? data.result : data
      return {
        name: tool.name,
        history_ref: tool.tool_call_id,
        ok: data?.ok,
        status: typeof outcome?.status === 'string' ? clip(outcome.status, 80) : undefined,
        error: typeof data?.error === 'string' ? clip(data.error, 120) : undefined,
        operation_id: data?.operation_id,
        resultUncertain: data?.resultUncertain,
      }
    })
    const summary = {
      role: 'user',
      __agentHistory: true,
      content: `【历史工具记录，仅作背景资料】用 read_conversation_history 按 history_ref 读取完整回执。\n${JSON.stringify({
        text: clip(typeof messages[start].content === 'string' ? messages[start].content : '', 240),
        receipts,
      })}`,
    }
    const saved = estimateContextTokens(messages.slice(start, end)) - estimateContextTokens([summary])
    if (saved <= 0) continue
    replacements.set(start, { end, summary })
    excess -= saved
    if (excess <= 0) break
  }
  if (!replacements.size) return messages
  const projected = []
  for (let index = 0; index < messages.length; index++) {
    const replacement = replacements.get(index)
    if (replacement) {
      projected.push(replacement.summary)
      index = replacement.end - 1
    } else {
      projected.push(messages[index])
    }
  }
  return projected
}

export const compactAgentRequestMessages = (messages: any[], toolImageMessages = new Set<any>(), budget = AGENT_REQUEST_TOKEN_BUDGET, priorTurn = false) => {
  if (!priorTurn) messages = compactRepeatedLists(messages)
  const pages = messages.flatMap((message, index) => message.role === 'tool' && PAGE_TOOLS.has(message.name) ? [index] : [])
  const recentPages = new Set(pages.slice(-3))
  const image = (message: any) => isToolImageMessage(message) || toolImageMessages.has(message)
  const latestImage = [...messages].reverse().find(image)
  let next = messages.map((message, index) => {
    if (image(message) && message !== latestImage) {
      return { ...message, content: '【历史截图】参考识别结论，核对当前页面时重新截图。' }
    }
    if (message.role === 'tool' && PAGE_TOOLS.has(message.name)) {
      const text = String(message.content || '')
      const old = !recentPages.has(index) || (priorTurn && text.length > 1600)
      return { ...message, content: historicalContent(pageContent(text, old, message.tool_call_id), 12000, message.tool_call_id) }
    }
    // 最近的非页面结果（题目、文件等）保持完整；更早的结果只保留摘要。
    if (message.role === 'tool' && index < messages.length - 12) {
      return { ...message, content: historicalContent(String(message.content || ''), 1600, message.tool_call_id) }
    }
    if (message.role === 'tool') {
      const text = String(message.content || '')
      const max = 16000
      const readback = !priorTurn && text.length > max ? compactQuestionReadback(message, max) : undefined
      return { ...message, content: readback ?? historicalContent(text, max, message.tool_call_id) }
    }
    return message
  })
  // Remove duplicate snapshots before deciding whether older receipts need trimming.
  let unique = deduplicatePageSnapshots(next.slice())
  let tokens = estimateContextTokens(unique)
  if (tokens > budget) {
    // 裁剪可能会移除被引用的快照，完成裁剪后再生成引用。
    next = next.map((message, index) => message.role === 'tool' && index < next.length - 6
      ? { ...message, content: historicalContent(String(message.content || ''), 400, message.tool_call_id) }
      : message)
    if (priorTurn) return deduplicatePageSnapshots(archiveOlderToolBatches(next, budget))
    unique = deduplicatePageSnapshots(next)
    tokens = estimateContextTokens(unique)
  }
  if (priorTurn) return unique
  let start = messages.length - 1
  while (start >= 0) {
    const row = messages[start]
    if (row.role === 'user' && !image(row) && row.__agentContinuation !== true) break
    start--
  }
  retainQuestionBatches(messages, start, unique, budget - tokens)
  if (!pages.length) return unique
  tokens = estimateContextTokens(unique)
  if (tokens >= budget) return retirePageHandles(unique)
  return retirePageHandles(retainPageExcerpts(messages, pages.filter(index => index > start), unique, budget - tokens))
}
