<template>
  <button
    ref="trigger" v-bind="$attrs" class="date-trigger" type="button" aria-haspopup="dialog"
    :aria-label="`${label}，${modelValue}`" :aria-expanded="open" :aria-controls="open ? calendarId : undefined"
    @click="open ? close() : show()" @keydown.down.prevent="show"
  >
    <span>{{ modelValue.replaceAll('-', '/') }}</span>
    <Icon icon="lucide:calendar-days" width="15" height="15" aria-hidden="true" />
  </button>

  <Teleport to="body">
    <div v-if="open" :id="calendarId" ref="calendar" class="date-calendar" role="dialog" :aria-label="label"
      :style="position" @keydown.esc.stop.prevent="close(true)" @keydown.tab="leaveCalendar">
      <header class="date-header">
        <button type="button" aria-label="上一月" :disabled="Boolean(min && visibleMonth <= min.slice(0, 7))" @click="changeMonth(-1)">
          <Icon icon="lucide:chevron-left" width="16" height="16" aria-hidden="true" />
        </button>
        <span aria-live="polite">{{ monthFormat.format(monthStart) }}</span>
        <button type="button" aria-label="下一月" :disabled="visibleMonth >= max.slice(0, 7)" @click="changeMonth(1)">
          <Icon icon="lucide:chevron-right" width="16" height="16" aria-hidden="true" />
        </button>
      </header>
      <div class="date-grid">
        <span v-for="weekday in weekdays" :key="weekday" class="date-weekday" aria-hidden="true">{{ weekday }}</span>
        <template v-for="day in days" :key="day.key">
          <button v-if="day.inMonth" type="button" class="date-day" :data-date="day.key"
            :aria-label="day.key" :aria-pressed="day.key === modelValue" :disabled="day.disabled"
            :tabindex="day.key === focusedDate ? 0 : -1" @focus="focusedDate = day.key"
            @click="select(day.key)" @keydown="navigateDays">{{ day.number }}</button>
          <span v-else aria-hidden="true"></span>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, type CSSProperties } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { offsetDays, usageDate, usageDateKey } from './usageDates'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ label: string; modelValue: string; min?: string; max: string }>()
const emit = defineEmits<{ 'update:modelValue': [date: string] }>()
const calendarId = useId()
const open = ref(false)
const trigger = ref<HTMLButtonElement>()
const calendar = ref<HTMLElement>()
const position = ref<CSSProperties>({})
const focusedDate = ref(props.modelValue)
const visibleMonth = computed(() => focusedDate.value.slice(0, 7))
const monthStart = computed(() => usageDate(`${visibleMonth.value}-01`))
const monthFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' })
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const dayOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

function limitDate(key: string) {
  if (props.min && key < props.min) return props.min
  return key > props.max ? props.max : key
}

const days = computed(() => {
  const start = monthStart.value
  const offset = (start.getDay() + 6) % 7
  return Array.from({ length: 42 }, (_, index) => {
    const date = offsetDays(start, index - offset)
    const key = usageDateKey(date)
    return { key, number: date.getDate(), inMonth: date.getMonth() === start.getMonth(), disabled: key !== limitDate(key) }
  })
})

function close(restoreFocus = false) {
  open.value = false
  if (restoreFocus) trigger.value?.focus({ preventScroll: true })
}

async function focusDay(key: string) {
  focusedDate.value = limitDate(key)
  await nextTick()
  calendar.value?.querySelector<HTMLButtonElement>(`[data-date="${focusedDate.value}"]`)?.focus({ preventScroll: true })
}

async function show() {
  if (open.value) return
  focusedDate.value = limitDate(props.modelValue)
  position.value = { visibility: 'hidden' }
  open.value = true
  await nextTick()
  if (!calendar.value || !trigger.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const { width, height } = calendar.value.getBoundingClientRect()
  const below = anchor.bottom + 6
  const top = height > window.innerHeight - below - 8 && anchor.top > window.innerHeight - anchor.bottom
    ? anchor.top - height - 6 : below
  position.value = {
    left: `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`,
    top: `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`,
  }
  await focusDay(focusedDate.value)
}

function changeMonth(offset: number) {
  const date = usageDate(focusedDate.value)
  const month = new Date(monthStart.value)
  month.setMonth(month.getMonth() + offset)
  const lastDay = new Date(month)
  lastDay.setMonth(lastDay.getMonth() + 1, 0)
  month.setDate(Math.min(date.getDate(), lastDay.getDate()))
  focusedDate.value = limitDate(usageDateKey(month))
}

function navigateDays(event: KeyboardEvent) {
  const offset = dayOffsets[event.key]
  if (offset !== undefined) {
    event.preventDefault()
    void focusDay(usageDateKey(offsetDays(usageDate(focusedDate.value), offset)))
  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
    event.preventDefault()
    changeMonth((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1))
    void focusDay(focusedDate.value)
  }
}

function select(key: string) {
  emit('update:modelValue', key)
  close(true)
}

function leaveCalendar(event: KeyboardEvent) {
  const controls = calendar.value?.querySelectorAll('button:not(:disabled):not([tabindex="-1"])')
  if (!controls?.length) return
  if (event.target === controls[event.shiftKey ? 0 : controls.length - 1]) close(true)
}

function dismissOutside(event: Event) {
  if (event.target instanceof Node && (trigger.value?.contains(event.target) || calendar.value?.contains(event.target))) return
  close()
}

watch(open, (shown, _, onCleanup) => {
  if (!shown) return
  const resize = () => close(true)
  document.addEventListener('pointerdown', dismissOutside, true)
  document.addEventListener('focusin', dismissOutside, true)
  window.addEventListener('scroll', dismissOutside, true)
  window.addEventListener('resize', resize)
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside, true)
    document.removeEventListener('focusin', dismissOutside, true)
    window.removeEventListener('scroll', dismissOutside, true)
    window.removeEventListener('resize', resize)
  })
})
</script>

<style scoped>
.date-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  min-height: 34px;
  padding: 0 10px;
  border: 1px solid var(--profile-line);
  border-radius: 9px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

.date-trigger svg, .date-weekday { color: var(--text-tertiary); }
.date-trigger:hover, .date-trigger[aria-expanded="true"] { border-color: var(--form-input-hover-border, var(--border-focus)); }

.date-calendar {
  box-sizing: border-box;
  position: fixed;
  z-index: 12000;
  width: min(274px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 10px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
  border-radius: 13px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 8px 28px #0002;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.date-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-weight: 650; }
.date-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; text-align: center; }
.date-weekday { padding: 4px 0; font-size: 12px; }
.date-calendar button {
  display: grid;
  place-items: center;
  min-height: 30px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.date-header button { width: 30px; }
.date-calendar button:hover:not(:disabled) { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.date-calendar button[aria-pressed="true"] { background: var(--text-primary); color: var(--bg-secondary); font-weight: 650; }
.date-calendar button[aria-pressed="true"]:hover { background: var(--text-primary); }
.date-calendar button:disabled { opacity: .32; cursor: default; }
.date-calendar button:focus-visible { outline: 2px solid var(--border-focus); outline-offset: -2px; }
</style>
