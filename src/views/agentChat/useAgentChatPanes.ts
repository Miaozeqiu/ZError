import { computed, ref, shallowReactive, watch } from 'vue'
import type { AgentChatMessage } from '../../services/agent/chatTypes'
import { authRevision } from '../../services/app/auth'
import { activeChat, hydrateQuizCards, isChatBusy, type AgentQuizAttempt, type AgentQuizAttemptRef } from '../../services/agent/chat'
import { hasHomeworkAnswer } from '../../services/agent/homeworkProgress'
import { databaseService } from '../../services/app/database'
import { finishStudyGraphStream, studyGraphStream } from '../../services/study/graphStream'
import { graphFromPayload, type StudyGraphNode } from '../../utils/study/studyGraph'
import { getQuizCards, parseMarkdownQuizzes, type QuizCard } from '../../utils/question/quizPractice'
import { campusPaperHeading } from './campusCatalog'
import {
  isBrowseQuizStep,
  isQuizStep,
  quizCardsFor,
  quizKeyOf,
  quizStatFor,
  quizTitleFor,
  stepQuizCards,
} from './threadDisplay'

const mdQuizCache = shallowReactive(new WeakMap<object, QuizCard[]>())

export const fallbackQuizCards = (message: Parameters<typeof stepQuizCards>[0]) => {
  if (stepQuizCards(message).length) return []
  const parsed = parseMarkdownQuizzes(message.content)
  if (!parsed.length) return []
  return mdQuizCache.get(message) || parsed
}

export const hydrateMessageQuiz = async (message: Parameters<typeof stepQuizCards>[0]) => {
  if (message.role !== 'assistant' || message.status === 'streaming') return
  if (stepQuizCards(message).length || mdQuizCache.get(message)) return
  const parsed = parseMarkdownQuizzes(message.content)
  if (!parsed.length) return
  mdQuizCache.set(message, await hydrateQuizCards(parsed))
}

export const openedWriteStepId = ref<string | null>(null)
export const openedQuizKey = ref<string | null>(null)
const quizFocus = ref<{ uid: string } | null>(null)
export const openedGraphSubjectId = ref<number | null>(null)
export const paneGraph = ref<StudyGraphNode | null>(null)
export const paneGraphName = ref('')
export const paneGraphCount = ref(0)
export const graphFocusName = ref('')
const lastGraphFocus = new Map<number, string>()

export const isQuizOpen = (messageId: string, stepId: string) =>
  openedQuizKey.value === quizKeyOf(messageId, stepId)

// 手动打开试卷只创建当前消息的只读预览，不追加工具回合或把整份试卷存进对话。
type CampusPreview = { title: string; source?: string; cards: QuizCard[]; revision: number }
const campusPreviews = shallowReactive(new WeakMap<AgentChatMessage, Map<string, CampusPreview>>())
export const campusPaperStepId = (paperId: number) => `campus-paper:${paperId}`

const campusPreview = (message: AgentChatMessage, stepId: string) => {
  const preview = campusPreviews.get(message)?.get(stepId)
  return preview && preview.revision === authRevision.value ? preview : undefined
}

export function openCampusPaper(messageId: string, paperId: number, title: string, cards: QuizCard[], source?: string) {
  const message = activeChat.value?.messages.find(item => item.id === messageId)
  if (!message || !cards.length) return
  const stepId = campusPaperStepId(paperId)
  const entries = new Map(campusPreviews.get(message))
  entries.set(stepId, { title, source, cards, revision: authRevision.value })
  campusPreviews.set(message, entries)
  openedWriteStepId.value = null
  openedGraphSubjectId.value = null
  openedQuizKey.value = quizKeyOf(messageId, stepId)
}

export const homeworkPaneKey = (assignmentId: string) => quizKeyOf('', `homework:${assignmentId}`)
const homeworkForKey = (key: string | null) => activeChat.value?.homework?.find(item => homeworkPaneKey(item.assignmentId) === key)
export const openHomeworkPane = (assignmentId: string) => {
  const key = homeworkPaneKey(assignmentId)
  if (!homeworkForKey(key)) return
  openedWriteStepId.value = null
  openedGraphSubjectId.value = null
  openedQuizKey.value = key
}

export const latestQuizKey = computed(() => {
  const homework = [...(activeChat.value?.homework || [])].reverse()
  const messages = [...(activeChat.value?.messages || [])].reverse()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const report = homework.find(item => item.messageId === message.id)
    if (report) return homeworkPaneKey(report.assignmentId)
    for (const step of [...(message.steps || [])].reverse()) {
      if (isQuizStep(step)) return quizKeyOf(message.id, step.id)
    }
    if (fallbackQuizCards(message).length) return quizKeyOf(message.id, `${message.id}-md`)
  }
  return homework.length ? homeworkPaneKey(homework[0].assignmentId) : null
})

const quizFor = (messageId: string, stepId: string) => {
  const message = activeChat.value?.messages.find((item) => item.id === messageId)
  if (!message || !stepId) return null
  const preview = campusPreview(message, stepId)
  if (preview) return { messageId, stepId, message, title: preview.title, source: preview.source, cards: preview.cards, mode: 'browse' as const }
  const step = message.steps.find((item) => item.id === stepId)
  const cards = stepId.endsWith('-md')
    ? fallbackQuizCards(message)
    : step
      ? quizCardsFor(step)
      : getQuizCards(stepId)
  if (!cards.length) return null
  const paper = campusPaperHeading(step)
  return {
    messageId,
    stepId,
    cards,
    message,
    title: paper?.title ?? quizTitleFor(step, stepId),
    source: paper?.source,
    mode: isBrowseQuizStep(step) ? 'browse' as const : 'practice' as const,
  }
}

export const openedQuiz = computed(() => {
  if (!openedQuizKey.value) return null
  const [messageId, stepId] = openedQuizKey.value.split('\t')
  return quizFor(messageId, stepId)
})

export const quizCardForReview = (target: AgentQuizAttemptRef, attempt: Pick<AgentQuizAttempt, 'question_id' | 'question'>) => {
  const cards = quizFor(target.messageId, target.stepId)?.cards || []
  return cards.find(card => card.uid === target.uid)
    || (attempt.question_id && cards.find(card => card.question_id === attempt.question_id))
    || cards.find(card => card.question === attempt.question)
}

export const openQuizReview = (target: AgentQuizAttemptRef, attempt: Pick<AgentQuizAttempt, 'question_id' | 'question'>) => {
  const card = quizCardForReview(target, attempt)
  if (!card) return
  openedWriteStepId.value = null
  openedGraphSubjectId.value = null
  openedQuizKey.value = quizKeyOf(target.messageId, target.stepId)
  quizFocus.value = { uid: card.uid }
}

export const paneQuiz = computed(() => {
  const homework = homeworkForKey(openedQuizKey.value)
  if (homework) return {
    mode: 'homework' as const,
    homework,
    title: homework.title || '课程作业',
    stat: `有作答 ${homework.questions.filter(hasHomeworkAnswer).length} / ${homework.total}`,
  }
  const quiz = openedQuiz.value
  if (!quiz) return null
  return {
    messageId: quiz.messageId,
    stepId: quiz.stepId,
    cards: quiz.cards,
    title: quiz.title,
    source: quiz.source,
    mode: quiz.mode,
    focus: quizFocus.value,
    stat: quizStatFor(quiz.message, quiz.stepId, quiz.cards, quiz.mode === 'browse'),
  }
})

export const openedGraph = computed(() => openedGraphSubjectId.value != null)

export const graphStreaming = computed(() => {
  const stream = studyGraphStream.value
  const id = openedGraphSubjectId.value
  return Boolean(
    stream?.streaming
    && isChatBusy.value
    && (stream.subjectId == null || id == null || stream.subjectId === id),
  )
})

export const graphEmptyText = computed(() =>
  graphStreaming.value ? 'Agent 正在绘制知识图谱' : '这个科目还没有图谱',
)

export const graphPaneStat = computed(() => {
  if (graphStreaming.value && !paneGraphCount.value) return '正在绘制'
  if (graphStreaming.value) return `${paneGraphCount.value} 个 · 绘制中`
  return paneGraphCount.value ? `${paneGraphCount.value} 个节点` : ''
})

export const paneGraphView = computed(() => {
  if (!openedGraph.value) return null
  return {
    name: paneGraphName.value || '知识图谱',
    stat: graphPaneStat.value,
    graph: paneGraph.value,
    streaming: graphStreaming.value,
    selectedName: graphFocusName.value,
    emptyText: graphEmptyText.value,
  }
})

export const loadPaneGraph = async (id: number) => {
  const sessionId = activeChat.value?.id
  try {
    const payload = await databaseService.getStudyGraph(id)
    if (openedGraphSubjectId.value !== id || activeChat.value?.id !== sessionId) return
    paneGraph.value = payload.nodes.length ? graphFromPayload(payload) : null
    paneGraphName.value = payload.subject?.name || paneGraph.value?.name || '知识图谱'
    paneGraphCount.value = payload.nodes.length
  } catch {
    if (openedGraphSubjectId.value !== id || activeChat.value?.id !== sessionId) return
    paneGraph.value = null
    paneGraphCount.value = 0
  }
}

export const rememberGraphFocus = (subjectId: number, name: string) => {
  const focus = String(name || '').trim()
  if (focus) lastGraphFocus.set(subjectId, focus)
  else lastGraphFocus.delete(subjectId)
}

export const onGraphSelect = (name: string) => {
  graphFocusName.value = name
  const id = openedGraphSubjectId.value
  if (id != null) rememberGraphFocus(id, name)
}

export const openGraphPane = (subjectId: number, nodeName?: string) => {
  openedQuizKey.value = null
  openedWriteStepId.value = null
  openedGraphSubjectId.value = subjectId
  const focus = String(nodeName || lastGraphFocus.get(subjectId) || '').trim()
  graphFocusName.value = focus
  void loadPaneGraph(subjectId)
}

export const closeGraphPane = () => {
  openedGraphSubjectId.value = null
}

export const onStudyGraphUpdated = (event: Event) => {
  const id = Number((event as CustomEvent<{ subjectId?: number }>).detail?.subjectId)
  const current = openedGraphSubjectId.value
  if (current == null) return
  void loadPaneGraph(Number.isFinite(id) && id > 0 ? id : current)
}

export const onOpenStudyGraph = (event: Event) => {
  const detail = (event as CustomEvent<{ subjectId?: number; expand?: boolean; nodeName?: string }>).detail
  const id = Number(detail?.subjectId)
  if (!Number.isFinite(id) || id <= 0) return
  openGraphPane(id, detail?.nodeName)
}

export const toggleQuiz = (messageId: string, stepId: string) => {
  const key = quizKeyOf(messageId, stepId)
  if (openedQuizKey.value === key) {
    openedQuizKey.value = null
    return
  }
  openedWriteStepId.value = null
  openedGraphSubjectId.value = null
  openedQuizKey.value = key
}

export const openWrite = (stepId: string) => {
  openedQuizKey.value = null
  openedGraphSubjectId.value = null
  openedWriteStepId.value = openedWriteStepId.value === stepId ? null : stepId
}

export const openedWriteStep = computed(() => {
  for (const message of activeChat.value?.messages || []) {
    const step = message.steps.find((item) => item.id === openedWriteStepId.value)
    if (step) return step
  }
  return null
})

export type AgentPane = 'browser' | 'quiz' | 'graph' | 'write'
const rememberedPanes = ref<Record<string, { quiz?: string; write?: string; graph?: number }>>({})
const rememberedPane = computed(() => rememberedPanes.value[activeChat.value?.id || ''] || {})
export const availableQuizKey = computed(() => {
  const key = rememberedPane.value.quiz
  if (!key) return latestQuizKey.value
  if (homeworkForKey(key)) return key
  const [messageId, stepId] = key.split('\t')
  const message = activeChat.value?.messages.find(item => item.id === messageId)
  if (!message || !stepId) return latestQuizKey.value
  if (campusPreview(message, stepId)) return key
  const exists = stepId.endsWith('-md')
    ? fallbackQuizCards(message).length
    : message.steps.some(step => step.id === stepId && isQuizStep(step))
  return exists ? key : latestQuizKey.value
})
export const availableWriteStepId = computed(() => {
  const steps = (activeChat.value?.messages || []).flatMap(message => message.steps || [])
    .filter(step => step.name === 'save_questions' && step.preview?.length)
  return steps.find(step => step.id === rememberedPane.value.write)?.id || steps.at(-1)?.id || null
})
export const availableGraphSubjectId = computed(() => rememberedPane.value.graph ?? activeChat.value?.studySubjectId ?? null)
export const browserPaneVisible = ref(false)
export const selectedAgentPane = computed<AgentPane | null>(() =>
  paneQuiz.value ? 'quiz'
    : openedWriteStep.value ? 'write'
    : paneGraphView.value ? 'graph'
    : browserPaneVisible.value ? 'browser' : null,
)

export const selectAgentPane = (pane: AgentPane) => {
  if (pane === selectedAgentPane.value) {
    if (pane === 'browser') browserPaneVisible.value = false
    return
  }
  if (pane === 'quiz' && !availableQuizKey.value) return
  if (pane === 'write' && !availableWriteStepId.value) return
  if (pane === 'graph') {
    if (availableGraphSubjectId.value != null) openGraphPane(availableGraphSubjectId.value)
    return
  }
  if (pane === 'browser') browserPaneVisible.value = true
  const quiz = pane === 'quiz' ? availableQuizKey.value : null
  const write = pane === 'write' ? availableWriteStepId.value : null
  openedGraphSubjectId.value = null
  openedQuizKey.value = quiz
  openedWriteStepId.value = write
}

export const revealBrowserPane = () => {
  if (selectedAgentPane.value !== 'browser') selectAgentPane('browser')
}

export const bindAgentChatPanes = () => {
  let resettingPanes = false
  watch(authRevision, () => {
    if (openedQuizKey.value?.split('\t')[1]?.startsWith('campus-paper:')) openedQuizKey.value = null
  }, { flush: 'sync' })
  watch(openedQuizKey, () => { quizFocus.value = null }, { flush: 'sync' })
  // Remember each conversation's selected content when its panel is hidden.
  watch(() => activeChat.value?.id, () => {
    resettingPanes = true
    openedQuizKey.value = null
    openedWriteStepId.value = null
    openedGraphSubjectId.value = null
    resettingPanes = false
  }, { flush: 'sync' })
  watch([openedQuizKey, openedWriteStepId, openedGraphSubjectId], ([quiz, write, graph]) => {
    const id = activeChat.value?.id
    if (!id || resettingPanes) return
    const previous = rememberedPanes.value[id] || {}
    rememberedPanes.value[id] = {
      ...previous,
      ...(quiz ? { quiz } : {}),
      ...(write ? { write } : {}),
      ...(graph != null ? { graph } : {}),
    }
  }, { flush: 'sync' })

  watch(
    () => activeChat.value?.messages.map((message) => `${message.id}:${message.status}:${message.content.length}`).join('|'),
    () => {
      for (const message of activeChat.value?.messages || []) {
        void hydrateMessageQuiz(message)
      }
    },
    { immediate: true },
  )

  watch(latestQuizKey, (key) => {
    if (!key) {
      openedQuizKey.value = null
      return
    }
    openedWriteStepId.value = null
    openedGraphSubjectId.value = null
    openedQuizKey.value = key
  }, { immediate: true })

  watch(
    () => {
      const stream = studyGraphStream.value
      return stream ? `${stream.streaming ? 1 : 0}:${stream.subjectId ?? ''}` : ''
    },
    (curr, prev) => {
      const stream = studyGraphStream.value
      if (!stream?.subjectId) return
      const started = curr.startsWith('1:') && !String(prev || '').startsWith('1:')
      if (started) {
        openGraphPane(stream.subjectId)
        return
      }
      if (openedGraphSubjectId.value === stream.subjectId) void loadPaneGraph(stream.subjectId)
    },
  )
}

export const finishOpenGraphStream = () => {
  const id = openedGraphSubjectId.value ?? activeChat.value?.studySubjectId
  finishStudyGraphStream(id == null ? undefined : id)
}
