<template>
  <section ref="root" class="campus-catalog" :aria-label="title" :aria-busy="loading != null">
    <header>
      <button v-if="nested" ref="backButton" type="button" class="icon-button" aria-label="返回课程列表" @click="back($event.detail === 0)">
        <Icon icon="lucide:chevron-left" width="18" aria-hidden="true" />
      </button>
      <AgentCourseCover v-if="current.course" :image="current.course.image || coverFor(current.course.id)" />
      <span v-else class="catalog-mark" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
          <path d="M2 6.5A2.5 2.5 0 0 1 4.5 4h4a2 2 0 0 1 1.4.6L11.5 6h8A2.5 2.5 0 0 1 22 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5Z" opacity=".5" />
          <rect x="2" y="9" width="20" height="11" rx="2.5" />
        </svg>
      </span>
      <div class="catalog-heading">
        <strong :title="title">{{ title }}</strong>
        <span :title="current.campus">{{ current.campus }}</span>
        <span v-if="total != null"> {{ total }} {{ current.course ? '份试卷' : '门课程' }}</span>
      </div>
      <button v-if="current.items.length || preview" ref="searchButton" class="icon-button" type="button" :disabled="!!preview"
        :aria-label="view.searching ? '关闭搜索' : '搜索' + category" :aria-expanded="view.searching" @click="toggleSearch">
        <Icon :icon="view.searching ? 'lucide:x' : 'lucide:search'" width="16" aria-hidden="true" />
      </button>
    </header>
    <input v-if="view.searching" ref="searchInput" v-model="view.query" type="search" class="catalog-search"
      :placeholder="current.course ? '搜索试卷、平台、年级或编号' : '搜索课程名称或编号'"
      :aria-label="'搜索' + category" @input="filterChanged" @keydown.esc.prevent.stop="toggleSearch" />
    <div v-if="platforms.length > 1 || years.length > 1" class="catalog-filters">
      <label v-if="platforms.length > 1">
        <select v-model="view.platform" aria-label="按平台筛选" @change="filterChanged">
          <option :value="undefined">全部平台</option>
          <option v-for="platform in platforms" :key="platform" :value="platform">{{ platform || '未标注平台' }}</option>
        </select>
        <Icon icon="lucide:chevron-down" width="13" aria-hidden="true" />
      </label>
      <label v-if="years.length > 1">
        <select v-model="view.year" aria-label="按入学年份筛选" @change="filterChanged">
          <option :value="undefined">全部年级</option>
          <option v-for="year in years" :key="year" :value="year">{{ year ? year + ' 级' : '未标注年级' }}</option>
        </select>
        <Icon icon="lucide:chevron-down" width="13" aria-hidden="true" />
      </label>
    </div>
    <div v-if="types.length > 1" class="catalog-types" role="group" aria-label="按类型筛选">
      <button type="button" :aria-pressed="view.type == null" @click="chooseType(undefined)">全部</button>
      <button v-for="kind in types" :key="kind.type" type="button" :aria-pressed="view.type === kind.type"
        :disabled="!kind.count && view.type !== kind.type" @click="chooseType(kind.type)">
        {{ kind.label }} <span>{{ kind.count }}</span>
      </button>
    </div>
    <div v-else-if="summary" class="catalog-summary">{{ summary }}</div>
    <div v-if="preview && error" class="course-error">
      <p class="catalog-error" role="status">{{ error.text }}</p>
      <button type="button" @click="open(preview, $event)">重试</button>
    </div>
    <div v-else-if="preview" class="catalog-skeleton" role="status" aria-label="正在加载试卷">
      <div v-if="preview.folders == null || preview.folders > 1" class="skeleton-filters" aria-hidden="true"></div>
      <div class="catalog-items paper-list" aria-hidden="true">
        <div v-for="index in skeletonRows" :key="index" class="catalog-row">
          <span class="paper-kind"></span>
          <span class="row-copy">
            <span class="item-name"></span>
            <span class="item-note"></span>
          </span>
          <span class="item-count"></span>
          <span class="chat-pane-icon"></span>
        </div>
      </div>
      <footer v-if="total && total > limit" aria-hidden="true"></footer>
    </div>
    <ul v-else-if="visible.length" class="catalog-items" :class="{ 'paper-list': current.course }">
      <li v-for="{ item, type, name, note, icon, questions } in visible" :key="item.id">
        <button type="button" class="catalog-row" :class="{ selected: isOpen(item) }"
          :data-course-id="current.course ? undefined : item.id"
          :aria-expanded="current.course ? isOpen(item) : undefined" :aria-busy="loading === item.id"
          :title="item.name + ' · ' + (current.course ? campusPaperSource(item) : '#' + item.id)" @click="open(item, $event)">
          <AgentCourseCover v-if="!current.course" :image="coverFor(item.id)" />
          <span v-else-if="type && !summary" class="paper-kind">{{ type }}</span>
          <span class="row-copy">
            <span class="item-name">{{ name }}</span>
            <span v-if="note" class="item-note">
              <img v-if="icon" width="13" height="13" :src="icon" alt="" draggable="false" />
              <span>{{ note }}</span>
            </span>
          </span>
          <span v-if="questions != null" class="item-count">{{ questions }} 题</span>
          <Icon v-if="!current.course" icon="lucide:chevron-right" width="16" aria-hidden="true" />
          <ChatPaneIcon v-else side="right" :expanded="isOpen(item)" />
        </button>
        <p v-if="error?.id === item.id" class="catalog-error" role="status">{{ error.text }}</p>
      </li>
    </ul>
    <p v-else class="catalog-empty" role="status">{{ current.items.length ? '没有匹配的' + category : '这门课暂无未归档的试卷' }}</p>
    <footer v-if="filtered.length > limit">
      <span role="status">{{ offset + 1 }}–{{ offset + visible.length }} / {{ filtered.length }} {{ current.course ? '份' : '门' }}</span>
      <button class="icon-button" type="button" aria-label="上一页" :disabled="!offset" @click="turnPage(-1)">
        <Icon icon="lucide:chevron-left" width="16" aria-hidden="true" />
      </button>
      <button class="icon-button" type="button" aria-label="下一页" :disabled="offset + limit >= filtered.length" @click="turnPage(1)">
        <Icon icon="lucide:chevron-right" width="16" aria-hidden="true" />
      </button>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { authRevision } from '../../services/app/auth'
import { getCampusCourse, listFolderQuestions } from '../../services/app/campus'
import { campusFail, loadCampusContext } from '../../services/agent/campusResolve'
import { campusPaperSource, paperLabel, paperTypeCounts } from '../../services/agent/campusPaper'
import { campusQuestionToCard } from '../../services/agent/campusSession'
import { activeChatId } from '../../services/agent/chat'
import { websiteIconByName } from '../../services/agent/websiteIcons'
import { filterCatalog, type CampusCatalog, type CatalogItem } from './campusCatalog'
import { campusPaperStepId, isQuizOpen, openCampusPaper, toggleQuiz } from './useAgentChatPanes'
import { sameCampus, useCampusCovers } from './useCampusCovers'
import AgentCourseCover from './AgentCourseCover.vue'
import ChatPaneIcon from './ChatPaneIcon.vue'

const props = defineProps<{ catalog: CampusCatalog; messageId: string }>()
const root = ref<HTMLElement>()
const coverFor = useCampusCovers(root, () => props.catalog)
const limit = 5
const nested = shallowRef<CampusCatalog & { preview?: CatalogItem }>()
const current = computed(() => nested.value ?? props.catalog)
const preview = computed(() => nested.value?.preview)
const total = computed(() => preview.value ? preview.value.folders || undefined : current.value.items.length)
const skeletonRows = computed(() => Math.max(1, Math.min(preview.value?.folders ?? limit, limit)))
const title = computed(() => current.value.course?.name || '校园题库')
const category = computed(() => current.value.course ? '试卷' : '课程')
const platforms = computed(() => [...new Set(current.value.items.map(item => item.tag_name || ''))])
const years = computed(() => [...new Set(current.value.items.map(item => item.year || 0))].sort((a, b) => b - a))

type View = { page: number; searching: boolean; query: string; platform?: string; year?: number; type?: string }
const newView = (): View => ({ page: 0, searching: false, query: '' })
const view = ref(newView())
const backButton = ref<HTMLButtonElement>()
const searchInput = ref<HTMLInputElement>()
const searchButton = ref<HTMLButtonElement>()
const loading = ref<number>()
const readCounts = ref(new Map<number, number>())
const error = ref<{ id: number; text: string }>()
const matches = computed(() => filterCatalog(current.value.items, view.value.query, view.value.platform, view.value.year))
const allTypes = computed(() => current.value.course ? paperTypeCounts(current.value.items) : [])
const questionCount = (item: CatalogItem) => readCounts.value.get(item.id) ?? item.questions
const summary = computed(() => {
  if (!nested.value || current.value.items.length < 2 || platforms.value.length > 1 || years.value.length > 1 || allTypes.value.length !== 1) return ''
  const label = allTypes.value[0].type || '全部试卷'
  let total = 0
  for (const item of matches.value) {
    const count = questionCount(item)
    if (count == null) return label
    total += count
  }
  return label + ' · 共 ' + total + ' 题'
})
const types = computed(() => {
  if (matches.value.length === current.value.items.length || allTypes.value.length < 2) return allTypes.value
  const counts = new Map(paperTypeCounts(matches.value).map(row => [row.type, row.count]))
  return allTypes.value.map(row => ({ ...row, count: counts.get(row.type) ?? 0 }))
})
const filtered = computed(() => view.value.type == null ? matches.value
  : matches.value.filter(item => paperLabel(item.name).type === view.value.type))
const offset = computed(() => view.value.page * limit)
const visible = computed(() => filtered.value.slice(offset.value, offset.value + limit).map(item => {
  if (!current.value.course) {
    const note = item.folders == null ? '' : item.folders + ' 份试卷'
    return { item, name: item.name, note, type: '', icon: undefined, questions: item.questions }
  }
  const { title, type } = paperLabel(item.name)
  const showId = !item.tag_name || !item.year || current.value.items.some(other => other.id !== item.id
    && other.name === item.name && other.tag_name === item.tag_name && other.year === item.year)
  const note = [campusPaperSource(item, showId), item.archived && '已归档'].filter(Boolean).join(' · ')
  return { item, name: title, type, note, icon: websiteIconByName(item.tag_name), questions: questionCount(item) }
}))
const isOpen = (item: CatalogItem) => Boolean(current.value.course && isQuizOpen(props.messageId, campusPaperStepId(item.id)))

async function toggleSearch() {
  view.value.searching = !view.value.searching
  if (view.value.query) {
    view.value.query = ''
    filterChanged()
  }
  await nextTick()
  const target = view.value.searching ? searchInput.value : searchButton.value
  target?.focus({ preventScroll: true })
}
function filterChanged() {
  reset()
  view.value.page = 0
}
function chooseType(type?: string) {
  view.value.type = type
  filterChanged()
}
function turnPage(direction: -1 | 1) {
  reset()
  view.value.page += direction
}

let previous = newView()
let request: AbortController | undefined
function startRequest() {
  request = new AbortController()
  return request.signal
}
function reset() {
  request?.abort()
  request = undefined
  loading.value = undefined
  error.value = undefined
}
function back(restoreFocus = false) {
  const id = nested.value?.course?.id
  reset()
  nested.value = undefined
  view.value = previous
  if (restoreFocus && id) void nextTick(() => {
    root.value?.querySelector<HTMLButtonElement>(`[data-course-id="${id}"]`)?.focus({ preventScroll: true })
  })
}
onBeforeUnmount(reset)
watch([authRevision, activeChatId, () => props.messageId], () => {
  readCounts.value.clear()
  previous = newView()
  back()
}, { flush: 'sync' })

async function open(item: CatalogItem, event: MouseEvent) {
  if (loading.value === item.id || (preview.value && !error.value)) return
  const catalog = preview.value ? props.catalog : current.value
  reset()
  if (catalog.course && isOpen(item)) {
    toggleQuiz(props.messageId, campusPaperStepId(item.id))
    return
  }
  let signal = startRequest()
  loading.value = item.id
  if (!catalog.course) {
    // 点击即进入课程，重试时保留原课程列表的页码和搜索条件。
    if (!nested.value) previous = view.value
    view.value = newView()
    nested.value = {
      campus: catalog.campus, campusId: catalog.campusId,
      course: { id: item.id, name: item.name }, preview: item, items: [],
    }
    if (event.detail === 0) void nextTick(() => backButton.value?.focus({ preventScroll: true }))
  }
  try {
    const context = await loadCampusContext({ signal })
    if (signal.aborted) return
    if ('error' in context) throw new Error(context.error)
    const school = context.identity.campus!
    if (!sameCampus(catalog, school)) {
      throw new Error('当前绑定的学校已变化，请重新查询校园题库。')
    }
    // Tauri 的取消监听绑定到单个 HTTP 请求，已完成的学校校验不再参与取消。
    signal = startRequest()
    if (catalog.course) {
      const questions = await listFolderQuestions(item.id, signal)
      if (signal.aborted) return
      readCounts.value.set(item.id, questions.length)
      if (!questions.length) throw new Error('这份试卷暂无题目。')
      openCampusPaper(props.messageId, item.id, item.name, questions.map(campusQuestionToCard), campusPaperSource(item))
    } else {
      const { course, folders } = await getCampusCourse(item.id, signal)
      if (signal.aborted) return
      if (course.id !== item.id || course.campus_id && course.campus_id !== school.id) throw new Error('课程信息已变化，请重新查询。')
      nested.value = {
        campus: school.name, campusId: school.id, course,
        items: folders.filter(row => !row.archived).map(row => ({
          id: row.id, name: row.name, tag_name: row.tag_name || '', year: row.year || undefined, questions: row.question_count,
        })),
      }
    }
  } catch (err) {
    if (!signal.aborted) error.value = { id: item.id, text: campusFail(err, '暂时无法加载，请重试。') }
  } finally {
    if (!signal.aborted) {
      request = undefined
      loading.value = undefined
    }
  }
}
</script>

<style scoped src="./AgentCampusCatalog.css"></style>
