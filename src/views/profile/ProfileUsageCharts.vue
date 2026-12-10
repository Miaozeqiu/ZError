<template>
  <div class="usage-charts">
    <section class="usage-chart">
      <header class="chart-header">
        <h3>按模型消耗</h3>
        <span>{{ formatConsumedPoints(total) }} 积分</span>
      </header>
      <div v-if="models.length" class="model-distribution">
        <div class="model-pie" :style="{ background: modelGradient }" aria-hidden="true"></div>
        <ul class="model-legend" aria-label="各模型消耗和占比">
          <li v-for="model in models" :key="model.name">
            <span class="model-swatch" :style="{ backgroundColor: model.color }" aria-hidden="true"></span>
            <span class="model-name" :title="model.name">{{ model.name }}</span>
            <span class="model-value">{{ formatConsumedPoints(model.points) }}</span>
            <span class="model-share">{{ formatShare(model.end - model.start) }}</span>
          </li>
        </ul>
      </div>
      <p v-else class="chart-empty">所选日期内暂无已结算的积分消耗</p>
    </section>

    <section class="usage-chart">
      <header class="chart-header">
        <h3>每日消耗</h3>
        <div class="calendar-controls">
          <button type="button" aria-label="上一月" :disabled="visibleMonth <= range.start.slice(0, 7)" @click="moveMonth(-1)">‹</button>
          <span>{{ monthLabel }}</span>
          <button type="button" aria-label="下一月" :disabled="visibleMonth >= range.end.slice(0, 7)" @click="moveMonth(1)">›</button>
        </div>
      </header>
      <div class="usage-calendar">
        <span v-for="day in weekdays" :key="day" class="calendar-weekday" aria-hidden="true">{{ day }}</span>
        <span v-for="offset in monthOffset" :key="'spacer-' + offset" aria-hidden="true"></span>
        <span
          v-for="day in days" :key="day.key" class="calendar-day"
          :class="day.inRange ? 'level-' + day.level : 'outside-range'"
          :title="day.inRange ? day.label : undefined" :aria-label="day.inRange ? day.label : undefined"
          :role="day.inRange ? 'img' : undefined"
          :aria-hidden="!day.inRange || undefined"
        >{{ day.number }}</span>
      </div>
      <div class="calendar-legend" aria-label="消耗程度从少到多">
        <span>少</span>
        <span v-for="level in 5" :key="level" class="calendar-legend-cell" :class="'level-' + (level - 1)" aria-hidden="true"></span>
        <span>多</span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatConsumedPoints, pointsConsumed, type PointsUsage } from '../../services/app/accountHistory'
import { offsetDays, usageDate, usageDateKey, type UsageDateRange } from './usageDates'

const props = defineProps<{ records: PointsUsage[]; range: UsageDateRange }>()
const colors = ['#168678', '#4676bd', '#9b6cd4', '#d17d3e', '#cf5c79', '#678f45', '#338fae', '#b19632']
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const monthFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' })
const shareFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const formatShare = (percentage: number) => percentage > 0 && percentage < 0.1 ? '<0.1%' : shareFormat.format(percentage / 100)

const totals = computed(() => {
  const byModel = new Map<string, number>()
  const byDay = new Map<string, number>()
  for (const record of props.records) {
    const points = pointsConsumed(record)
    if (!points) continue
    const model = record.model || '未知模型'
    const day = usageDateKey(new Date(record.created_at))
    byModel.set(model, (byModel.get(model) || 0) + points)
    byDay.set(day, (byDay.get(day) || 0) + points)
  }
  return { byModel, byDay }
})
const total = computed(() => [...totals.value.byModel.values()].reduce((sum, points) => sum + points, 0))
const models = computed(() => {
  let end = 0
  return [...totals.value.byModel.entries()].sort((a, b) => b[1] - a[1]).map(([name, points], index, entries) => {
    const start = end
    end = index === entries.length - 1 ? 100 : end + (points / total.value) * 100
    return { name, points, start, end, color: colors[index] || `hsl(${index * 137.5 % 360} 48% 48%)` }
  })
})
const modelGradient = computed(() => {
  if (models.value.length === 1) return models.value[0].color
  return `conic-gradient(${models.value.map(model => `${model.color} ${model.start}% ${model.end}%`).join(', ')})`
})

const visibleMonth = ref(props.range.end.slice(0, 7))
watch(() => [props.range.start, props.range.end], () => { visibleMonth.value = props.range.end.slice(0, 7) })
const monthStart = computed(() => usageDate(visibleMonth.value + '-01'))
const monthLabel = computed(() => monthFormat.format(monthStart.value))
const monthOffset = computed(() => (monthStart.value.getDay() + 6) % 7)
const maxDay = computed(() => {
  let max = 0
  for (const points of totals.value.byDay.values()) max = Math.max(max, points)
  return max
})

function moveMonth(offset: number) {
  const date = new Date(monthStart.value)
  date.setMonth(date.getMonth() + offset)
  visibleMonth.value = usageDateKey(date).slice(0, 7)
}

const days = computed(() => {
  const month = monthStart.value.getMonth()
  const cells = []
  for (let date = monthStart.value; date.getMonth() === month; date = offsetDays(date, 1)) {
    const key = usageDateKey(date)
    const inRange = key >= props.range.start && key <= props.range.end
    const points = totals.value.byDay.get(key) || 0
    const level = points > 0 ? Math.min(4, Math.ceil((points / maxDay.value) * 4)) : 0
    cells.push({ key, inRange, number: date.getDate(), level, label: `${key} · ${formatConsumedPoints(points)} 积分` })
  }
  return cells
})
</script>

<style scoped>
.usage-charts { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 14px; }
.usage-chart { min-width: 0; padding: 16px; border: 1px solid var(--border-primary); border-radius: 12px; }
.chart-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 28px; margin-bottom: 12px; }
.chart-header h3 { margin: 0; font-size: 14px; font-weight: 600; }
.chart-header > span, .calendar-controls { font-size: 12px; font-variant-numeric: tabular-nums; }
.model-distribution { display: grid; grid-template-columns: minmax(74px, 28%) minmax(0, 1fr); align-items: center; gap: 14px; min-height: 150px; }
.model-pie { width: 100%; max-width: 116px; aspect-ratio: 1; border-radius: 50%; }
.model-legend { max-height: 174px; padding: 0; margin: 0; overflow-y: auto; list-style: none; }
.model-legend li { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto minmax(34px, auto); align-items: center; gap: 8px; min-height: 26px; font-size: 12px; }
.model-swatch { width: 8px; height: 8px; border-radius: 50%; }
.model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-value, .model-share { text-align: right; font-variant-numeric: tabular-nums; }
.model-share, .chart-empty, .calendar-weekday, .calendar-legend { color: var(--text-secondary); }
.chart-empty { margin: 0; display: grid; min-height: 150px; place-items: center; text-align: center; font-size: 13px; }
.calendar-controls { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.calendar-controls button { width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; background: var(--bg-primary); color: var(--text-primary); font: 18px/1 system-ui; cursor: pointer; }
.calendar-controls button:disabled { opacity: .4; cursor: default; }
.usage-calendar { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; text-align: center; }
.calendar-weekday { font-size: 11px; }
.calendar-day { border-radius: 4px; font-size: 11px; line-height: 21px; font-variant-numeric: tabular-nums; }
.outside-range { color: var(--text-disabled, var(--text-secondary)); opacity: .6; }
.calendar-day.level-0, .calendar-legend-cell.level-0 { background: var(--bg-primary); }
.level-1 { background: color-mix(in srgb, #158274 16%, var(--bg-secondary)); }
.level-2 { background: color-mix(in srgb, #158274 34%, var(--bg-secondary)); }
.level-3 { background: #236f63; color: #fff; }
.level-4 { background: #154f48; color: #fff; }
.calendar-legend { display: flex; justify-content: flex-end; align-items: center; gap: 4px; margin-top: 8px; font-size: 10px; }
.calendar-legend-cell { width: 10px; height: 10px; border-radius: 2px; }
@media (max-width: 760px) { .usage-charts { grid-template-columns: 1fr; } }
</style>
