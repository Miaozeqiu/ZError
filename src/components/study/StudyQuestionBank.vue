<template>
  <section class="study-qbank" :class="{ 'show-detail': detailOpen && selected }">
    <StudyQuestionList
      v-model:query="query"
      :key="subjectId"
      :node-id="nodeId"
      :selected-id="selected?.id"
      :empty-text="emptyText"
      :rows="rows"
      :total="total"
      :offset="offset"
      :loading="loading"
      :direct-ids="directIds"
      :practice-marks="practiceMarks"
      @open-detail="openDetail"
      @go-to="goTo($event, false)"
      @link="link"
      @unlink="unlink"
    />
    <StudyQuestionDetail
      v-if="selected"
      :key="selected.id"
      :selected="selected"
      :content-parts="contentParts"
      :option-rows="optionRows"
      :options-parts="optionsParts"
      :answer-has-media="answerHasMedia"
      :answer-parts="answerParts"
      :answer-text="answerText"
      :knowledge-links="knowledgeLinks"
      :practice-groups="practiceGroups"
      :image-src-map="imageSrcMap"
      :black-only-map="blackOnlyMap"
      @open-knowledge="emit('select-knowledge', $event)"
    >
      <div class="pager">
        <button type="button" class="back" @click="detailOpen = false">返回列表</button>
        <button type="button" aria-label="上一题" :disabled="loading || position <= 0" @click="goTo(position - 1)">
          <Icon icon="lucide:chevron-left" width="16" />
        </button>
        <span>{{ position + 1 }} / {{ total }}</span>
        <button type="button" aria-label="下一题" :disabled="loading || position >= total - 1" @click="goTo(position + 1)">
          <Icon icon="lucide:chevron-right" width="16" />
        </button>
      </div>
    </StudyQuestionDetail>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { databaseService, type AIResponse, type PracticeRecord, type QuestionKnowledgeLink } from '../../services/app/database'
import { notifyQuestionKnowledgeUpdated } from '../../services/study/questionKnowledge'
import {
  fetchQuestionImageBase64,
  shouldInvertTransparentDarkImage,
  splitQuestionImageParts,
  type QuestionImagePart,
} from '../../utils/question/questionImage'
import { parseOptions, quizKind, resolveAnswerKeys } from '../../utils/question/quizPractice'
import type { StudyGraphNode } from '../../utils/study/studyGraph'
import StudyQuestionDetail from './StudyQuestionDetail.vue'
import StudyQuestionList, { type PracticeMark } from './StudyQuestionList.vue'

const props = defineProps<{
  subjectId?: number | null
  node?: StudyGraphNode | null
  openQuestionId?: number | null
}>()

const emit = defineEmits<{
  'select-knowledge': [link: QuestionKnowledgeLink]
  'scope-ids': [ids: number[] | null]
  opened: []
}>()

const query = ref('')
const linked = ref<AIResponse[]>([])
const hits = ref<AIResponse[]>([])
const selectedId = ref<number>()
const detailOpen = ref(false)
const loading = ref(false)
const topics = ref(new Map<number, string>())
const knowledgeLinks = ref<QuestionKnowledgeLink[]>([])
const imageSrcMap = ref<Record<string, string>>({})
const blackOnlyMap = ref<Record<string, boolean>>({})
const directIds = ref<Set<number>>(new Set())
const practiceMarks = ref<Record<number, PracticeMark[]>>({})
const practiceHistory = ref<PracticeRecord[]>([])
const pageSize = 80
const questionIds = ref<number[]>([])
const linkedIds = computed(() => new Set(questionIds.value))
const pageStart = ref(0)
const offset = computed(() => query.value.trim() ? 0 : pageStart.value)
const total = computed(() => query.value.trim() ? hits.value.length : questionIds.value.length)

const emptyMarks = (): PracticeMark[] => ['empty', 'empty', 'empty', 'empty', 'empty']

const padMarks = (results: boolean[]): PracticeMark[] => {
  const recent = results.slice(-5)
  const marks = emptyMarks()
  recent.forEach((ok, index) => {
    marks[5 - recent.length + index] = ok ? 'ok' : 'bad'
  })
  return marks
}

const pad2 = (value: number) => String(value).padStart(2, '0')

const parseStamp = (value?: string) => {
  const raw = String(value || '').trim()
  if (!raw) return 0
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : Date.parse(`${normalized}Z`) || 0
}

const dayKey = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

const dayLabel = (stamp: number) => {
  if (!stamp) return '未知时间'
  const date = new Date(stamp)
  const today = new Date()
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const diff = Math.round((start(today) - start(date)) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  if (date.getFullYear() === today.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

const clock = (stamp: number) => {
  if (!stamp) return '--:--'
  const date = new Date(stamp)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

const practiceGroups = computed(() => {
  const groups: Array<{
    key: string
    label: string
    items: Array<{
      id: number
      kind: 'ok' | 'bad' | 'note'
      flag: string
      answer: string
      note: string
      time: string
    }>
  }> = []
  const index = new Map<string, typeof groups[number]>()
  for (const record of practiceHistory.value) {
    const stamp = parseStamp(record.create_time)
    const key = stamp ? dayKey(new Date(stamp)) : 'unknown'
    let group = index.get(key)
    if (!group) {
      group = { key, label: dayLabel(stamp), items: [] }
      index.set(key, group)
      groups.push(group)
    }
    const answer = String(record.user_answer || '').trim()
    const note = String(record.note || '').trim()
    const kind = answer ? (record.is_correct ? 'ok' : 'bad') : 'note'
    group.items.push({
      id: record.id,
      kind,
      flag: kind === 'ok' ? '答对' : kind === 'bad' ? '答错' : '备注',
      answer,
      note,
      time: clock(stamp),
    })
  }
  return groups
})

const loadPractice = async (id?: number) => {
  if (!id) {
    practiceHistory.value = []
    return
  }
  try {
    const records = await databaseService.getPracticeHistory(id, 50)
    if (selected.value?.id === id) practiceHistory.value = records
  } catch {
    if (selected.value?.id === id) practiceHistory.value = []
  }
}

let marksRequest = 0
const loadMarks = async (ids: number[]) => {
  const request = ++marksRequest
  const unique = [...new Set(ids.filter((id) => id > 0))]
  if (!unique.length) {
    practiceMarks.value = {}
    return
  }
  try {
    const items = await databaseService.getRecentPracticeMarks(unique, 5)
    const next: Record<number, PracticeMark[]> = {}
    for (const id of unique) next[id] = emptyMarks()
    for (const item of items) next[item.question_id] = padMarks(item.results || [])
    if (request === marksRequest) practiceMarks.value = next
  } catch {
    if (request === marksRequest) practiceMarks.value = Object.fromEntries(unique.map((id) => [id, emptyMarks()]))
  }
}
const nodeId = computed(() => props.node?.nodeId || 0)

const emptyText = computed(() => {
  if (loading.value) return '加载中…'
  if (query.value.trim()) return '没有找到题目'
  if (props.node?.nodeId) return props.node.children?.length
    ? '这个知识点及其子节点还没有关联题目'
    : '这个知识点还没有关联题目'
  return '还没有题目关联到这个科目'
})

const rows = computed(() => {
  const needle = query.value.trim()
  const source = needle ? hits.value : linked.value
  return source.map((item) => ({ ...item, topic: topics.value.get(item.id), linked: linkedIds.value.has(item.id) }))
})

const index = computed(() => Math.max(0, rows.value.findIndex(item => item.id === selectedId.value)))
const selected = computed(() => rows.value[index.value])
const position = computed(() => offset.value + index.value)

const openDetail = (question: AIResponse) => {
  selectedId.value = question.id
  detailOpen.value = true
}

const contentParts = computed(() => splitQuestionImageParts(selected.value?.question || ''))
const optionsParts = computed(() => splitQuestionImageParts(selected.value?.options || ''))
const answerParts = computed(() => splitQuestionImageParts(selected.value?.answer || ''))

const optionRows = computed(() => {
  const question = selected.value
  if (!question) return []
  const keys = new Set(resolveAnswerKeys(question.answer, question.options, question.question_type))
  const parsed = parseOptions(question.options)
  if (parsed.length) {
    return parsed.map((option, index) => ({
      id: `${option.key || 'opt'}-${index}`,
      key: option.key,
      parts: splitQuestionImageParts(option.text),
      correct: Boolean(option.key && keys.has(option.key)),
    }))
  }
  if (quizKind(question.question_type, question.options) !== 'judgement') return []
  return [
    { id: 'yes', key: '对', parts: [{ type: 'text' as const, text: '正确' }], correct: keys.has('对') },
    { id: 'no', key: '错', parts: [{ type: 'text' as const, text: '错误' }], correct: keys.has('错') },
  ]
})

const answerKeys = computed(() => {
  const question = selected.value
  if (!question) return []
  return resolveAnswerKeys(question.answer, question.options, question.question_type)
})

const answerHasMedia = computed(() => answerParts.value.some((part) => part.type === 'image'))

const answerText = computed(() => {
  if (answerKeys.value.length) return answerKeys.value.join('、')
  return String(selected.value?.answer || '').replace(/###/g, '、').trim()
})

const loadImages = async (parts: QuestionImagePart[]) => {
  const id = selected.value?.id
  const urls = parts.filter((part) => part.type === 'image').map((part) => part.url as string)
  for (const url of urls) {
    if (imageSrcMap.value[url]) continue
    try {
      const src = await fetchQuestionImageBase64(url)
      if (id !== selected.value?.id) return
      imageSrcMap.value = { ...imageSrcMap.value, [url]: src }
      const invert = await shouldInvertTransparentDarkImage(src)
      if (id !== selected.value?.id) return
      if (invert) blackOnlyMap.value = { ...blackOnlyMap.value, [url]: true }
    } catch {
      /* ignore */
    }
  }
}

let linkedRequest = 0
const goTo = (target: number, showDetail = true) => {
  const item = rows.value[target - offset.value]
  if (item) return openDetail(item)
  const id = questionIds.value[target]
  if (id) void loadLinked(id, showDetail)
}

const listQuestionIds = async (node: number, subject: number) => {
  if (node) return databaseService.listNodeQuestions(node)
  return subject ? databaseService.listSubjectQuestions(subject) : []
}

const loadLinked = async (target?: number, showDetail = false) => {
  const request = ++linkedRequest
  const subjectId = Number(props.subjectId)
  const id = nodeId.value
  loading.value = true
  try {
    const ids = target ? questionIds.value : await listQuestionIds(id, subjectId)
    if (request !== linkedRequest) return
    if (!target) emit('scope-ids', ids)
    const requested = props.openQuestionId || target
    const focus = requested || selectedId.value
    const start = Math.floor(Math.max(0, focus ? ids.indexOf(focus) : 0) / pageSize) * pageSize
    const page = ids.slice(start, start + pageSize)
    const [items, links] = page.length
      ? await Promise.all([databaseService.getQuestionsByIds(page), databaseService.listQuestionKnowledge(page).catch(() => [])])
      : [[], []]
    if (request !== linkedRequest) return
    const byId = new Map(items.map(item => [item.id, item]))
    questionIds.value = ids
    pageStart.value = start
    linked.value = page.map(key => byId.get(key)).filter((item): item is AIResponse => !!item)
    topics.value = new Map(links.filter(link => link.subject_id === subjectId).map(link => [link.question_id, link.node_name]))
    directIds.value = new Set(links.filter(link => link.node_id === id).map(link => link.question_id))
    if (requested) {
      selectedId.value = requested
      detailOpen.value = showDetail || !!props.openQuestionId
    }
  } catch {
    if (request !== linkedRequest) return
    questionIds.value = []
    pageStart.value = 0
    linked.value = []
    directIds.value.clear()
    topics.value.clear()
  } finally {
    if (request === linkedRequest) {
      loading.value = false
      if (props.openQuestionId) emit('opened')
    }
  }
}

watch(() => query.value.trim(), (term, _, onCleanup) => {
  hits.value = []
  detailOpen.value = false
  if (!term) return
  let cancelled = false
  const timer = window.setTimeout(async () => {
    const results = await databaseService.searchQuestionsByTitle(term).catch(() => [])
    if (!cancelled) hits.value = results.slice(0, 30)
  }, 220)
  onCleanup(() => {
    cancelled = true
    window.clearTimeout(timer)
  })
})

const link = async (questionId: number) => {
  if (!nodeId.value) return
  await databaseService.linkQuestionsToNode([questionId], nodeId.value)
  notifyQuestionKnowledgeUpdated({ subjectId: Number(props.subjectId) || undefined, nodeId: nodeId.value, questionId })
}

const unlink = async (questionId: number) => {
  if (!nodeId.value) return
  await databaseService.unlinkQuestionKnowledge(questionId, nodeId.value)
  notifyQuestionKnowledgeUpdated({ subjectId: Number(props.subjectId) || undefined, nodeId: nodeId.value, questionId })
}

const loadKnowledge = async (id?: number) => {
  if (!id) {
    knowledgeLinks.value = []
    return
  }
  try {
    const links = await databaseService.listQuestionKnowledge([id])
    if (selected.value?.id === id) knowledgeLinks.value = links
  } catch {
    if (selected.value?.id === id) knowledgeLinks.value = []
  }
}

watch([() => props.subjectId, nodeId, () => props.openQuestionId], ([subject, node, requested], [previousSubject, previousNode]) => {
  if (!requested && subject === previousSubject && node === previousNode) return
  emit('scope-ids', null)
  query.value = ''
  selectedId.value = undefined
  detailOpen.value = false
  questionIds.value = []
  pageStart.value = 0
  linked.value = []
  void loadLinked()
}, { immediate: true })

watch(rows, items => { void loadMarks(items.map(item => item.id)) })

watch(() => selected.value?.id, (id) => {
  knowledgeLinks.value = []
  practiceHistory.value = []
  imageSrcMap.value = {}
  blackOnlyMap.value = {}
  void loadKnowledge(id)
  void loadPractice(id)
  void loadImages([...contentParts.value, ...optionsParts.value, ...answerParts.value])
})

const onActivityUpdated = () => {
  void loadMarks(rows.value.map((item) => item.id))
  if (selected.value?.id) void loadPractice(selected.value.id)
}

const refreshLinks = () => {
  void loadLinked()
  void loadKnowledge(selected.value?.id)
}

onMounted(() => {
  window.addEventListener('question-knowledge-updated', refreshLinks)
  window.addEventListener('study-activity-updated', onActivityUpdated)
})

onUnmounted(() => {
  ++linkedRequest
  window.removeEventListener('question-knowledge-updated', refreshLinks)
  window.removeEventListener('study-activity-updated', onActivityUpdated)
})
</script>

<style scoped>
.study-qbank {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}

.pager {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}

.pager button {
  display: flex;
  padding: 6px;
  background: transparent;
  color: inherit;
  font-size: inherit;
  border: 0;
}

.pager button:disabled { opacity: .35; cursor: default; }
.pager button:hover:not(:disabled) { background: var(--hover-bg); }
.pager button:focus-visible { outline: 2px solid var(--border-focus); }
.pager .back { display: none; }

@container review (max-width: 605px) {
  .pager .back { display: flex; }
  .study-qbank.show-detail > :first-child,
  .study-qbank:not(.show-detail) > :nth-child(2) { display: none; }
}
</style>
