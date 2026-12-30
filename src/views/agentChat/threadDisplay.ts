import type { AgentChatMessage, AgentChatSession, AgentQuizAttempt, AgentQuizAttemptRef } from '../../services/agent/chat'
import { isFileAttachment, isImageAttachment } from '../../services/agent/chat'
import { formatQuizAttempt } from '../../services/agent/quizAttemptText'
import { normalizeToolMessage } from '../../services/agent/toolMessage'
import { campusCatalogFor, repeatsCatalog, type CampusCatalog } from './campusCatalog'
import type { ImportStepPreview, ImportTaskStep } from '../../services/app/importTasks'
import { getQuizCards, getQuizTitle, parseMarkdownQuizzes, parseQuizCards, stripMarkdownQuizzes, type QuizCard } from '../../utils/question/quizPractice'

export const WRITE_PREVIEW_COUNT = 3

export const reasoningLabel = (durationMs?: number) => {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs < 0) return '思考过程'
  const seconds = Math.floor(durationMs / 1000)
  if (seconds < 1) return '思考了不到 1s'
  if (seconds < 60) return `思考了 ${seconds}s`
  return `思考了 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

export const isCompletedTask = (message: AgentChatMessage) => message.role === 'assistant' && message.kind !== 'tool'
  && message.status === 'done' && message.run?.status === 'completed'
  && (!message.taskOutcome || message.taskOutcome === 'completed')

export const taskElapsedLabel = (message: AgentChatMessage) => {
  const run = message.run
  const first = run?.trace?.[0]
  const startedAt = run?.startedAt ?? (first?.sequence === 1 && first.event === 'state' && first.code === 'running' ? first.at : undefined)
  if (!run || startedAt == null || !Number.isFinite(startedAt) || !Number.isFinite(run.updatedAt) || run.updatedAt < startedAt) return ''
  const seconds = Math.floor((run.updatedAt - startedAt) / 1000)
  if (seconds < 1) return '用时不到 1 秒'
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60
  const parts = [hours && `${hours}小时`, minutes && `${minutes}分钟`, seconds % 60 && `${seconds % 60}秒`]
  return `用时 ${parts.filter(Boolean).join(' ')}`
}

const segmentTime = (ms: number) => {
  if (ms < 100) return '不到 0.1 秒'
  if (ms < 59_950) return Math.round(ms / 100) / 10 + ' 秒'
  const seconds = Math.round(ms / 1000)
  return Math.floor(seconds / 60) + ' 分' + (seconds % 60 ? ' ' + seconds % 60 + ' 秒' : '')
}

// Only shown inside the expanded process. Reasoning already belongs to model
// time, and nested site commands already belong to the outer tool.
export const taskTimingLabel = (message: AgentChatMessage) => {
  const u = message.run?.usage
  if (!u) return ''
  const parts: string[] = []
  if (u.modelMs != null && u.requests) parts.push(`模型请求 ${u.requests} 次，${segmentTime(u.modelMs)}`)
  if (u.toolMs != null && u.tools) parts.push(`工具执行 ${u.tools} 次，${segmentTime(u.toolMs)}`)
  if (u.userWaitMs) parts.push('等待确认 ' + segmentTime(u.userWaitMs))
  if (u.videoWaitMs) parts.push('等待视频 ' + segmentTime(u.videoWaitMs))
  if (u.reportedRequests && u.reportedInputTokens) {
    const count = u.reportedInputTokens.toLocaleString('zh-CN') + ' token'
    parts.push(u.reportedRequests === u.requests ? '输入 ' + count
      : `${u.reportedRequests}/${u.requests} 次请求返回输入用量，合计 ${count}`)
  }
  return parts.join(' · ')
}

export const quizCardsFor = (step: ImportTaskStep): QuizCard[] => {
  const stored = getQuizCards(step.id)
  const preview = step.preview || []
  // 旧网关可能在不同对话中复用调用 ID。只在题号与本次快照一致时使用全文缓存。
  if (stored.length && (!preview.length || (stored.length === preview.length && preview.every((row, i) =>
    row.question_id === stored[i]?.question_id && stored[i]?.question.startsWith(row.question || ''))))) return stored
  // 历史浏览卡用本页已保存的全部题目，只有组卷练习受十题上限约束。
  return parseQuizCards(preview, isBrowseQuizStep(step) ? preview.length : undefined)
}

export const quizTitleFor = (step?: ImportTaskStep, stepId?: string) =>
  step?.title || getQuizTitle(step?.id || stepId || '', '') || '练习'

export const isBrowseQuizStep = (step?: ImportTaskStep) =>
  step?.name === 'list_campus_questions'
  || step?.name === 'list_campus_uncategorized_questions'
  || step?.name === 'search_campus_questions'
  || step?.name === 'save_campus_questions'
  || step?.name === 'update_campus_question'

const displayedQuiz = (step: ImportTaskStep) => {
  if (step.status !== 'done' || !(step.name === 'present_quiz' || isBrowseQuizStep(step))) return
  const cards = quizCardsFor(step)
  return cards.length ? cards : undefined
}

export const isQuizStep = (step: ImportTaskStep) => Boolean(displayedQuiz(step))

export const stepQuizCards = (message: AgentChatMessage) =>
  (message.steps || []).flatMap(step => displayedQuiz(step) ?? [])

const displayAssistantText = (content: string) => {
  const dumped = parseMarkdownQuizzes(content)
  if (!dumped.length) return content
  const stripped = stripMarkdownQuizzes(content, dumped)
  return stripped || '请在右侧练习页作答。'
}

export const typeTagKind = (type?: string) => {
  const text = String(type || '').replace(/\s/g, '')
  if (/多选|多项|不定项/.test(text)) return 'multiple'
  if (/判断/.test(text)) return 'judgement'
  if (/填空|简答|解答/.test(text)) return 'fill'
  if (/单选|单项/.test(text)) return 'single'
  return 'other'
}

// 每次调用有独立回执，连续工具调用由时间线分组展示。
export const visibleSteps = (steps: ImportTaskStep[]) =>
  steps.filter(step => step.name !== 'evaluate_study_progress')

type ToolActivityEntry = { key: string; message: AgentChatMessage; step: ImportTaskStep; quiz?: QuizCard[] }
type ToolActivityGroup = { key: string; entries: ToolActivityEntry[]; failed: number; activeStep?: ImportTaskStep }
type ToolActivityBlock = ToolActivityEntry & { type: 'step'; group?: ToolActivityGroup; groupHead?: ToolActivityGroup; catalog?: CampusCatalog }

export type AssistantTimelineBlock =
  | { type: 'text'; key: string; content: string; process?: true; catalogOriginal?: boolean }
  | ToolActivityBlock

const completedReply = (message: AgentChatMessage) => {
  if (!isCompletedTask(message)) return undefined
  const item = message.transcript?.at(-1)
  if (item?.role !== 'assistant' || item.tool_calls?.length || typeof item.content !== 'string') return undefined
  const content = item.content.trim()
  const text = message.content.trimEnd()
  return content && text.endsWith(content) ? { content, process: text.slice(0, -content.length) } : undefined
}

/** 按工具调用时的正文位置穿插显示，避免工具全部挤在最前面。 */
export const assistantTimeline = (message: AgentChatMessage): AssistantTimelineBlock[] => {
  message = normalizeToolMessage(message)
  const reply = completedReply(message)
  const content = displayAssistantText(reply ? reply.process : message.content)
  const steps = visibleSteps(message.steps || [])
  const blocks: AssistantTimelineBlock[] = []
  const appendText = (text: string, offset: number) => {
    if (text.trim()) blocks.push({ type: 'text', key: `${message.id}-text-${offset}`, content: text, process: reply ? true : undefined })
  }
  const appendReply = () => {
    if (reply) blocks.push({ type: 'text', key: `${message.id}-reply`, content: displayAssistantText(reply.content) })
  }
  const appendStep = (step: ImportTaskStep) => {
    blocks.push({ type: 'step', key: `${message.id}-${step.id}`, message, step, quiz: displayedQuiz(step) })
  }
  const hasAnchors = steps.some((step) => typeof step.atContentLength === 'number')
  if (!hasAnchors) {
    steps.forEach(appendStep)
    appendText(content, 0)
    appendReply()
    return blocks
  }
  const sorted = [...steps].sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
  let lastAt = 0
  const anchors = sorted.map((step) => {
    const raw = step.atContentLength
    const at = Math.min(content.length, Math.max(lastAt, typeof raw === 'number' ? raw : lastAt))
    lastAt = at
    return { step, at }
  })
  let cursor = 0
  for (const { step, at } of anchors) {
    if (at > cursor) {
      appendText(content.slice(cursor, at), cursor)
      cursor = at
    }
    appendStep(step)
  }
  if (cursor < content.length) appendText(content.slice(cursor), cursor)
  appendReply()
  return blocks
}

export const threadTurns = (messages: AgentChatMessage[], hasFooter?: (message: AgentChatMessage) => boolean) => {
  let previousTool: ToolActivityBlock | undefined
  let previousReceipt = false
  let request = ''
  return messages.map(raw => {
    const message = normalizeToolMessage(raw)
    if (message.role === 'user') request = message.content
    const timeline = message.role === 'assistant' ? assistantTimeline(message) : []
    const directory = campusCatalogFor(message, request)
    const receipt = message.kind === 'tool' && message.status !== 'stopped' && !message.reasoning
      && timeline.length > 0 && timeline.every(block => block.type === 'step')
    if (!receipt || !previousReceipt) previousTool = undefined
    previousReceipt = receipt

    for (const block of timeline) {
      if (directory) {
        if (block.type === 'step' && block.step === directory.step) block.catalog = directory.catalog
        if (block.type === 'text' && !block.process && repeatsCatalog(block.content, directory.catalog, request)) block.catalogOriginal = true
      }
      if (block.type === 'text' || block.step.kind === 'model' || block.step.preview?.length || block.quiz || block.catalog) {
        previousTool = undefined
        continue
      }
      if (previousTool) {
        if (!previousTool.group) {
          const { key, message, step } = previousTool
          previousTool.group = {
            key,
            entries: [{ key, message, step }],
            failed: Number(previousTool.step.status === 'failed'),
            activeStep: step.status === 'running' ? step : undefined,
          }
          previousTool.groupHead = previousTool.group
        }
        const { key, message, step } = block
        block.group = previousTool.group
        block.group.entries.push({ key, message, step })
        block.group.failed += Number(block.step.status === 'failed')
        if (step.status === 'running') block.group.activeStep = step
      }
      previousTool = block
    }
    // 消息尾部的登录请求、错误等仍按原顺序出现在两组工具之间。
    if (receipt && hasFooter?.(message)) previousTool = undefined
    return { message, timeline, receipt }
  })
}

export const visiblePreview = (step: ImportTaskStep): ImportStepPreview[] => {
  const items = step.preview || []
  if (items.length <= WRITE_PREVIEW_COUNT) return items
  return items.slice(0, WRITE_PREVIEW_COUNT)
}

export const quizKeyOf = (messageId: string, stepId: string) => `${messageId}\t${stepId}`

export const quizReviewsFor = (messages: AgentChatMessage[]) => {
  type Review = { attempt: AgentQuizAttempt; target: AgentQuizAttemptRef }
  const reviews = new Map<string, Review>()
  const byMessage = new Map<string, AgentQuizAttempt[]>()
  const byText = new Map<string, Review | null>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      const attempts = (message.quizAttempts || []).filter(attempt => attempt.kind !== 'note')
      if (!attempts.length) continue
      byMessage.set(message.id, attempts)
      for (const attempt of attempts) {
        const text = formatQuizAttempt(attempt).trim()
        if (byText.has(text)) {
          byText.set(text, null)
          continue
        }
        byText.set(text, {
          attempt, target: { messageId: message.id, stepId: attempt.stepId, uid: attempt.uid },
        })
      }
      continue
    }
    const target = message.quizAttemptRef
    if (target) {
      const attempt = byMessage.get(target.messageId)?.find(item => item.stepId === target.stepId && item.uid === target.uid)
      if (attempt) reviews.set(message.id, { attempt, target })
    } else {
      // Older review messages were saved as the full model prompt.
      const review = byText.get(message.content)
      if (review) reviews.set(message.id, review)
    }
  }
  return reviews
}

const answeredCount = (message: AgentChatMessage, stepId: string, cards: QuizCard[]) => {
  if (message.quizReported) return cards.length
  // 同一条回复可以有多组练习，题号可能跨组重复。
  const done = new Set((message.quizAttempts || [])
    .filter(item => item.kind !== 'note' && (!item.stepId || item.stepId === stepId))
    .map(item => item.uid))
  return cards.filter(card => done.has(card.uid)).length
}

export const quizCardMeta = (message: AgentChatMessage, stepId: string, cards: QuizCard[], browse = false) => {
  if (browse) return `题库 · ${cards.length} 题`
  const answered = answeredCount(message, stepId, cards)
  const kind = cards[0]?.question_type
  const type = kind?.match(/^(单选|多选|判断|填空|简答)题?$/)?.[1]
  const count = type && cards.every(card => card.question_type === kind)
    ? `${cards.length} 道${type}题` : `共 ${cards.length} 题`
  if (!answered) return count
  return `${count} · ${answered === cards.length ? '已完成' : `已答 ${answered} 题`}`
}

export const quizStatFor = (message: AgentChatMessage, stepId: string, cards: QuizCard[], browse = false) => {
  if (browse) return `${cards.length} 题`
  const answered = answeredCount(message, stepId, cards)
  if (cards.length && answered >= cards.length) return `已完成 ${cards.length} 题`
  if (answered) return `已答 ${answered} / ${cards.length} 题`
  return `${cards.length} 题`
}

export const firstUserMessageIdOf = (session?: AgentChatSession | null) =>
  session?.messages.find((message) => message.role === 'user')?.id || null

export const attachmentsForMessage = (session: AgentChatSession | null | undefined, message: AgentChatMessage) => {
  if (message.attachments?.length) return message.attachments
  const firstUserId = firstUserMessageIdOf(session)
  if (
    message.role === 'user'
    && message.id === firstUserId
    && !session?.messages.some((item) => item.attachments?.length)
    && session?.attachments?.length
  ) {
    return session.attachments
  }
  return []
}

export const filesForMessage = (session: AgentChatSession | null | undefined, message: AgentChatMessage) =>
  attachmentsForMessage(session, message).filter(isFileAttachment)

export const imagesForMessage = (session: AgentChatSession | null | undefined, message: AgentChatMessage) =>
  attachmentsForMessage(session, message).filter(isImageAttachment)

export type SearchStepResult = {
  title: string
  url: string
  snippet: string
  published?: string
  author?: string
  siteIcon?: string
}

export const searchQueryFor = (step: ImportTaskStep) => {
  if (step.name !== 'web_search' || !step.result) return ''
  try {
    const parsed = JSON.parse(step.result) as { query?: string }
    return typeof parsed.query === 'string' ? parsed.query : ''
  } catch {
    return ''
  }
}

export const searchResultsFor = (step: ImportTaskStep): SearchStepResult[] => {
  if (step.name !== 'web_search' || !step.result) return []
  try {
    const parsed = JSON.parse(step.result) as { results?: SearchStepResult[] }
    return Array.isArray(parsed.results)
      ? parsed.results.filter((item) => item && typeof item.url === 'string' && typeof item.title === 'string').slice(0, 5)
      : []
  } catch {
    return []
  }
}

export const iconPaths = (name: string) => {
  if (name === 'get_file_info') {
    return ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5']
  }
  if (name === 'run_file_script') return ['m16 18 6-6-6-6', 'm8 6-6 6 6 6', 'm14.5 4-5 16']
  if (name === 'read_range') {
    return ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z']
  }
  if (name === 'list_folders' || name === 'get_folder_info') {
    return ['M3 7h6l2 2h10v10H3z']
  }
  if (name === 'create_folder') {
    return ['M3 7h6l2 2h8v8H3z', 'M12 11v6', 'M9 14h6']
  }
  if (name === 'rename_folder') {
    return ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z']
  }
  if (name === 'move_folder') {
    return ['M3 7h6l2 2h10v10H3z', 'M8 14h8', 'M13 11l3 3-3 3']
  }
  if (name === 'delete_folder') {
    return ['M4 7h16', 'M9 7V5h6v2', 'M6 7l1 12h10l1-12']
  }
  if (name === 'list_questions' || name === 'search_questions') {
    return ['M4 6h16', 'M4 12h16', 'M4 18h10']
  }
  if (
    name === 'get_campus_status'
    || name === 'list_campus_courses'
    || name === 'list_campus_papers'
    || name === 'list_campus_questions'
    || name === 'list_campus_uncategorized_questions'
    || name === 'check_campus_question_duplicate'
    || name === 'rename_campus_course'
    || name === 'set_campus_paper_archived'
    || name === 'reorder_campus_paper_questions'
    || name === 'search_campus_questions'
    || name === 'list_campus_tags'
    || name === 'create_campus_course'
    || name === 'create_campus_paper'
    || name === 'update_campus_paper'
    || name === 'save_campus_questions'
    || name === 'update_campus_question'
  ) {
    return ['M4 4h16v6H4z', 'M4 14h7v6H4z', 'M13 14h7v6h-7z']
  }
  if (name === 'move_questions') {
    return ['M4 6h10', 'M4 12h10', 'M4 18h7', 'M14 15l4 3-4 3', 'M18 18H9']
  }
  if (name === 'save_questions') {
    return ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z']
  }
  if (name === 'update_question_metrics') {
    return ['M4 7h16', 'M4 12h10', 'M4 17h7']
  }
  if (name === 'list_recent_wrong_questions' || name === 'get_practice_history' || name === 'add_practice_note') {
    return ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5']
  }
  if (name === 'present_quiz') {
    return ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11']
  }
  if (name === 'list_subjects' || name === 'get_subject' || name === 'create_subject' || name === 'rename_subject' || name === 'delete_subject') {
    return ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z']
  }
  if (name === 'get_knowledge_graph' || name === 'set_knowledge_graph' || name === 'patch_knowledge_graph' || name === 'focus_knowledge_graph' || name === 'open_knowledge_graph') {
    return ['M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M8 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M16 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M8 8l8 1', 'M7 9l2 6', 'M16 10l-1 4']
  }
  if (name === 'evaluate_study_progress') {
    return ['M3 17c3-8 6-10 9-10s6 2 9 10', 'M12 7v10']
  }
  return ['M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3']
}
