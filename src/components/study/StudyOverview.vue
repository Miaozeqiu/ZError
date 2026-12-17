<template>
  <div class="overview">
    <div class="scope">
      <h1 :title="target?.name || subject.name">{{ target?.name || subject.name }}</h1>
      <span>{{ count }} 个知识点</span>
    </div>
    <dl>
      <div>
        <dt>掌握度</dt>
        <dd>{{ retention == null ? '—' : Math.round(retention * 100) }}<small v-if="retention != null">%</small></dd>
      </div>
      <div>
        <dt>学习时长</dt>
        <dd><template v-for="part in duration" :key="part.unit">{{ part.value }}<small>{{ part.unit }}</small></template></dd>
      </div>
      <div>
        <dt>已练题数</dt>
        <dd>{{ practice?.practiced ?? '—' }}<small v-if="practice" class="total">/ {{ practice.total }}</small></dd>
      </div>
      <div title="按每道已练题的最近一次作答统计">
        <dt>正确率</dt>
        <dd>{{ accuracy ?? '—' }}<small v-if="accuracy != null">%</small></dd>
      </div>
      <div>
        <dt>待订正</dt>
        <dd :class="{ wrong: practice?.wrong }">{{ practice?.wrong ?? '—' }}<small v-if="practice">题</small></dd>
      </div>
    </dl>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { StudyActivity, StudySubject } from '../../services/app/database'
import { flattenGraph, type StudyGraphNode } from '../../utils/study/studyGraph'
import { rolledRetention } from '../../utils/study/studyForgetting'
import { leafStudyMinutes, rolledStudyMinutes, studyDurationParts, type StudyPracticeOverview } from '../../utils/study/studyDataStats'
const props = defineProps<{
  subject: StudySubject
  graph: StudyGraphNode | null
  node: StudyGraphNode | null
  activities: StudyActivity[]
  practice: StudyPracticeOverview | null
}>()
const accuracy = computed(() => {
  const stats = props.practice
  return stats?.practiced ? Math.round(100 * (stats.correct + stats.corrected) / stats.practiced) : null
})
const now = ref(Date.now())
let timer: number
onMounted(() => { timer = window.setInterval(() => { now.value = Date.now() }, 30000) })
onUnmounted(() => window.clearInterval(timer))

const target = computed(() => props.node || props.graph)
const retention = computed(() => target.value ? rolledRetention(target.value, now.value) : null)
const count = computed(() => {
  if (!props.node) return props.subject.node_count || 0
  return Math.max(1, flattenGraph(props.node).nodes.length - 1)
})
const minutes = computed(() => props.graph ? leafStudyMinutes(props.graph, props.activities) : new Map<string, number>())
const duration = computed(() => studyDurationParts(target.value ? rolledStudyMinutes(target.value, minutes.value) : 0))
</script>

<style scoped>
.overview {
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 20px var(--review-gutter) 12px;
  color: var(--text-secondary);
  font-size: 13px;
}

.scope { flex: 1; min-width: 0; }
h1 {
  text-align: left;
  color: var(--text-primary);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.3;
  margin: 0 0 6px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}

dl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  column-gap: clamp(12px, 2cqi, 32px);
  width: min(65%, 740px);
  margin: 0;
}

dl > div { flex: none; }

dd {
  margin: 6px 0 0;
  color: var(--text-primary);
  font-size: 21px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  line-height: 1.15;
}
small { font-size: 12px; margin: 0 3px; font-weight: 500; }
.total { font-size: 14px; color: var(--text-secondary); margin-left: 6px; }
.wrong { color: var(--study-wrong); }

@container review (max-width: 880px) {
  .overview { padding-block: 16px 10px; gap: 14px; font-size: 12px; }
  h1 { font-size: 19px; }
  dd { font-size: 18px; }
}

@container review (max-width: 710px) {
  .overview { flex-direction: column; align-items: stretch; }
  .scope { display: flex; align-items: center; gap: 10px; }
  .scope span { white-space: nowrap; }
  h1 { margin: 0; font-size: 17px; }
  dl { width: 100%; flex-wrap: wrap; gap: 12px; }
  dd { font-size: 16px; margin-top: 4px; }
}
</style>
