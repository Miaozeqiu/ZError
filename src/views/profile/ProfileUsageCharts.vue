<template>
  <div class="usage-charts">
    <section v-if="showModel" class="usage-chart" :aria-busy="loading">
      <header class="chart-header">
        <h3>按模型消耗</h3>
        <div class="chart-switch model-metrics" role="group" aria-label="按模型消耗的统计单位">
          <button v-for="choice in modelMetrics" :key="choice.label" type="button" :aria-pressed="modelMetric === choice.label"
            :aria-label="choice.label" :title="choice.title" @click="modelMetric = choice.label">
            <Icon v-if="choice.icon" :icon="choice.icon" width="18" height="18" aria-hidden="true" />
            <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="7.5" y="3" width="13.5" height="13.5" rx="4" />
              <path d="M5 8.5A3 3 0 0 0 3 11.3v6.4A3.3 3.3 0 0 0 6.3 21h6.4a3.4 3.4 0 0 0 3-2" />
              <path d="M11 7.2h6.4m-3.2 0v5.2" />
            </svg>
          </button>
        </div>
      </header>
      <div v-if="loading" class="model-legend model-skeleton" aria-hidden="true">
        <div v-for="width in modelSkeletonWidths" :key="width" class="model-row">
          <span class="profile-skeleton" :style="{ width }"></span>
          <span class="profile-skeleton model-skeleton-value"></span>
          <span class="profile-skeleton model-skeleton-share"></span>
          <div class="model-track profile-skeleton"></div>
        </div>
      </div>
      <ul v-else-if="models.length" class="model-legend" aria-label="各模型消耗和占比">
        <li v-for="model in models" :key="model.name" class="model-row">
          <span class="model-name" :title="model.name">{{ model.name }}</span>
          <span class="model-value" :title="`${formatConsumedPoints(model.amount)} ${modelMetric}`">{{ model.display.value }} <small>{{ model.display.unit }}</small></span>
          <span class="model-share">{{ formatShare(model.share) }}</span>
          <div class="model-track" aria-hidden="true"><span :style="{ width: `${model.share}%` }"></span></div>
        </li>
      </ul>
      <p v-else class="chart-empty">{{ modelEmptyText }}</p>
    </section>

    <section class="usage-heatmap" :aria-busy="daily.loading">
      <header class="chart-header">
        <div class="heatmap-heading"><h3>消耗活动</h3><span>最近 365 天</span></div>
        <div class="chart-switch" role="group" aria-label="消耗活动视图">
          <button v-for="choice in modes" :key="choice.key" type="button" :aria-pressed="mode === choice.key" @click="mode = choice.key">{{ choice.label }}</button>
        </div>
      </header>
      <div v-if="daily.error" class="chart-empty heatmap-error" role="alert">
        <span>每日消耗暂时无法加载</span><button type="button" @click="emit('retry-daily')">重试</button>
      </div>
      <div v-else ref="heatmapViewport" class="heatmap-viewport">
        <div class="heatmap-grid" :class="{ 'heatmap-grid-series': mode !== 'day' }" :style="{ '--weeks': heatmap.weeks.length }">
          <span v-for="(label, column) in heatmap.months" :key="column" class="heatmap-month" :style="{ gridColumn: column }" aria-hidden="true">{{ label }}</span>
          <svg v-if="mode === 'total' && !daily.loading" class="heatmap-line" :viewBox="`0 0 ${heatmap.weeks.length * 10} 100`"
            preserveAspectRatio="none" aria-hidden="true">
            <polyline :points="cumulativeLine" vector-effect="non-scaling-stroke" />
          </svg>
          <span v-for="(cell, index) in visibleCells" :key="cell.key" :class="cell.classes" :style="cell.position" :data-date="cell.key"
            :tabindex="daily.loading ? undefined : cell.key === focusedDay ? 0 : -1"
            :role="daily.loading ? undefined : 'img'" :aria-label="daily.loading ? undefined : cell.accessibleLabel" :aria-hidden="daily.loading || undefined"
            @mouseenter="showTooltip(cell, $event)" @mouseleave="hideTooltip"
            @focus="showTooltip(cell, $event)" @blur="hideTooltip"
            @keydown="moveFocus(index, $event)"
          >
            <span v-if="mode === 'week' || (mode === 'total' && daily.loading)" class="heatmap-bar"
              :class="{ 'profile-skeleton': daily.loading }" :style="{ height: `${cell.height}%` }" aria-hidden="true"></span>
          </span>
        </div>
      </div>
      <Teleport to="body">
        <div v-if="tooltip" ref="tooltipElement" class="heatmap-tooltip" :class="{ 'is-below': tooltip.below }"
          :style="{ left: `${tooltip.left}px`, top: `${tooltip.top}px` }" aria-hidden="true">
          {{ tooltip.label }}<small v-if="tooltip.detail">{{ tooltip.detail }}</small>
        </div>
      </Teleport>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'
import { formatConsumedPoints, usageWithUnit, type PointsSummary } from '../../services/app/accountHistory'
import { offsetDays, usageDate, usageDateKey, type UsageDateRange } from './usageDates'

const props = defineProps<{
  summary: PointsSummary | null
  loading: boolean
  showModel: boolean
  daily: { range: UsageDateRange; totals: PointsSummary['by_day'] | null; loading: boolean; error: boolean }
}>()
const emit = defineEmits<{ 'retry-daily': [] }>()
const modelSkeletonWidths = ['62%', '48%', '74%']
const modelMetrics = [
  { label: '积分', icon: 'lucide:coins', title: '积分' },
  { label: 'Token', icon: null, title: 'Token（输入和输出合计）' },
] as const
const modelMetric = ref<typeof modelMetrics[number]['label']>('积分')
const modes = [{ key: 'day', label: '每天' }, { key: 'week', label: '每周' }, { key: 'total', label: '累计总量' }] as const
const mode = ref<typeof modes[number]['key']>('day')
const shareFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const formatShare = (percentage: number) => percentage > 0 && percentage < 0.1 ? '<0.1%' : shareFormat.format(percentage / 100)

const models = computed(() => {
  const totals = modelMetric.value === 'Token' ? props.summary?.tokens_by_model : props.summary?.by_model
  const entries = Object.entries(totals ?? {}).filter(([, amount]) => amount > 0)
  const total = entries.reduce((sum, [, amount]) => sum + amount, 0)
  return entries.sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({
    name, amount, display: usageWithUnit(amount, modelMetric.value), share: amount / total * 100,
  }))
})
const modelEmptyText = computed(() => {
  if (modelMetric.value === '积分') return '所选日期内暂无已结算的积分消耗'
  return props.summary?.tokens_by_model ? '所选日期内暂无 Token 消耗记录' : 'Token 统计暂不可用'
})

function usageLabels(date: string, points: number) {
  const { value, unit } = usageWithUnit(points)
  const full = formatConsumedPoints(points)
  return {
    label: `${date} · ${value} ${unit}`,
    accessibleLabel: `${date} · ${full} 积分`,
    detail: value === full && unit === '积分' ? undefined : `${full} 积分`,
  }
}

const heatmap = computed(() => {
  const start = usageDate(props.daily.range.start)
  const end = usageDate(props.daily.range.end)
  const startOffset = (start.getDay() + 6) % 7
  const totals = props.daily.totals ?? {}
  const max = Object.values(totals).reduce((highest, points) => Math.max(highest, points), 0)
  const months: Record<number, string> = {}
  const days = []
  const weeks: { key: string; end: string; points: number }[] = []
  for (let date = start, slot = startOffset; date <= end; date = offsetDays(date, 1), slot++) {
    const key = usageDateKey(date)
    const weekIndex = Math.floor(slot / 7)
    const gridColumn = weekIndex + 1
    if (slot === startOffset || date.getDate() === 1) months[gridColumn] = `${date.getMonth() + 1}月`
    const points = totals[key] ?? 0
    const level = points > 0 ? Math.min(4, Math.ceil((points / max) * 4)) : 0
    const week = weeks[weekIndex] ?? (weeks[weekIndex] = { key, end: key, points: 0 })
    week.end = key
    week.points += points
    days.push({ key, position: { gridColumn, gridRow: slot % 7 + 1 }, ...usageLabels(key, points),
      classes: ['heatmap-day', props.daily.loading ? 'profile-skeleton' : `level-${level}`], height: 0 })
  }
  // 短日期片段和下个月的第一周靠得太近时，优先显示下个月的标签。
  if (months[2]) delete months[1]
  return { days, weeks, months }
})

const series = computed(() => {
  let sum = 0
  const weeks = heatmap.value.weeks.map(week => {
    sum += week.points
    return { ...week, total: sum }
  })
  const max = weeks.reduce((highest, week) => Math.max(highest, week.points), 0)
  return weeks.map((week, index) => ({
    key: week.key,
    position: { gridColumn: index + 1, gridRow: 1 },
    ...usageLabels(mode.value === 'total' ? `截至 ${week.end}` : `${week.key} 至 ${week.end}`,
      mode.value === 'total' ? week.total : week.points),
    classes: ['heatmap-week'],
    height: props.daily.loading ? 18 + (index % 4) * 12 : max > 0 ? week.points / max * 92 : 0,
    total: week.total,
  }))
})
const visibleCells = computed(() => mode.value === 'day' ? heatmap.value.days : series.value)
const cumulativeLine = computed(() => {
  const max = series.value.at(-1)?.total || 1
  const positions = series.value.map((point, index) => `${index * 10 + 5},${97 - point.total / max * 90}`)
  return ['0,97', ...positions, `${positions.length * 10},${97 - (series.value.at(-1)?.total ?? 0) / max * 90}`].join(' ')
})

const focusedDay = ref(props.daily.range.start)
const heatmapViewport = ref<HTMLElement>()
const tooltipElement = ref<HTMLElement>()
const tooltip = ref<{ key: string; label: string; detail?: string; left: number; top: number; below: boolean }>()
const dayOffsets: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }
const weekOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }

function hideTooltip() { tooltip.value = undefined }

async function showTooltip(day: { key: string; label: string; detail?: string }, event: MouseEvent | FocusEvent) {
  if (props.daily.loading || !(event.currentTarget instanceof HTMLElement)) return
  if (event.type === 'focus') focusedDay.value = day.key
  const target = event.currentTarget
  const rect = target.getBoundingClientRect()
  const below = rect.top < (day.detail ? 58 : 42)
  tooltip.value = { key: day.key, label: day.label, detail: day.detail, left: rect.left + rect.width / 2, top: below ? rect.bottom : rect.top, below }
  await nextTick()
  if (tooltip.value?.key === day.key && tooltipElement.value) {
    const padding = tooltipElement.value.offsetWidth / 2 + 8
    tooltip.value.left = Math.max(padding, Math.min(tooltip.value.left, window.innerWidth - padding))
  }
}

function moveFocus(index: number, event: KeyboardEvent) {
  if (event.key === 'Escape') hideTooltip()
  const offset = (mode.value === 'day' ? dayOffsets : weekOffsets)[event.key]
  if (offset === undefined) return
  event.preventDefault()
  const next = visibleCells.value[index + offset]
  if (next) heatmapViewport.value?.querySelector<HTMLElement>(`[data-date="${next.key}"]`)?.focus()
}

watch(() => [props.daily.range.start, props.daily.range.end, props.daily.loading, mode.value], () => {
  focusedDay.value = props.daily.range.start
  hideTooltip()
  if (heatmapViewport.value) heatmapViewport.value.scrollLeft = 0
})
onMounted(() => window.addEventListener('scroll', hideTooltip, true))
onUnmounted(() => window.removeEventListener('scroll', hideTooltip, true))
</script>

<style scoped>
.usage-charts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.usage-chart {
  min-width: 0;
  padding: 15px 1px;
}
.chart-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 28px; margin-bottom: 14px; }
.chart-header h3 { margin: 0; font-size: 15px; font-weight: 650; }
.model-legend { max-height: 199px; padding: 3px 0; margin: 0; overflow-y: auto; list-style: none; }
.model-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 48px;
  align-items: center;
  gap: 8px 12px;
  min-height: 32px;
  padding: 6px 0;
  font-size: 13px;
}
.model-row + .model-row { margin-top: 8px; }
.model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
.model-value, .model-share { text-align: right; font-variant-numeric: tabular-nums; }
.model-value { font-weight: 550; white-space: nowrap; }
.model-value small { color: var(--profile-muted); font-size: 12px; font-weight: 450; }
.model-track { grid-column: 1 / -1; height: 5px; overflow: hidden; border-radius: 999px; background: var(--profile-control); }
.model-track > span { display: block; min-width: 2px; height: 100%; border-radius: inherit; background: var(--profile-chart-accent); }
.model-skeleton .model-row > span { height: 12px; }
.model-skeleton-value { width: 57px; }
.model-skeleton-share { width: 32px; justify-self: end; }
.model-share, .chart-empty { color: var(--profile-muted); }
.chart-empty { margin: 0; display: grid; min-height: 198px; place-items: center; text-align: center; font-size: 13px; }

.usage-heatmap {
  min-width: 0;
  padding: 14px 1px 10px;
  --heatmap-0: color-mix(in srgb, var(--text-primary) 7%, var(--bg-primary));
  --heatmap-1: #d5e6fa;
  --heatmap-2: #94bdf2;
  --heatmap-3: #4b91e3;
  --heatmap-4: #2464b9;
}
[data-theme="dark"] .usage-heatmap {
  --heatmap-0: #26282e;
  --heatmap-1: #234064;
  --heatmap-2: #2e69a8;
  --heatmap-3: #478fe7;
  --heatmap-4: #81b6fa;
}
.heatmap-viewport { overflow-x: auto; padding: 5px 2px 7px; }
.heatmap-heading { display: flex; align-items: baseline; gap: 10px; }
.heatmap-heading > span { color: var(--profile-muted); font-size: 12px; }
.chart-switch { display: flex; gap: 4px; }
.chart-switch button {
  padding: 5px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--profile-muted);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}
.chart-switch button:hover { background: var(--profile-control); }
.chart-switch button[aria-pressed="true"] { background: var(--profile-surface); color: var(--text-primary); font-weight: 600; }
.model-metrics button {
  display: grid;
  width: 30px;
  height: 30px;
  padding: 0;
  place-items: center;
  color: #82858a;
}
.model-metrics button[aria-pressed="true"] { background: transparent; color: #292b30; }
.model-metrics button:hover { background: var(--profile-control); }
[data-theme="dark"] .model-metrics button { color: #8c9098; }
[data-theme="dark"] .model-metrics button[aria-pressed="true"] { color: #e5e7eb; }
.heatmap-error { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 140px; }
.heatmap-error button { padding: 0; border: 0; background: transparent; color: var(--text-accent); font: inherit; cursor: pointer; }
.heatmap-grid {
  display: grid;
  grid-template-columns: repeat(var(--weeks), minmax(10px, 1fr));
  grid-template-rows: repeat(7, auto) 21px;
  gap: 4px;
  align-items: center;
}
.heatmap-grid-series { grid-template-rows: 128px 21px; }
.heatmap-month { grid-row: -2; align-self: end; color: var(--profile-muted); font-size: 11px; white-space: nowrap; }
.heatmap-day { width: 100%; aspect-ratio: 1; }
.heatmap-day, .heatmap-grid .heatmap-day.profile-skeleton { border-radius: 20%; }
.heatmap-day[tabindex]:hover, .heatmap-day:focus-visible, .heatmap-week:focus-visible {
  outline: 1px solid var(--profile-muted);
  outline-offset: 1px;
}
.level-0 { background: var(--heatmap-0); }
.level-1 { background: var(--heatmap-1); }
.level-2 { background: var(--heatmap-2); }
.level-3 { background: var(--heatmap-3); }
.level-4 { background: var(--heatmap-4); }
.heatmap-week { display: flex; align-items: flex-end; height: 100%; border-radius: 3px; }
.heatmap-week[tabindex]:hover { background: color-mix(in srgb, var(--heatmap-3) 12%, transparent); }
.heatmap-bar { width: 100%; border-radius: 3px 3px 0 0; background: var(--heatmap-3); }
.heatmap-line {
  grid-column: 1 / -1;
  grid-row: 1;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: var(--heatmap-4);
  stroke-width: 2;
  pointer-events: none;
}

.heatmap-tooltip {
  position: fixed;
  z-index: 100;
  padding: 6px 10px;
  border-radius: 7px;
  background: #111827;
  color: #f8fafc;
  box-shadow: 0 6px 18px #0003;
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
  transform: translate(-50%, calc(-100% - 7px));
}
.heatmap-tooltip::after {
  position: absolute;
  bottom: -3px;
  left: calc(50% - 4px);
  width: 8px;
  height: 8px;
  background: inherit;
  transform: rotate(45deg);
  content: '';
}
.heatmap-tooltip.is-below { transform: translate(-50%, 7px); }
.heatmap-tooltip.is-below::after { top: -3px; bottom: auto; }
.heatmap-tooltip small { display: block; margin-top: 2px; color: #cbd5e1; }
</style>
