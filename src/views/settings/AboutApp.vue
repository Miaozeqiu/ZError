<template>
  <div class="about-app settings-form">
    <div class="network-group settings-group">
      <h2 class="settings-group-heading">应用信息</h2>
      <div class="setting-item">
        <div class="setting-info app-info">
          <img class="app-icon-image" src="/icons/favicon.ico" alt="">
          <div>
            <h3 class="setting-title">ZError</h3>
            <p class="setting-description">版本 {{ currentVersion }} · 支持 OCS 的 AI 题库</p>
          </div>
        </div>
        <div class="setting-control app-actions">
          <span v-if="updateStatus" class="update-status" :class="updateStatusType">{{ updateStatus }}</span>
          <button type="button" class="settings-action" :disabled="isCheckingUpdate" @click="checkForUpdatesManually">
            {{ isCheckingUpdate ? '检查中...' : '检查更新' }}
          </button>
        </div>
      </div>
    </div>

    <div class="network-group settings-group request-group">
      <h2 class="settings-group-heading">请求记录</h2>

      <div class="setting-item">
        <div class="request-chart-card heatmap-card">
          <div class="request-heatmap-toolbar">
            <div class="request-heatmap-summary">
              <p class="setting-description toolbar-subtitle">最近 365 天请求记录分布</p>
              <div class="heatmap-legend" aria-label="请求频次图例">
                <div class="heatmap-legend-scale">
                  <span
                    v-for="color in heatmapLegendColors"
                    :key="color"
                    class="heatmap-legend-block"
                    :style="{ backgroundColor: color }"
                  />
                </div>
              </div>
            </div>
            <button type="button" class="settings-action" :disabled="isLoadingRequestStats" @click="loadRequestLogs">
              {{ isLoadingRequestStats ? '刷新中...' : '刷新记录' }}
            </button>
          </div>

          <div v-if="requestStatsError" class="request-empty-state error">
            {{ requestStatsError }}
          </div>
          <div v-else class="request-heatmap-stage">
            <div
              ref="heatmapContainerRef"
              class="request-heatmap-scroll"
              :class="{ 'is-scrollable': heatmapShouldScroll }"
              @scroll="clearActiveHeatmapCell"
            >
              <div class="request-heatmap-board" :style="heatmapBoardStyle">
                <span
                  v-for="marker in heatmapMonthMarkers"
                  :key="marker.key"
                  class="heatmap-month-label"
                  :style="marker.style"
                >
                  {{ marker.label }}
                </span>
                <span
                  v-for="day in heatmapDayLabels"
                  :key="day.key"
                  class="heatmap-day-label"
                  :style="{ gridColumn: '1', gridRow: `${day.row}` }"
                >
                  {{ day.label }}
                </span>
                <span
                  v-for="cell in heatmapCells"
                  :key="cell.key"
                  class="heatmap-cell"
                  :class="{
                    'heatmap-cell--placeholder': cell.isPlaceholder,
                    'heatmap-cell--empty': !cell.isPlaceholder && cell.count === 0,
                    'heatmap-cell--active': activeHeatmapCell && activeHeatmapCell.key === cell.key
                  }"
                  :style="cell.style"
                  :tabindex="cell.isPlaceholder ? -1 : 0"
                  :aria-label="cell.title"
                  @mouseenter="handleHeatmapCellEnter(cell, $event)"
                  @focus="handleHeatmapCellEnter(cell, $event)"
                  @mouseleave="handleHeatmapCellLeave(cell)"
                  @blur="handleHeatmapCellLeave(cell)"
                />
              </div>
            </div>
            <div
              v-if="activeHeatmapCell"
              ref="heatmapTooltipRef"
              class="heatmap-hover-tooltip"
              :style="heatmapTooltipStyle"
              role="status"
              aria-live="polite"
            >
              {{ activeHeatmapCell.count > 0 ? `${activeHeatmapCell.count} 次请求 · ${activeHeatmapCell.label}` : `${activeHeatmapCell.label} 暂无请求` }}
            </div>
          </div>

          <div class="request-heatmap-footer">
            <span class="request-heatmap-total">总请求数：{{ totalRequestCount }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="network-group settings-group">
      <h2 class="settings-group-heading">网站和社区</h2>

      <div class="setting-item">
        <div class="setting-info">
          <div class="setting-title-row">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <h3 class="setting-title">官方网站</h3>
          </div>
          <p class="setting-description">访问 ZError 官方网站</p>
        </div>
        <div class="setting-control">
          <a href="https://app.zerror.cc" target="_blank" class="plain-link">app.zerror.cc</a>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-info">
          <div class="setting-title-row">
            <svg width="16" height="16" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
              <path d="M630.125714 1001.033143l-78.774857-153.088H262.144l-24.868571 158.866286-155.794286-22.966858 21.284571-135.899428H0V694.857143h126.683429l59.830857-382.756572H0V159.012571h210.432L235.300571 0l155.794286 22.966857-21.284571 135.972572h389.705143L783.945143 0l155.794286 22.966857-20.918858 136.045714H1024v153.088h-128.731429L836.461714 694.857143H1024v153.088h-211.017143L785.92 1024l-155.794286-22.966857z m105.837715-689.005714H345.965714L285.988571 694.857143h265.289143l104.96 135.899428 79.725715-518.656z" fill="currentColor"/>
            </svg>
            <h3 class="setting-title">QQ 频道</h3>
          </div>
          <p class="setting-description">加入 ZError QQ 频道，获取最新动态与交流支持</p>
        </div>
        <div class="setting-control">
          <a href="https://pd.qq.com/s/b0vebzqkc" target="_blank" class="plain-link">pd.qq.com/s/b0vebzqkc</a>
        </div>
      </div>

    </div>

    <div class="network-group settings-group">
      <h2 class="settings-group-heading">开源</h2>

      <div class="setting-item">
        <div class="setting-info">
          <div class="setting-title-row">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <h3 class="setting-title">GitHub 仓库</h3>
          </div>
          <p class="setting-description">查看源代码、提交 Issue 或参与贡献</p>
        </div>
        <div class="setting-control">
          <a href="https://github.com/Miaozeqiu/ZError" target="_blank" class="plain-link">github.com/Miaozeqiu/ZError</a>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-info">
          <div class="setting-title-row">
            <svg t="1774599738280" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path d="M899.2 136.533333H124.8A82.346667 82.346667 0 0 0 42.666667 218.666667v586.666666a82.346667 82.346667 0 0 0 82.133333 82.133334h774.4A82.346667 82.346667 0 0 0 981.333333 805.333333v-586.666666a82.346667 82.346667 0 0 0-82.133333-82.133334z m11.733333 668.8a11.733333 11.733333 0 0 1-11.733333 11.733334H124.8a11.733333 11.733333 0 0 1-11.733333-11.733334v-586.666666a11.733333 11.733333 0 0 1 11.733333-11.733334h774.4a11.733333 11.733333 0 0 1 11.733333 11.733334z" fill="currentColor"></path><path d="M343.68 267.093333a154.88 154.88 0 0 0-154.666667 154.666667 152.96 152.96 0 0 0 32 93.866667v207.573333a33.706667 33.706667 0 0 0 49.706667 29.653333l72.96-39.893333 72.746667 39.893333a36.48 36.48 0 0 0 16.213333 4.053334 33.92 33.92 0 0 0 33.706667-33.706667v-207.573333a154.453333 154.453333 0 0 0-122.666667-248.533334z m69.333333 423.04L359.68 661.333333a34.346667 34.346667 0 0 0-32.213333 0l-53.12 29.226667v-130.773333a152.746667 152.746667 0 0 0 138.666666 0z m-69.333333-167.04a101.333333 101.333333 0 1 1 101.333333-101.333333 101.333333 101.333333 0 0 1-101.333333 101.333333zM802.346667 476.8H573.013333a35.413333 35.413333 0 0 0 0 70.4h224a35.2 35.2 0 1 0 5.333334-70.4zM573.013333 413.866667h224a35.2 35.2 0 1 0 5.333334-70.4 21.333333 21.333333 0 0 0-5.333334 0h-224a35.413333 35.413333 0 0 0 0 70.4zM802.346667 610.133333a21.333333 21.333333 0 0 0-5.333334 0h-224a35.413333 35.413333 0 0 0 0 70.4h224a35.2 35.2 0 1 0 5.333334-70.4z" fill="currentColor"></path></svg>
            <h3 class="setting-title">开源许可证</h3>
          </div>
          <p class="setting-description">本项目基于 MIT License 开源</p>
        </div>
        <div class="setting-control">
          <a href="https://mit-license.org/" target="_blank" class="settings-action">MIT License</a>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-info">
          <div class="setting-title-row">
            <svg t="1774599698349" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path d="M794.24 161.92H229.76A96 96 0 0 0 133.76 256v512a96 96 0 0 0 96 96h564.48a96 96 0 0 0 96-96V256a96 96 0 0 0-96-94.08z m32 604.16a32.64 32.64 0 0 1-32 32H229.76a32.64 32.64 0 0 1-32-32V256a32.64 32.64 0 0 1 32-32h564.48a32.64 32.64 0 0 1 32 32z" fill="currentColor" p-id="8314"></path><path d="M544 505.6a32.64 32.64 0 0 0-9.6-23.04L350.72 298.88a32 32 0 0 0-45.44 45.44L466.56 505.6l-161.28 161.28a32 32 0 0 0 0 45.44 31.36 31.36 0 0 0 22.4 9.6 32.64 32.64 0 0 0 23.04-9.6l183.68-184.32a30.08 30.08 0 0 0 9.6-22.4zM736.64 657.92H540.16a32 32 0 0 0-32 32 32.64 32.64 0 0 0 32 32h196.48a32 32 0 0 0 32-32 32 32 0 0 0-32-32z" fill="currentColor" p-id="8315"></path></svg>
            <h3 class="setting-title">调试面板</h3>
          </div>
          <p class="setting-description">开启开发者调试工具，用于问题诊断和性能分析</p>
        </div>
        <div class="setting-control">
          <button type="button" class="settings-action" @click="openDebugPanel">打开调试面板</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

type CSSProperties = Record<string, string>
import { environmentDetector } from '../../services/app/environmentDetector'
import { useAppUpdate } from '../../composables/useAppUpdate'


interface HeatmapRenderCell {
  key: string
  dateKey: string
  count: number
  isPlaceholder: boolean
  title: string
  label: string
  detail: string
  color: string
  style: CSSProperties
}

interface HeatmapMonthMarker {
  key: string
  label: string
  style: CSSProperties
}


const debugInfo = ref({
  tauriEnv: false,
  tauriObject: false,
  tauriInternals: false,
  environmentType: 'browser' as 'tauri' | 'browser',
  availableApis: [] as string[]
})

const {
  updateInfo,
  currentVersion,
  checkForUpdates,
} = useAppUpdate()

const isCheckingUpdate = ref(false)
const updateStatus = ref('')
const updateStatusType = ref<'success' | 'error' | ''>('')

const isLoadingRequestStats = ref(false)
const requestStatsError = ref('')
// 只记录每天的请求数量：date string -> count
const dailyCounts = ref<Map<string, number>>(new Map())
const heatmapContainerRef = ref<HTMLElement | null>(null)
const heatmapTooltipRef = ref<HTMLElement | null>(null)
const heatmapContainerWidth = ref(0)
const isDarkTheme = ref(typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark')
const activeHeatmapCell = ref<HeatmapRenderCell | null>(null)
const heatmapTooltipStyle = ref<CSSProperties>({ left: '0px', top: '0px' })

let themeObserver: MutationObserver | null = null
let heatmapResizeObserver: ResizeObserver | null = null
let heatmapResizeFrame = 0

const syncThemeState = () => {
  if (typeof document === 'undefined') {
    return
  }

  isDarkTheme.value = document.documentElement.getAttribute('data-theme') === 'dark'
}

const syncHeatmapContainerWidth = () => {
  if (!heatmapContainerRef.value) {
    return
  }

  heatmapContainerWidth.value = Math.floor(heatmapContainerRef.value.clientWidth)
}

const scheduleHeatmapContainerWidthSync = () => {
  if (typeof window === 'undefined') {
    syncHeatmapContainerWidth()
    return
  }

  if (heatmapResizeFrame) {
    window.cancelAnimationFrame(heatmapResizeFrame)
  }

  heatmapResizeFrame = window.requestAnimationFrame(() => {
    heatmapResizeFrame = 0
    syncHeatmapContainerWidth()
  })
}

const checkEnvironment = () => {
  const envInfo = environmentDetector.getEnvironmentInfo()
  debugInfo.value = {
    tauriEnv: envInfo.isTauri,
    tauriObject: typeof window !== 'undefined' && !!window.__TAURI__,
    tauriInternals: typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__,
    environmentType: envInfo.type,
    availableApis: envInfo.availableApis
  }
}

const padDate = (value: number) => String(value).padStart(2, '0')

const createDateKey = (date: Date) => `${date.getFullYear()}-${padDate(date.getMonth() + 1)}-${padDate(date.getDate())}`

const parseDateKey = (dateKey: string) => {
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(year, month - 1, day)
}

const loadRequestLogs = async () => {
  activeHeatmapCell.value = null

  if (!environmentDetector.isTauriEnvironment()) {
    dailyCounts.value = new Map()
    requestStatsError.value = '仅 Tauri 桌面端可查看请求记录'
    return
  }

  isLoadingRequestStats.value = true
  requestStatsError.value = ''

  try {
    const { invoke } = await import('@tauri-apps/api/core')
    // 后端返回 [["2026-03-31", 5], ["2026-04-01", 3], ...]
    const rows = await invoke<[string, number][]>('get_daily_request_counts')
    const map = new Map<string, number>()
    for (const [date, count] of rows) {
      map.set(date, count)
    }
    dailyCounts.value = map
  } catch (error) {
    console.error('获取请求记录失败:', error)
    requestStatsError.value = '获取请求记录失败，请稍后重试'
  } finally {
    isLoadingRequestStats.value = false
  }
}

const totalRequestCount = computed(() => {
  let total = 0
  for (const count of dailyCounts.value.values()) {
    total += count
  }
  return total
})

const heatmapDateRange = computed(() => {
  const end = new Date()
  end.setHours(0, 0, 0, 0)

  const start = new Date(end)
  start.setDate(start.getDate() - 364)

  const data: Array<[string, number]> = []
  const cursor = new Date(start)
  while (cursor <= end) {
    const key = createDateKey(cursor)
    data.push([key, dailyCounts.value.get(key) || 0])
    cursor.setDate(cursor.getDate() + 1)
  }

  return {
    start: createDateKey(start),
    end: createDateKey(end),
    data
  }
})

const maxDailyRequestCount = computed(() => {
  return heatmapDateRange.value.data.reduce((max, [, count]) => Math.max(max, count), 1)
})

const chartPalette = computed(() => {
  if (isDarkTheme.value) {
    return {
      tooltipBackground: '#111827',
      tooltipBorder: '#334155',
      tooltipText: '#e2e8f0',
      primaryText: '#f8fafc',
      secondaryText: '#94a3b8',
      legendText: '#cbd5e1',
      calendarEmpty: '#4a4a4a',
      calendarTrack: '#313233',
      heatmapRange: ['#4a4a4a', '#14532d', '#166534', '#16a34a', '#22c55e'],
      heatmapShadow: 'rgba(34, 197, 94, 0.35)',
      donutLabel: '#e2e8f0',
      donutDivider: '#2f3542'
    }
  }

  return {
    tooltipBackground: '#ffffff',
    tooltipBorder: '#e2e8f0',
    tooltipText: '#0f172a',
    primaryText: '#0f172a',
    secondaryText: '#64748b',
    legendText: '#475569',
    calendarEmpty: '#ebedf0',
    calendarTrack: '#fff',
    heatmapRange: ['#ebedf0', '#c6f6d5', '#86efac', '#4ade80', '#15803d'],
    heatmapShadow: 'rgba(22, 163, 74, 0.35)',
    donutLabel: '#334155',
    donutDivider: '#ffffff'
  }
})

const heatmapWeekCount = 53
const heatmapSlotCount = heatmapWeekCount * 7
const heatmapLabelColumnWidth = 24
const heatmapHeaderRowHeight = 18
const heatmapGap = 3
const heatmapMinCellSize = 10
const heatmapMaxCellSize = 16
const heatmapDayLabels = [
  { key: 'monday', label: '一', row: 2 },
  { key: 'tuesday', label: '二', row: 3 },
  { key: 'wednesday', label: '三', row: 4 },
  { key: 'thursday', label: '四', row: 5 },
  { key: 'friday', label: '五', row: 6 },
  { key: 'saturday', label: '六', row: 7 },
  { key: 'sunday', label: '日', row: 8 }
]

const getHeatmapDayIndex = (date: Date) => {
  const day = date.getDay()
  return day === 0 ? 6 : day - 1
}

const resolveHeatmapColor = (count: number, colors: string[], maxCount: number) => {
  if (count <= 0) {
    return colors[0]
  }

  const levelCount = colors.length - 1
  if (maxCount <= 1) {
    return colors[levelCount]
  }

  const level = Math.min(levelCount, Math.max(1, Math.ceil((count / maxCount) * levelCount)))
  return colors[level]
}

const resolveHeatmapCellShadow = (color: string, count: number) => {
  if (count <= 0) {
    return '0 8px 18px color-mix(in srgb, var(--heatmap-track-color) 58%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--heatmap-track-color) 84%, transparent)'
  }

  return `0 8px 18px color-mix(in srgb, ${color} 34%, transparent), inset 0 0 0 1px color-mix(in srgb, ${color} 62%, transparent)`
}

const describeHeatmapActivity = (count: number, maxCount: number) => {
  if (count <= 0) {
    return '当天暂无请求'
  }

  if (maxCount <= 1) {
    return '当日请求活跃'
  }

  const ratio = count / maxCount
  if (ratio >= 0.85) {
    return '高频请求日'
  }
  if (ratio >= 0.55) {
    return '中高频请求日'
  }
  if (ratio >= 0.25) {
    return '中频请求日'
  }

  return '低频请求日'
}

const heatmapStartOffset = computed(() => getHeatmapDayIndex(parseDateKey(heatmapDateRange.value.start)))
const heatmapLegendColors = computed(() => chartPalette.value.heatmapRange)
const heatmapCellSize = computed(() => {
  const availableWidth = heatmapContainerWidth.value - heatmapLabelColumnWidth - heatmapGap * heatmapWeekCount

  if (availableWidth <= 0) {
    return heatmapMinCellSize
  }

  const calculatedSize = Math.floor(availableWidth / heatmapWeekCount)
  return Math.max(heatmapMinCellSize, Math.min(heatmapMaxCellSize, calculatedSize))
})
const heatmapBoardWidth = computed(() => {
  return heatmapLabelColumnWidth + heatmapWeekCount * heatmapCellSize.value + heatmapGap * heatmapWeekCount
})
const heatmapShouldScroll = computed(() => {
  return heatmapContainerWidth.value > 0 && heatmapBoardWidth.value > heatmapContainerWidth.value
})
const heatmapBoardStyle = computed(() => ({
  width: `${heatmapBoardWidth.value}px`,
  gridTemplateColumns: `${heatmapLabelColumnWidth}px repeat(${heatmapWeekCount}, ${heatmapCellSize.value}px)`,
  gridTemplateRows: `${heatmapHeaderRowHeight}px repeat(7, ${heatmapCellSize.value}px)`,
  columnGap: `${heatmapGap}px`,
  rowGap: `${heatmapGap}px`,
  '--heatmap-empty-color': chartPalette.value.calendarEmpty,
  '--heatmap-track-color': chartPalette.value.calendarTrack
}))

const heatmapCells = computed<HeatmapRenderCell[]>(() => {
  const cells: HeatmapRenderCell[] = []
  const offset = heatmapStartOffset.value
  const colors = chartPalette.value.heatmapRange
  const maxCount = maxDailyRequestCount.value

  for (let slotIndex = 0; slotIndex < heatmapSlotCount; slotIndex += 1) {
    const column = Math.floor(slotIndex / 7) + 2
    const row = (slotIndex % 7) + 2
    const dataIndex = slotIndex - offset

    if (dataIndex < 0 || dataIndex >= heatmapDateRange.value.data.length) {
      cells.push({
        key: `placeholder-${slotIndex}`,
        dateKey: '',
        count: 0,
        isPlaceholder: true,
        title: '',
        label: '',
        detail: '',
        color: '',
        style: {
          gridColumn: `${column}`,
          gridRow: `${row}`
        }
      })
      continue
    }

    const [dateKey, count] = heatmapDateRange.value.data[dataIndex]
    const color = resolveHeatmapColor(count, colors, maxCount)
    const label = formatDateLabel(dateKey)
    const activity = describeHeatmapActivity(count, maxCount)

    cells.push({
      key: dateKey,
      dateKey,
      count,
      isPlaceholder: false,
      title: `${label}，${count > 0 ? `请求 ${count} 次` : '暂无请求'}`,
      label,
      detail: count > 0 ? `请求 ${count} 次 · ${activity}` : activity,
      color,
      style: {
        gridColumn: `${column}`,
        gridRow: `${row}`,
        backgroundColor: color,
        '--heatmap-cell-accent': color,
        '--heatmap-cell-hover-shadow': resolveHeatmapCellShadow(color, count)
      }
    })
  }

  return cells
})

const updateHeatmapTooltipPosition = (target: HTMLElement) => {
  if (typeof window === 'undefined') {
    return
  }

  const rect = target.getBoundingClientRect()
  const tooltipWidth = heatmapTooltipRef.value?.offsetWidth ?? 0
  const tooltipHeight = heatmapTooltipRef.value?.offsetHeight ?? 0
  const horizontalPadding = 12
  const left = Math.min(
    window.innerWidth - tooltipWidth / 2 - horizontalPadding,
    Math.max(tooltipWidth / 2 + horizontalPadding, rect.left + rect.width / 2)
  )
  const top = Math.max(tooltipHeight + horizontalPadding, rect.top)

  heatmapTooltipStyle.value = {
    left: `${left}px`,
    top: `${top}px`
  }
}

const handleHeatmapCellEnter = async (cell: HeatmapRenderCell, event: MouseEvent | FocusEvent) => {
  if (cell.isPlaceholder) {
    return
  }

  activeHeatmapCell.value = cell

  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!target) {
    return
  }

  updateHeatmapTooltipPosition(target)
  await nextTick()

  if (activeHeatmapCell.value?.key === cell.key) {
    updateHeatmapTooltipPosition(target)
  }
}

const clearActiveHeatmapCell = () => {
  activeHeatmapCell.value = null
}

const handleHeatmapCellLeave = (cell: HeatmapRenderCell) => {
  if (activeHeatmapCell.value?.key === cell.key) {
    clearActiveHeatmapCell()
  }
}

const heatmapMonthMarkers = computed<HeatmapMonthMarker[]>(() => {
  const markers: HeatmapMonthMarker[] = []
  const offset = heatmapStartOffset.value

  heatmapDateRange.value.data.forEach(([dateKey], dataIndex) => {
    const date = parseDateKey(dateKey)

    if (date.getDate() !== 1) {
      return
    }

    const weekIndex = Math.floor((offset + dataIndex) / 7)
    markers.push({
      key: `${date.getFullYear()}-${date.getMonth()}-${dataIndex}`,
      label: `${date.getMonth() + 1}月`,
      style: {
        gridColumn: `${weekIndex + 2}`,
        gridRow: '1'
      }
    })
  })

  return markers
})


onMounted(() => {
  checkEnvironment()
  syncThemeState()
  scheduleHeatmapContainerWidthSync()

  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    themeObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'data-theme') {
          syncThemeState()
        }
      }
    })

    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    })
  }

  if (typeof ResizeObserver !== 'undefined' && heatmapContainerRef.value) {
    heatmapResizeObserver = new ResizeObserver(() => {
      scheduleHeatmapContainerWidthSync()
    })
    heatmapResizeObserver.observe(heatmapContainerRef.value)
  }

  void loadRequestLogs()
})

onBeforeUnmount(() => {
  themeObserver?.disconnect()
  themeObserver = null
  heatmapResizeObserver?.disconnect()
  heatmapResizeObserver = null

  if (typeof window !== 'undefined' && heatmapResizeFrame) {
    window.cancelAnimationFrame(heatmapResizeFrame)
    heatmapResizeFrame = 0
  }
})

const formatDateLabel = (dateKey: string) => {
  return parseDateKey(dateKey).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
}


const checkForUpdatesManually = async () => {
  if (isCheckingUpdate.value) {
    return
  }

  isCheckingUpdate.value = true
  updateStatus.value = ''
  updateStatusType.value = ''

  try {
    // 走统一更新流：弹窗 + 顶部进度条 + 自动下载
    await checkForUpdates({ forceDialog: true })

    if (updateInfo.value?.version) {
      updateStatus.value = `发现新版本 ${updateInfo.value.version}`
      updateStatusType.value = 'success'
      return
    }

    updateStatus.value = '当前没有可用更新'
    updateStatusType.value = 'success'
  } catch (error) {
    console.error('手动检查更新失败:', error)
    updateStatus.value = '检查更新失败，请稍后重试'
    updateStatusType.value = 'error'
  } finally {
    isCheckingUpdate.value = false
  }
}

const openDebugPanel = async () => {
  try {
    if (environmentDetector.isTauriEnvironment()) {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('open_devtools')
      console.log('开发者工具已打开')
    } else {
      console.log('=== 调试信息 ===')
      console.log('当前环境:', debugInfo.value.environmentType)
      console.log('Tauri 环境:', debugInfo.value.tauriEnv)
      console.log('可用 API:', debugInfo.value.availableApis)
      console.log('设置信息: (已移除详情追踪)')

      if (typeof window !== 'undefined') {
        const event = new KeyboardEvent('keydown', {
          key: 'F12',
          code: 'F12',
          keyCode: 123,
          which: 123,
          bubbles: true
        })
        document.dispatchEvent(event)
      }
    }
  } catch (error) {
    console.error('打开调试面板失败:', error)
  }
}
</script>

<style scoped src="./AboutApp.css"></style>

<style scoped>
.app-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.app-icon-image {
  flex: none;
  width: 40px;
  height: 40px;
}

.app-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  max-inline-size: min(240px, 100%);
}

.update-status {
  min-width: 0;
  font-size: 11px;
  line-height: 1.4;
  text-align: right;
  overflow-wrap: anywhere;
}

.update-status.success {
  color: var(--color-success, #16a34a);
}

.update-status.error {
  color: var(--color-danger, #dc2626);
}
</style>
