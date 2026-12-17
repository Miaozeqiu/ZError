<template>
  <section class="study-data">
    <div class="data-body">
      <div class="practice">
        <h2>答题分布</h2>
        <div v-if="practice" class="breakdown">
          <div class="ring" :style="{ background: distribution }">
            <div><strong>{{ practice.total }}</strong>总题数</div>
          </div>
          <dl>
            <div v-for="item in categories" :key="item.label">
              <dt><i :style="{ background: item.color }" />{{ item.label }}</dt>
              <dd>{{ item.count }}</dd>
            </div>
          </dl>
        </div>
        <div v-else class="empty">暂无练习数据</div>
      </div>
      <div class="retention">
        <h2>记忆保持率<span>估算</span></h2>
        <StudyForgettingCurve v-if="node && hasAssessment" :node="node" />
        <div v-else class="empty">学习或复习后可查看记忆曲线</div>
      </div>
      <StudyChart
        class="history"
        :subject-id="subjectId"
        :sessions="timedSessions"
        :selected-day="selectedDay"
        @select-day="emit('select-day', $event)"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import StudyChart from './StudyChart.vue'
import StudyForgettingCurve from './StudyForgettingCurve.vue'
import type { StudyPracticeOverview, studySessions } from '../../utils/study/studyDataStats'
import { rolledRetention } from '../../utils/study/studyForgetting'
import type { StudyGraphNode } from '../../utils/study/studyGraph'

const props = defineProps<{
  node: StudyGraphNode | null
  subjectId: number
  practice: StudyPracticeOverview | null
  sessions: ReturnType<typeof studySessions>
  selectedDay: string
}>()
const emit = defineEmits<{ 'select-day': [day: string] }>()

const timedSessions = computed(() => props.sessions.filter(item => item.minutes != null))
const hasAssessment = computed(() => props.node && rolledRetention(props.node) != null)
const categories = computed(() => {
  const stats = props.practice
  if (!stats) return []
  return [
    { label: '始终答对', count: stats.correct, color: 'var(--study-green)' },
    { label: '已改正', count: stats.corrected, color: '#4d9baf' },
    { label: '待订正', count: stats.wrong, color: 'var(--study-wrong)' },
    { label: '未练习', count: stats.total - stats.practiced, color: 'var(--unanswered)' },
  ]
})

const distribution = computed(() => {
  const total = props.practice?.total
  if (!total) return 'var(--unanswered)'
  let end = 0
  const stops = categories.value.map(item => {
    const start = end
    end += 100 * item.count / total
    return `${item.color} ${start}% ${end}%`
  })
  return `conic-gradient(${stops.join(', ')})`
})
</script>

<style scoped>
.study-data {
  color: var(--text-primary);
  --unanswered: color-mix(in srgb, var(--text-primary) 10%, var(--bg-secondary));
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.data-body {
  max-width: 1110px;
  margin: auto;
  padding: 32px;
  display: grid;
  grid-template-columns: minmax(295px, 35%) minmax(0, 1fr);
  gap: 32px;
}

h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 16px;
  font-weight: 600;
  margin: 0 0 22px;
}
h2 span { font-size: 12px; color: var(--text-secondary); font-weight: 400; }
.breakdown, .empty {
  display: flex;
  align-items: center;
  min-height: 156px;
  gap: clamp(18px, 3cqi, 40px);
}
.empty { color: var(--text-secondary); font-size: 14px; justify-content: center; }
.ring {
  --diameter: clamp(106px, 12cqi, 138px);
  flex: none;
  width: var(--diameter);
  height: var(--diameter);
  border-radius: 50%;
  padding: 11px;
  box-sizing: border-box;
}
.ring div {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 3px;
  height: 100%;
  border-radius: inherit;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 12px;
}
strong { color: var(--text-primary); font-size: 26px; font-weight: 600; }
dl { margin: 0; flex: 1; display: grid; gap: 14px; max-width: 170px; }
dl div, dt { display: flex; align-items: center; gap: 9px; }
dt { font-size: 13px; color: var(--text-secondary); }
dt i { width: 8px; height: 8px; border-radius: 50%; }
dd { margin-left: auto; font-size: 15px; font-weight: 550; font-variant-numeric: tabular-nums; }
.retention { border-left: 1px solid var(--study-line); padding-left: 32px; }
.history { grid-column: 1 / -1; border-top: 1px solid var(--study-line); padding-top: 26px; }

@container review (max-width: 810px) {
  .data-body { grid-template-columns: minmax(0, 1fr); padding: 20px; gap: 22px; }
  .retention { border: none; border-top: 1px solid var(--study-line); padding: 22px 0 0; }
  .breakdown, .empty { min-height: 110px; gap: 32px; }
  dl { max-width: none; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); column-gap: 28px; }
  h2 { margin-bottom: 15px; }
}
</style>
