<template>
  <div class="feature-panel">
    <div class="feature-kicker">
      <img class="feature-mascot" :src="mascotUrl" alt="" width="44" height="44" />
      我可以帮你
    </div>
    <div class="feature-grid">
      <div class="feature-study" @keydown.esc="closeStartStudy">
        <button class="feature-card" type="button" :aria-expanded="startStudyOpen" @click="toggleStartStudy">
          <AgentFeaturePreview kind="study" />
          <span class="feature-title">开始学习</span>
          <span class="feature-desc">选择本次学习的科目</span>
        </button>
        <div v-if="startStudyOpen" class="feature-study-menu">
          <div class="feature-study-menu-title">选择科目</div>
          <button
            v-for="subject in startStudySubjects"
            :key="subject.id"
            type="button"
            class="feature-study-option"
            :class="{ 'is-active': subject.id === activeSubjectId }"
            @click="pickStartStudy(subject.id)"
          >
            <span class="feature-study-option-name">{{ subject.name }}</span>
            <span class="feature-study-option-meta">{{ subjectStudyProgress(subject) }}%</span>
          </button>
          <div v-if="!startStudySubjects.length" class="feature-study-empty">
            还没有科目，先去学习页新建
          </div>
        </div>
      </div>
      <button v-for="item in shortcuts" :key="item.kind" class="feature-card" type="button" @click="item.run">
        <AgentFeaturePreview :kind="item.kind" />
        <span class="feature-title">{{ item.title }}</span>
        <span class="feature-desc">{{ item.description }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import AgentFeaturePreview from './AgentFeaturePreview.vue'
import mascotUrl from '../../assets/agent-welcome-mascot.png'
import { setChatStudySubject } from '../../services/agent/chat'
import { databaseService, type StudySubject } from '../../services/app/database'

defineProps<{
  activeSubjectId?: number
}>()

const emit = defineEmits<{
  import: []
  organize: []
  explain: []
  quiz: []
  graph: []
}>()

const shortcuts = [
  { kind: 'import', title: '导入文件', description: '识别题目并写入题库', run: () => emit('import') },
  { kind: 'organize', title: '整理文件夹', description: '归类、移动和重命名', run: () => emit('organize') },
  { kind: 'explain', title: '讲解题目', description: '粘贴或描述一道题', run: () => emit('explain') },
  { kind: 'quiz', title: '出题练习', description: '从题库出题，记录掌握情况', run: () => emit('quiz') },
  { kind: 'graph', title: '知识图谱', description: '梳理知识点之间的联系', run: () => emit('graph') },
] as const

const STUDY_STORAGE_KEY = 'zerror-study-subject'
const startStudyOpen = ref(false)
const startStudySubjects = ref<StudySubject[]>([])

const subjectStudyProgress = (subject: StudySubject) => Math.round((Number(subject.progress) || 0) * 100)

const closeStartStudy = () => {
  startStudyOpen.value = false
}

const loadStartStudySubjects = async () => {
  try {
    startStudySubjects.value = await databaseService.listStudySubjects()
  } catch {
    startStudySubjects.value = []
  }
}

const toggleStartStudy = async () => {
  startStudyOpen.value = !startStudyOpen.value
  if (startStudyOpen.value) await loadStartStudySubjects()
}

const pickStartStudy = (id: number) => {
  setChatStudySubject(id)
  localStorage.setItem(STUDY_STORAGE_KEY, String(id))
  closeStartStudy()
}

const onStartStudyPointerDown = (event: PointerEvent) => {
  const target = event.target as HTMLElement | null
  if (target?.closest('.feature-study')) return
  closeStartStudy()
}

onMounted(() => {
  document.addEventListener('pointerdown', onStartStudyPointerDown)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onStartStudyPointerDown)
})
</script>

<style scoped>
.feature-panel {
  container-type: inline-size;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 18px;
  min-height: max-content;
  box-sizing: border-box;
}

.feature-kicker {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary);
}

.feature-mascot {
  flex: none;
  border-radius: 50%;
}

.feature-study {
  position: relative;
  min-width: 0;
}

.feature-study-menu {
  position: absolute;
  top: calc(100% + 10px);
  left: 0;
  z-index: 20;
  box-sizing: border-box;
  width: min(228px, 100%);
  max-height: min(240px, 32vh);
  overflow: auto;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--border-color, #e2e8f0) 80%, transparent);
  background: color-mix(in srgb, var(--bg-secondary, #fff) 92%, transparent);
  box-shadow: 0 12px 32px color-mix(in srgb, #000 12%, transparent);
  backdrop-filter: blur(20px) saturate(140%);
  -webkit-backdrop-filter: blur(20px) saturate(140%);
}

.feature-study-menu-title {
  padding: 6px 8px 4px;
  font-size: 11px;
  color: var(--text-secondary, #718096);
}

.feature-study-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 32px;
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary, #2d3748);
  font-size: 12px;
  cursor: pointer;
}

.feature-study-option:hover {
  background: color-mix(in srgb, var(--text-primary, #2d3748) 6%, transparent);
}

.feature-study-option:active {
  transform: scale(0.98);
}

.feature-study-option.is-active {
  background: color-mix(in srgb, var(--color-primary, #667eea) 10%, transparent);
}

.feature-study-option-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.feature-study-option-meta {
  flex-shrink: 0;
  margin-left: 8px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #718096);
}

.feature-study-empty {
  padding: 8px;
  font-size: 12px;
  color: var(--text-secondary, #718096);
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px 18px;
}

.feature-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 0;
  border: none;
  border-radius: 15px;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1.4;
  text-align: center;
  cursor: pointer;
}

.feature-card:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 4px;
}

.feature-title {
  margin-top: 10px;
  font-size: 14px;
  font-weight: 550;
  color: var(--text-primary);
}

.feature-desc {
  margin-top: 3px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 400;
}

@media (max-height: 660px) {
  .feature-panel {
    --chat-max-width: 96vh;
    gap: 10px;
  }

  .feature-grid { gap: 10px 14px; }
  .feature-title { margin-top: 6px; }
  .feature-mascot { width: 36px; height: 36px; }
}

@container (max-width: 484px) {
  .feature-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .feature-card {
    display: grid;
    grid-template-columns: min(36%, 96px) 1fr;
    column-gap: 12px;
    text-align: left;
  }

  .feature-card .feature-preview { grid-row: 1 / 3; border-radius: 9px; }
  .feature-title { align-self: end; margin-top: 0; }
  .feature-desc { align-self: start; }
}

[data-theme="dark"] .feature-study-menu {
  box-shadow: 0 12px 32px color-mix(in srgb, #000 42%, transparent);
}
</style>
