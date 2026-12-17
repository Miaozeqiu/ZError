<template>
  <section class="study-timeline">
    <StudyTimelineList
      ref="timelineList"
      :groups="groups"
      empty-text="讲课、练习或复习后，会出现在这里"
      :selected-day="selectedDay"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { studySessions } from '../../utils/study/studyDataStats'
import StudyTimelineList, { type StudyTimelineItem } from './StudyTimelineList.vue'

const props = defineProps<{
  sessions: ReturnType<typeof studySessions>
  selectedDay: string
}>()

const pad2 = (value: number) => String(value).padStart(2, '0')
const dateKey = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

const formatClock = (stamp: number) => {
  const date = new Date(stamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const dayLabel = (stamp: number) => {
  const date = new Date(stamp)
  const today = new Date()
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const diff = Math.round((start(today) - start(date)) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  if (date.getFullYear() === today.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

const timelineList = ref<{
  jumpToDay: (key: string) => void
  measureDay: (key: string) => void
  clearOffsets: () => void
} | null>(null)

const summaryTimelineItems = computed<StudyTimelineItem[]>(() => (
  props.sessions.map((summary) => ({
    key: `summary-${summary.id}`,
    startTime: summary.minutes == null ? dayLabel(summary.start) : formatClock(summary.start),
    endTime: summary.minutes == null ? dayLabel(summary.end) : formatClock(summary.end),
    stamp: summary.end,
    detail: summary.text,
    minutes: summary.minutes,
  }))
))

const displayItems = computed(() => (
  [...summaryTimelineItems.value].sort((a, b) => b.stamp - a.stamp || b.key.localeCompare(a.key))
))

const groups = computed(() => {
  const map = new Map<string, StudyTimelineItem[]>()
  for (const item of displayItems.value) {
    const key = dateKey(new Date(item.stamp))
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  return [...map.entries()].map(([key, items]) => ({
    key,
    label: dayLabel(items[0].stamp),
    items,
  }))
})

watch(() => props.sessions, () => timelineList.value?.clearOffsets())

defineExpose({
  jumpToDay: (key: string) => {
    timelineList.value?.measureDay(key)
    timelineList.value?.jumpToDay(key)
  },
})
</script>

<style scoped>
.study-timeline {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px calc(var(--review-gutter) - 14px) 0;
}
</style>
