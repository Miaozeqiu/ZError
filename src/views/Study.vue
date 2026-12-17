<template>
  <div class="study-page workspace-panel">
    <Transition name="shelf">
      <StudyBookshelf
        v-show="!selected"
        :subjects="subjects"
        :loading="loading"
        :opened-id="selectedId"
        :recent-id="recentId"
        @open="openBook"
        @create="startCreate"
        @menu="openSubjectMenu"
      />
    </Transition>
    <template v-if="selected">
      <header class="study-toolbar">
        <button type="button" aria-label="返回书架" title="返回书架" @click="selectedId = null">
          <Icon icon="lucide:chevron-left" width="16" /><span class="crumb">书架</span>
        </button>
        <SettingsSelect
          id="study-subject"
          class="subject-picker"
          label="切换科目"
          :model-value="String(selected.id)"
          :options="subjectOptions"
          :menu-min-width="272"
          @update:model-value="selectedId = Number($event)"
          @contextmenu.prevent="openSubjectMenu($event, selected)"
        />
        <span class="subject-count">{{ selected.node_count || 0 }} 个知识点</span>
        <button class="subject-actions" type="button" title="科目操作" aria-label="科目操作" @click="openSubjectMenu($event, selected)">
          <Icon icon="lucide:ellipsis" width="17" />
        </button>
        <button type="button" title="新建科目" aria-label="新建科目" @click="startCreate">
          <Icon icon="lucide:plus" width="16" />
        </button>
        <SegmentedControl v-model="viewMode" class="mode-switch" label="课程视图" :options="viewModes">
          <template #icon="{ option }">
            <Icon :icon="viewIcons[option.value]" width="16" height="16" aria-hidden="true" />
          </template>
        </SegmentedControl>
      </header>
      <StudyContent :key="selected.id">
        <StudyOutline :graph="graph" :active="activeNode" :empty-text="emptyText" @select="selectByName" />
        <section v-if="showGraph" class="study-graph">
          <StudyMermaidGraph
            ref="graphView"
            :graph="graph"
            :streaming="streaming"
            :selected-name="activeNode?.name"
            :empty-text="emptyText"
            @select="selectByName"
          />
          <button class="draw-action" type="button" @click="askAgent">
            <Icon icon="lucide:sparkles" width="15" />让 Agent 绘制
          </button>
        </section>
        <section v-show="!showGraph" class="study-review">
          <StudyOverview
            :graph="graph"
            :node="activeNode"
            :subject="selected"
            :activities="timeline"
            :practice="practice"
          />
          <div class="review-tabs">
            <button
              v-for="(label, pane) in panes"
              :key="pane"
              type="button"
              :aria-pressed="rightPane === pane"
              @click="rightPane = pane"
            >{{ label }}</button>
          </div>
          <StudyTimeline
            v-if="rightPane === 'timeline'"
            ref="timelineView"
            :sessions="sessions"
            :selected-day="selectedDay"
          />
          <StudyQuestionBank
            v-show="rightPane === 'bank'"
            :subject-id="selectedId"
            :node="activeNode"
            :open-question-id="openQuestionId"
            @scope-ids="setScopeIds"
            @select-knowledge="onSelectKnowledge"
            @opened="openQuestionId = null"
          />
          <StudyData
            v-if="rightPane === 'data'"
            :node="activeNode || graph"
            :practice="practice"
            :subject-id="selected.id"
            :sessions="sessions"
            :selected-day="selectedDay"
            @select-day="showDay"
          />
        </section>
      </StudyContent>
    </template>
  </div>
  <UnifiedContextMenu
    :visible="subjectMenu.visible"
    :x="subjectMenu.x"
    :y="subjectMenu.y"
    :menu-items="subjectMenuItems"
    exclusive-key="study-subject-menu"
    @item-click="onSubjectMenuClick"
    @close="closeSubjectMenu"
  />
  <CreateFormDialog
    :visible="creating"
    title="新建科目"
    :fields="createFields"
    @close="creating = false"
    @submit="confirmCreate"
  />
</template>

<script setup lang="ts">
import { useWorkspaceEvent } from '../composables/useWorkspaceEvent'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import StudyBookshelf from '../components/study/StudyBookshelf.vue'
import StudyContent from '../components/study/StudyContent.vue'
import StudyOutline from '../components/study/StudyOutline.vue'
import StudyOverview from '../components/study/StudyOverview.vue'
import { classifyQuestionStats, studySessions, type StudyPracticeOverview } from '../utils/study/studyDataStats'
import '../utils/ui/agentIcons'
import StudyData from '../components/study/StudyData.vue'
import StudyMermaidGraph from '../components/study/StudyMermaidGraph.vue'
import StudyQuestionBank from '../components/study/StudyQuestionBank.vue'
import StudyTimeline from '../components/study/StudyTimeline.vue'
import SegmentedControl from '../components/ui/SegmentedControl.vue'
import SettingsSelect from '../components/ui/SettingsSelect.vue'
import CreateFormDialog, { type CreateFormField } from '../components/ui/CreateFormDialog.vue'
import UnifiedContextMenu, { type MenuItem } from '../components/ui/UnifiedContextMenu.vue'
import { databaseService, type QuestionKnowledgeLink, type StudyActivity, type StudySubject, type StudyTimelineSummary } from '../services/app/database'
import { draftStudyGraphChat, isChatBusy, startStudySubjectChat } from '../services/agent/chat'
import { backfillClosedStudySessions } from '../services/study/timelineSummary'
import { studyGraphStream } from '../services/study/graphStream'
import {
  flattenGraph,
  graphFromPayload,
  type StudyGraphNode,
} from '../utils/study/studyGraph'

const STORAGE_KEY = 'zerror-study-subject'

const loading = ref(true)
const creating = ref(false)
const createFields: CreateFormField[] = [
  { key: 'name', label: '科目名称', placeholder: '例如 劳动经济学', required: true },
]
const subjects = ref<StudySubject[]>([])
const selectedId = ref<number | null>(null)
const recentId = ref(Number(localStorage.getItem(STORAGE_KEY)) || null)
const graph = ref<StudyGraphNode | null>(null)
const activeNode = ref<StudyGraphNode | null>(null)
const viewModes = [
  { value: 'overview', label: '概览' },
  { value: 'graph', label: '图谱' },
] as const
const viewIcons = { overview: 'lucide:panels-top-left', graph: 'lucide:orbit' }
const viewMode = ref<(typeof viewModes)[number]['value']>('overview')
const showGraph = computed(() => viewMode.value === 'graph')
const panes = { timeline: '时间线', bank: '题库', data: '数据' }
const rightPane = ref<keyof typeof panes>('bank')
const selectedDay = ref('')
const timelineView = ref<InstanceType<typeof StudyTimeline> | null>(null)
const openQuestionId = ref<number | null>(null)
const timeline = ref<StudyActivity[]>([])
const timelineSummaries = ref<StudyTimelineSummary[]>([])
const lastFocusBySubject = new Map<number, { name: string; id?: string }>()
const graphView = ref<{ focusByName: (name: string, instant?: boolean) => boolean } | null>(null)
const subjectMenu = ref({ visible: false, x: 0, y: 0, subject: null as StudySubject | null })
const subjectMenuItems: MenuItem[] = [
  { id: 'start', label: '开始学习', action: 'start' },
  { id: 'divider', type: 'divider' },
  { id: 'delete', label: '删除科目', action: 'delete', danger: true },
]

const selected = computed(() => subjects.value.find((item) => item.id === selectedId.value) || null)
const subjectOptions = computed(() => subjects.value.map(subject => ({
  value: String(subject.id),
  label: subject.name,
  description: `${subject.node_count || 0} 个知识点`,
})))
const streaming = computed(() => {
  const stream = studyGraphStream.value
  return Boolean(
    stream?.streaming
    && isChatBusy.value
    && (stream.subjectId == null || stream.subjectId === selectedId.value),
  )
})
const sessions = computed(() => studySessions(timelineSummaries.value))

// The bank supplies the complete scope before pagination or search.
const practice = ref<StudyPracticeOverview | null>(null)
let scopeIds: number[] | null = null
let practiceRequest = 0
const refreshPractice = async () => {
  const request = ++practiceRequest
  const ids = scopeIds
  if (!ids) return
  try {
    const items = ids.length ? await databaseService.getQuestionPracticeStats(ids) : []
    if (request === practiceRequest) practice.value = { total: ids.length, ...classifyQuestionStats(items) }
  } catch {
    if (request === practiceRequest) practice.value = null
  }
}

const setScopeIds = (ids: number[] | null) => {
  scopeIds = ids
  practice.value = null
  void refreshPractice()
}

const showDay = async (day: string) => {
  selectedDay.value = day
  rightPane.value = 'timeline'
  await nextTick()
  timelineView.value?.jumpToDay(day)
}

const loadTimeline = async (id: number | null) => {
  if (id == null) {
    timeline.value = []
    timelineSummaries.value = []
    return
  }
  try {
    const [items, summaries] = await Promise.all([
      databaseService.listStudyActivity(id, 2000),
      databaseService.listStudyTimelineSummaries(id, 120),
    ])
    if (id !== selectedId.value) return
    timeline.value = items
    timelineSummaries.value = summaries
    backfillClosedStudySessions({
      subjectId: id,
      subjectName: selected.value?.name,
    })
  } catch {
    if (id !== selectedId.value) return
    timeline.value = []
    timelineSummaries.value = []
  }
}

const emptyText = computed(() => {
  if (streaming.value) return 'Agent 正在绘制知识图谱'
  if (!selected.value) return '新建一个科目，或让 Agent 创建知识图谱'
  if (!graph.value?.children.length) {
    return showGraph.value ? '这个科目还没有图谱，点右上角让 Agent 绘制' : '暂无章节，切换到「图谱」可让 Agent 绘制'
  }
  return ''
})

const openSubjectMenu = (event: MouseEvent, subject: StudySubject) => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const context = event.type === 'contextmenu'
  subjectMenu.value = { visible: true, x: context ? event.clientX : rect.left, y: context ? event.clientY : rect.bottom, subject }
}

const closeSubjectMenu = () => {
  subjectMenu.value = { ...subjectMenu.value, visible: false, subject: null }
}

const onSubjectMenuClick = async (item: MenuItem) => {
  const subject = subjectMenu.value.subject
  closeSubjectMenu()
  if (!subject) return
  if (item.action === 'start') {
    void startStudySubjectChat({ subjectId: subject.id, subjectName: subject.name })
    return
  }
  if (item.action === 'delete') await removeSubject(subject.id)
}

const loadGraph = async (id: number | null) => {
  if (id == null) {
    graph.value = null
    return
  }
  try {
    const payload = await databaseService.getStudyGraph(id)
    if (id !== selectedId.value) return
    graph.value = payload.nodes.length ? graphFromPayload(payload) : null
    const last = lastFocusBySubject.get(id)
    if (last) selectByName(last.name, last.id)
  } catch {
    if (id === selectedId.value) {
      graph.value = null
      activeNode.value = null
    }
  }
}

let subjectRequest = 0
const load = async () => {
  const request = ++subjectRequest
  loading.value = true
  try {
    const items = await databaseService.listStudySubjects()
    if (request !== subjectRequest) return
    subjects.value = items
    if (!selected.value) selectedId.value = null
  } finally {
    if (request === subjectRequest) loading.value = false
  }
}

const openBook = (id: number) => {
  viewMode.value = 'overview'
  rightPane.value = 'bank'
  selectedId.value = id
}

const startCreate = () => {
  creating.value = true
}

const confirmCreate = async (values: Record<string, string>) => {
  const name = String(values.name || '').trim()
  if (!name) return
  const subject = await databaseService.createStudySubject(name)
  creating.value = false
  await load()
  openBook(subject.id)
}

const removeSubject = async (id: number) => {
  if (!confirm('删除这个学习科目和它的知识图谱？')) return
  await databaseService.deleteStudySubject(id)
  lastFocusBySubject.delete(id)
  if (recentId.value === id) recentId.value = null
  if (Number(localStorage.getItem(STORAGE_KEY)) === id) localStorage.removeItem(STORAGE_KEY)
  if (selectedId.value === id) selectedId.value = null
  await load()
}

const focusGraph = (name: string) => {
  void nextTick(() => {
    graphView.value?.focusByName(name)
  })
}

const selectByName = (name: string, graphId?: string) => {
  const id = selectedId.value
  if (!name || (graphId && graphId === graph.value?.id)) {
    activeNode.value = null
    if (id != null) lastFocusBySubject.delete(id)
    return
  }
  const nodeId = Number(String(graphId || '').replace(/^node:/, ''))
  const nodes = graph.value ? flattenGraph(graph.value).nodes : []
  const found = (nodeId > 0 ? nodes.find((item) => item.nodeId === nodeId) : null)
    || nodes.find((item) => item.name === name)
    || null
  activeNode.value = found
  if (id != null) lastFocusBySubject.set(id, { name, id: found?.id ?? graphId })
  if (found && showGraph.value) focusGraph(found.name)
}

const onSelectKnowledge = (link: QuestionKnowledgeLink) => {
  const subjectId = Number(link.subject_id)
  const nodeName = String(link.node_name || '').trim()
  if (subjectId > 0 && subjectId !== selectedId.value) {
    if (nodeName) lastFocusBySubject.set(subjectId, { name: nodeName, id: `node:${link.node_id}` })
    selectedId.value = subjectId
    return
  }
  selectByName(nodeName, link.node_id ? `node:${link.node_id}` : undefined)
  openBankQuestion(link.question_id)
}

const openBankQuestion = (id: number) => {
  openQuestionId.value = id
  rightPane.value = 'bank'
}

const askAgent = () => {
  const subject = selected.value
  if (subject) draftStudyGraphChat({ subjectId: subject.id, subjectName: subject.name })
}

watch(selectedId, (id) => {
  if (id != null) {
    recentId.value = id
    localStorage.setItem(STORAGE_KEY, String(id))
  }
  activeNode.value = null
  setScopeIds(null)
  graph.value = null
  selectedDay.value = ''
  openQuestionId.value = null
  timeline.value = []
  timelineSummaries.value = []
  void loadGraph(id)
  void loadTimeline(id)
})

const onGraphUpdated = async () => {
  const id = selectedId.value
  await load()
  if (id && id === selectedId.value) await Promise.all([loadGraph(id), loadTimeline(id)])
}

const onOpenStudyGraph = (event: Event) => {
  const detail = (event as CustomEvent<{ subjectId?: number; nodeName?: string; nodeId?: number }>).detail
  const id = Number(detail?.subjectId)
  if (!Number.isFinite(id) || id <= 0) return
  const nodeName = String(detail?.nodeName || '').trim()
  if (!loading.value && !subjects.value.some(item => item.id === id)) void load()
  viewMode.value = 'graph'
  if (nodeName) lastFocusBySubject.set(id, { name: nodeName, id: detail.nodeId ? `node:${detail.nodeId}` : undefined })
  if (id === selectedId.value) {
    selectByName(nodeName, detail?.nodeId ? `node:${detail.nodeId}` : undefined)
    return
  }
  selectedId.value = id
}

const onActivityUpdated = (event: Event) => {
  const id = Number((event as CustomEvent<{ subjectId?: number }>).detail?.subjectId)
  if (!selectedId.value) return void load()
  if (Number.isFinite(id) && id > 0 && id !== selectedId.value) return
  void refreshPractice()
  void loadTimeline(selectedId.value)
}

onMounted(() => {
  void load()
  window.addEventListener('study-graph-updated', onGraphUpdated)
  window.addEventListener('study-activity-updated', onActivityUpdated)
})

onUnmounted(() => {
  window.removeEventListener('study-graph-updated', onGraphUpdated)
  window.removeEventListener('study-activity-updated', onActivityUpdated)
})
useWorkspaceEvent('study', 'open-study-graph', onOpenStudyGraph)
</script>

<style scoped>
.study-page {
  --study-wrong: #c44944;
  --study-line: color-mix(in srgb, var(--border-primary) 46%, transparent);
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  container: study / inline-size;
  color: var(--text-primary);
}

[data-theme="dark"] .study-page { --study-wrong: #ff8981; }

.study-toolbar, .review-tabs, button {
  display: flex;
  align-items: center;
  gap: 6px;
}

.study-toolbar, .review-tabs {
  flex-shrink: 0;
  padding: 0 24px;
  height: 62px;
  color: var(--text-tertiary);
  font-size: 14px;
}

button {
  border: none;
  background: transparent;
  padding: 7px;
  border-radius: 7px;
  color: inherit;
  font-size: 13px;
  line-height: 18px;
  white-space: nowrap;
}

button:hover, .subject-picker :deep(.select-trigger:is(:hover, .open)) {
  background: var(--hover-bg);
}

button:focus-visible {
  outline: 2px solid var(--border-focus);
}

.subject-picker {
  min-width: 0;
  font-size: 18px;
  font-weight: 600;
}

.subject-picker :deep(.select-trigger) {
  min-height: 32px;
  padding: 3px 6px;
  border: none;
  background: transparent;
  font: inherit;
  color: var(--text-primary);
  border-radius: 6px;
}

.subject-picker :deep(.select-trigger span) {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}

.subject-count {
  font-size: 12px;
  white-space: nowrap;
  margin-right: 4px;
}

.mode-switch {
  margin-left: auto;
  --segmented-radius: 999px;
  --segmented-background: var(--nav-item-bg-active);
  --segmented-font-size: 13px;
  --segmented-option-height: 28px;
  --segmented-option-padding: 0 14px;
}

.study-graph {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}

.draw-action {
  position: absolute;
  top: 16px;
  right: 24px;
  padding: 7px 12px;
  color: var(--text-primary);
  background: linear-gradient(var(--nav-item-bg-active) 0 0), var(--bg-secondary);
}

.study-review {
  --review-gutter: clamp(20px, 3cqi, 32px);
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  container: review / inline-size;
}

.review-tabs { padding: 0 var(--review-gutter); height: 46px; gap: 3px; }
.review-tabs button { padding: 7px 12px; }

.review-tabs button[aria-pressed=true] {
  color: var(--text-primary);
  font-weight: 600;
  background: var(--nav-item-bg-active);
}

@container study (max-width: 950px) {
  .study-toolbar { height: 50px; padding: 0 14px; }
  .draw-action { top: 12px; right: 14px; }
  .subject-count { display: none; }
}

@container study (max-width: 680px) {
  .crumb { display: none; }
  .study-toolbar { padding: 0 8px; gap: 2px; }
  .draw-action { right: 8px; }
  .mode-switch { --segmented-option-padding: 0 8px; }
  .subject-picker { font-size: 15px; }
}
</style>
