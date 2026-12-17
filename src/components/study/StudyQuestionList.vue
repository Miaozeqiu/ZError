<template>
  <div ref="list" class="study-qbank-list-pane">
    <div class="list-tools">
      <input
        v-if="searching"
        ref="searchInput"
        :value="query"
        class="study-qbank-search"
        type="search"
        :placeholder="nodeId ? '搜索题库并关联到当前知识点' : '搜索题库'"
        @input="$emit('update:query', ($event.target as HTMLInputElement).value)"
        @keydown.esc="toggleSearch"
      />
      <span v-else>相关题目 · {{ total }}</span>
      <button type="button" :aria-label="searching ? '关闭搜索' : '搜索题库'" @click="toggleSearch">
        <Icon :icon="searching ? 'lucide:x' : 'lucide:search'" width="16" />
      </button>
    </div>
    <div v-if="query && !nodeId" class="study-qbank-hint">选择章节或知识点后即可关联题目</div>
    <div v-if="!rows.length" class="study-qbank-empty">{{ emptyText }}</div>
    <div v-else class="study-qbank-list">
      <button v-if="offset" class="page" type="button" :disabled="loading" @click="emit('go-to', offset - 1)">上一页</button>
      <div v-for="item in rows" :key="item.id" class="study-qbank-item" :class="{ active: selectedId === item.id }">
        <button
          type="button"
          class="study-qbank-copy"
          :aria-current="selectedId === item.id ? 'true' : undefined"
          :title="previewOf(item.question)"
          @click="$emit('open-detail', item)"
        >
          <span class="meta">
            <span>{{ [item.question_type, item.topic || item.folder_name].filter(Boolean).join(' · ') }}</span>
            <span v-if="practiceMarks[item.id]?.some(m => m !== 'empty')" class="study-qbank-marks" :title="markTitle(item.id)">
              <i v-for="(mark, i) in marksOf(item.id)" :key="i" class="study-qbank-mark" :class="`is-${mark}`" />
            </span>
          </span>
          <span class="preview">{{ previewOf(item.question) }}</span>
        </button>
        <button
          v-if="query.trim() && nodeId && !item.linked"
          type="button"
          class="study-qbank-link"
          @click="$emit('link', item.id)"
        >关联</button>
        <button
          v-else-if="directIds.has(item.id) && nodeId"
          type="button"
          class="study-qbank-unlink"
          title="取消关联"
          @click="$emit('unlink', item.id)"
        >×</button>
      </div>
      <button v-if="offset + rows.length < total" class="page" type="button" :disabled="loading" @click="emit('go-to', offset + rows.length)">下一页</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { AIResponse } from '../../services/app/database'
import { splitQuestionImageParts } from '../../utils/question/questionImage'

export type PracticeMark = 'ok' | 'bad' | 'empty'

export type StudyQuestionRow = AIResponse & { linked: boolean; topic?: string }

const props = defineProps<{
  query: string
  nodeId: number
  selectedId?: number
  emptyText: string
  rows: StudyQuestionRow[]
  total: number
  offset: number
  loading: boolean
  directIds: Set<number>
  practiceMarks: Record<number, PracticeMark[]>
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'open-detail': [item: StudyQuestionRow]
  'go-to': [index: number]
  link: [id: number]
  unlink: [id: number]
}>()

const list = ref<HTMLElement | null>(null)
const searching = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)

const toggleSearch = () => {
  searching.value = !searching.value
  if (!searching.value) emit('update:query', '')
  else void nextTick(() => searchInput.value?.focus())
}

watch(() => props.selectedId, () => {
  list.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

watch(() => props.nodeId, () => { searching.value = false })

const emptyMarks = (): PracticeMark[] => ['empty', 'empty', 'empty', 'empty', 'empty']

const marksOf = (id: number) => props.practiceMarks[id] || emptyMarks()

const markTitle = (id: number) => {
  const marks = marksOf(id).filter((item) => item !== 'empty')
  if (!marks.length) return '还没有作答记录'
  const ok = marks.filter((item) => item === 'ok').length
  return `最近 ${marks.length} 次：对 ${ok}，错 ${marks.length - ok}`
}

const previewOf = (text: string) => {
  const plain = splitQuestionImageParts(text)
    .filter((part) => part.type === 'text')
    .map((part) => part.text || '')
    .join(' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain) return plain
  if (splitQuestionImageParts(text).some((part) => part.type === 'image')) return '图片题'
  return '未命名题目'
}
</script>

<style scoped>
.study-qbank-list-pane {
  flex: 0 0 42%;
  min-height: 0;
  min-width: 0;
  border-right: 1px solid var(--study-line);
  display: flex;
  flex-direction: column;
}

.study-qbank-list-pane:only-child { flex: 1; border-right: none; }

@container review (max-width: 605px) {
  .study-qbank-list-pane { flex: 1; border-right: none; }
}

.list-tools {
  height: 56px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
  padding: 0 20px 0 26px;
  font-size: 13px;
  color: var(--text-tertiary);
}

.list-tools button {
  display: flex;
  padding: 6px;
  color: inherit;
  background: transparent;
  border: none;
}

.list-tools button:hover { background: var(--hover-bg); }
button:focus-visible, input:focus-visible { outline: 2px solid var(--border-focus); }
.study-qbank-search {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  background: var(--nav-item-bg-active);
  color: var(--text-primary);
}

.study-qbank-hint, .study-qbank-empty {
  text-align: center;
  padding: 10px 20px;
  color: var(--text-secondary);
  font-size: 13px;
}

.study-qbank-list {
  flex: 1;
  overflow: auto;
  padding: 0 15px 14px;
}

.study-qbank-item {
  display: flex;
  align-items: flex-start;
  border-radius: 9px;
  margin-bottom: 5px;
}

.study-qbank-item:hover { background: var(--hover-bg); }
.study-qbank-item.active { background: var(--nav-item-bg-active); }
.page {
  width: 100%;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  border: none;
}
.page:hover { background: var(--hover-bg); }
.study-qbank-copy {
  flex: 1;
  min-width: 0;
  padding: 12px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 400;
  text-align: left;
  line-height: 1.6;
}

.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-tertiary);
  font-size: 12px;
  margin-bottom: 5px;
}

.meta > span:first-child { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.meta:empty { display: none; }
.preview {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.study-qbank-marks { display: flex; gap: 2px; }

.study-qbank-mark {
  display: block;
  width: 3px;
  height: 12px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--text-primary, #2d3748) 12%, transparent);
}

.study-qbank-mark.is-ok {
  background: #3d9a6a;
}

.study-qbank-mark.is-bad {
  background: #d15a5a;
}

.study-qbank-link,
.study-qbank-unlink {
  flex-shrink: 0;
  margin: 10px 6px 0 0;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #2F6F78;
  font-size: 11px;
  cursor: pointer;
}

[data-theme="dark"] .study-qbank-link {
  color: #7ab8c0;
}

.study-qbank-unlink {
  color: var(--text-secondary, #94a3b8);
}
</style>
