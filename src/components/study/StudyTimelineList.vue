<template>
  <div v-if="!groups.length" class="study-timeline-empty">
    {{ emptyText }}
  </div>
  <div v-else ref="timelineList" class="study-timeline-list">
    <div
      v-for="group in groups"
      :key="group.key"
      class="study-timeline-day"
      :class="{ 'is-selected': selectedDay === group.key }"
      :data-day="group.key"
    >
      <div class="study-timeline-day-label">{{ group.label }}</div>
      <div v-for="item in group.items" :key="item.key" class="study-timeline-item">
        <span class="time">{{ item.startTime }} – {{ item.endTime }}</span>
        <span class="summary">{{ item.detail }}</span>
        <span v-if="item.minutes != null" class="duration">{{ item.minutes }} 分钟</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'

export type StudyTimelineItem = {
  key: string
  startTime: string
  endTime: string
  stamp: number
  minutes: number | null
  detail: string
}

export type StudyTimelineGroup = {
  key: string
  label: string
  items: StudyTimelineItem[]
}

defineProps<{
  groups: StudyTimelineGroup[]
  emptyText: string
  selectedDay: string
}>()

const timelineList = ref<HTMLElement | null>(null)

const dayScrollTop = (key: string) => {
  const list = timelineList.value
  const el = list?.querySelector<HTMLElement>(`[data-day="${key}"]`)
  if (!list || !el) return null
  return list.scrollTop + el.getBoundingClientRect().top - list.getBoundingClientRect().top
}

const dayOffset = new Map<string, number>()

const measureDay = (key: string) => {
  const top = dayScrollTop(key)
  if (top != null) dayOffset.set(key, top)
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3
const reduceMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

let scrollAnim = 0
let scrolling = false

const cancelScrollAnim = () => {
  if (scrollAnim) cancelAnimationFrame(scrollAnim)
  scrollAnim = 0
  scrolling = false
}

const jumpToDay = (key: string) => {
  const list = timelineList.value
  if (!list) return
  const raw = dayOffset.get(key) ?? dayScrollTop(key)
  if (raw == null) return
  const clamp = (value: number) => Math.max(0, Math.min(value, Math.max(0, list.scrollHeight - list.clientHeight)))
  const target = clamp(raw)
  if (reduceMotion() || Math.abs(target - list.scrollTop) < 2) {
    cancelScrollAnim()
    list.scrollTop = target
    return
  }
  const from = list.scrollTop
  const duration = Math.min(560, Math.max(220, Math.abs(target - from) * 0.32))
  cancelScrollAnim()
  scrolling = true
  const startedAt = performance.now()
  const step = (now: number) => {
    const live = clamp(dayOffset.get(key) ?? dayScrollTop(key) ?? target)
    const t = Math.min(1, (now - startedAt) / duration)
    list.scrollTop = from + (live - from) * easeOutCubic(t)
    if (t < 1) {
      scrollAnim = requestAnimationFrame(step)
      return
    }
    scrollAnim = 0
    scrolling = false
  }
  scrollAnim = requestAnimationFrame(step)
}

const onListUserScroll = () => {
  if (scrolling) cancelScrollAnim()
}

watch(timelineList, (el, prev) => {
  prev?.removeEventListener('wheel', onListUserScroll)
  prev?.removeEventListener('pointerdown', onListUserScroll)
  el?.addEventListener('wheel', onListUserScroll, { passive: true })
  el?.addEventListener('pointerdown', onListUserScroll)
})

onUnmounted(() => {
  cancelScrollAnim()
  timelineList.value?.removeEventListener('wheel', onListUserScroll)
  timelineList.value?.removeEventListener('pointerdown', onListUserScroll)
})

const clearOffsets = () => {
  dayOffset.clear()
}

defineExpose({
  jumpToDay,
  measureDay,
  clearOffsets,
})
</script>

<style scoped>
.study-timeline-empty {
  padding: 12px;
  font-size: 14px;
  color: var(--text-secondary);
}

.study-timeline-list {
  min-height: 0;
  overflow: auto;
  padding-bottom: 20px;
}

.study-timeline-day {
  padding: 10px 14px;
  border-radius: 10px;
}

.study-timeline-day + .study-timeline-day { margin-top: 10px; }
.study-timeline-day.is-selected { background: var(--nav-item-bg-active); }
.study-timeline-day-label { font-weight: 600; font-size: 14px; }

.study-timeline-item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 18px;
  margin-top: 12px;
  font-size: 14px;
  line-height: 23px;
}

.time, .duration {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.time::before {
  content: '';
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 9px;
  border-radius: 50%;
  background: var(--study-green);
}

.summary { overflow-wrap: anywhere; }

@container review (max-width: 600px) {
  .study-timeline-item { grid-template-columns: 1fr auto; gap: 4px; }
  .summary { grid-row: 2; grid-column: 1 / -1; }
}
</style>
