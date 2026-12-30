<template>
  <div ref="root" class="quiz-picker" @keydown.esc="onEscape">
    <button
      ref="trigger"
      type="button"
      class="quiz-jump"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-controls="open ? panelId : undefined"
      :aria-label="`选择题号，当前第 ${index + 1} 题，共 ${total} 题`"
      @click="open ? close(true) : show()"
      @keydown.down.prevent="show"
      @keydown.up.prevent="show"
      @keydown.left.prevent="choose(index - 1)"
      @keydown.right.prevent="choose(index + 1)"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <rect x="1" y="1" width="6" height="6" rx="1.6" />
        <rect x="9" y="1" width="6" height="6" rx="1.6" />
        <rect x="1" y="9" width="6" height="6" rx="1.6" />
        <rect x="9" y="9" width="6" height="6" rx="1.6" />
      </svg>
      <span>{{ index + 1 }}</span><span class="quiz-total">/ {{ total }}</span>
    </button>
    <Transition name="quiz-sheet">
      <!-- 点击题面只收起题号卡，避免把这次点击当成单选作答。 -->
      <div v-if="open" class="quiz-sheet-layer" @click.self="close(true)">
        <section :id="panelId" class="quiz-sheet" role="dialog" aria-label="选择题号" tabindex="-1">
          <header>
            <strong>选择题号</strong>
            <form v-if="total > 25" @submit.prevent="validNumber && choose(Number(draft) - 1)">
              <input ref="input" v-model="draft" type="text" inputmode="numeric" autocomplete="off"
                aria-label="输入题号" :placeholder="`1–${total}`" :aria-invalid="!!draft && !validNumber" />
              <button type="submit" :disabled="!validNumber">跳转</button>
            </form>
            <button v-else type="button" class="quiz-sheet-close" aria-label="关闭题号选择" @click="close(true)">
              <Icon icon="lucide:x" width="15" aria-hidden="true" />
            </button>
          </header>
          <div ref="grid" class="quiz-numbers" :style="{ '--columns': columns }" @keydown="onGridKey">
            <button
              v-for="item in numbers"
              :key="item.i"
              type="button"
              class="quiz-number"
              :class="item.status"
              :aria-current="index === item.i ? 'step' : undefined"
              :aria-label="item.label"
              :tabindex="active === item.i ? 0 : -1"
              @focus="active = item.i"
              @click="choose(item.i)"
            >
              {{ item.i + 1 }}
              <Icon v-if="item.status === 'correct' || item.status === 'wrong'"
                :icon="item.status === 'correct' ? 'lucide:check' : 'lucide:x'" width="10" aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'

const statusLabels = { correct: '回答正确', wrong: '回答错误', answered: '已答', pending: '未答' }
const props = defineProps<{
  index: number
  total: number
  statusAt?: (index: number) => keyof typeof statusLabels
}>()
const emit = defineEmits<{ select: [index: number] }>()
const columns = 5
const panelId = useId()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const grid = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const open = ref(false)
const active = ref(0)
const draft = ref('')
const validNumber = computed(() => /^\d+$/.test(draft.value) && Number(draft.value) >= 1 && Number(draft.value) <= props.total)
const numbers = computed(() => Array.from({ length: props.total }, (_, i) => {
  const status = props.statusAt?.(i)
  return { i, status, label: `第 ${i + 1} 题` + (status ? '，' + statusLabels[status] : '') }
}))

function close(restoreFocus = false) {
  open.value = false
  if (restoreFocus) trigger.value?.focus({ preventScroll: true })
}

function onEscape(event: KeyboardEvent) {
  if (!open.value || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  close(true)
}

function choose(i: number) {
  if (!Number.isInteger(i) || i < 0 || i >= props.total) return
  close(true)
  if (i !== props.index) emit('select', i)
}

function focusNumber(i: number, center = false) {
  const list = grid.value
  const cell = list?.children[i] as HTMLButtonElement | undefined
  if (!list || !cell) return
  cell.focus({ preventScroll: true })
  const bottom = cell.offsetTop + cell.offsetHeight
  if (center) list.scrollTop = cell.offsetTop - (list.clientHeight - cell.offsetHeight) / 2
  else if (cell.offsetTop < list.scrollTop) list.scrollTop = cell.offsetTop
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
}

async function show() {
  active.value = props.index
  draft.value = ''
  open.value = true
  await nextTick()
  if (open.value) focusNumber(props.index, true)
}

function onGridKey(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const i = active.value
  const moves: Record<string, number> = {
    ArrowLeft: i - 1, ArrowRight: i + 1,
    ArrowUp: i - columns, ArrowDown: i + columns,
    Home: 0, End: props.total - 1,
  }
  if (event.key in moves) {
    event.preventDefault()
    focusNumber(moves[event.key])
  } else if (input.value && /^\d$/.test(event.key)) {
    event.preventDefault()
    draft.value = event.key
    input.value.focus()
  }
}

watch([() => props.index, () => props.total], () => close())
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  const onOutside = (event: Event) => {
    if (event.target === window || !root.value?.contains(event.target as Node)) close()
  }
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('focusin', onOutside, true)
  window.addEventListener('blur', onOutside)
  onCleanup(() => {
    document.removeEventListener('pointerdown', onOutside, true)
    document.removeEventListener('focusin', onOutside, true)
    window.removeEventListener('blur', onOutside)
  })
})
</script>

<style scoped>
button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  font: inherit;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
button:focus-visible {
  outline: 1.5px solid var(--muted);
  outline-offset: 1px;
}
input:focus {
  outline: 1px solid var(--line);
  outline-offset: -1px;
}
.quiz-jump {
  height: 32px;
  min-width: 82px;
  gap: 5px;
  padding-inline: 11px;
  background: var(--wash);
  white-space: nowrap;
}
.quiz-jump svg { margin-inline-end: 2px; }
.quiz-total, .quiz-jump svg, .quiz-sheet-close { color: var(--muted); }
.quiz-jump[aria-expanded="true"] { background: var(--line); }
.quiz-sheet-layer {
  position: absolute;
  z-index: 2;
  inset: 0 0 var(--quiz-nav-height);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 10px var(--quiz-inset, 14px) 6px;
  background: color-mix(in srgb, var(--bg-secondary) 48%, transparent);
}
.quiz-sheet {
  max-height: 100%;
  width: min(100%, 320px);
  outline: none;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 10px 12px 12px;
  border: 1px solid var(--context-menu-divider-bg);
  border-radius: 15px;
  background: var(--bg-secondary);
  box-shadow: 0 2px 4px -1px var(--context-menu-shadow), 0 6px 16px -4px var(--context-menu-shadow);
  transform-origin: bottom center;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 2px 7px 4px;
}
strong { font-size: 13px; font-weight: 550; }
.quiz-sheet-close { width: 26px; height: 26px; margin-inline-end: -4px; }
form { display: flex; align-items: center; gap: 5px; font-size: 12px; }
input {
  width: 66px;
  height: 26px;
  padding-inline: 4px;
  box-sizing: border-box;
  border: 0;
  border-radius: 7px;
  background: var(--wash);
  color: inherit;
  text-align: center;
  font: inherit;
}
form button { height: 26px; padding-inline: 5px; }
form button:disabled { opacity: .45; cursor: default; }
.quiz-numbers {
  display: grid;
  grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
  grid-auto-rows: 35px;
  gap: 7px;
  position: relative;
  padding: 3px;
  margin: -3px;
  max-height: 203px;
  box-sizing: content-box;
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: auto;
  scrollbar-color: auto;
}
.quiz-numbers::-webkit-scrollbar { width: 5px; }
.quiz-numbers::-webkit-scrollbar-track { background: transparent; }
.quiz-numbers::-webkit-scrollbar-thumb { background: var(--custom-scrollbar-thumb); border-radius: 4px; }
.quiz-number {
  position: relative;
  background: var(--wash);
  font-variant-numeric: tabular-nums;
}
.quiz-number[aria-current] {
  background: color-mix(in srgb, #ffb523 19%, var(--bg-secondary));
  box-shadow: inset 0 0 0 1.5px #ecaa32;
  font-weight: 600;
}
.quiz-number.correct { --status: var(--right); }
.quiz-number.wrong { --status: var(--wrong); }
.quiz-number:is(.correct,.wrong) {
  color: var(--status);
  background: color-mix(in srgb, var(--status) 10%, var(--bg-secondary));
}
.quiz-number svg { position: absolute; right: 3px; bottom: 2px; stroke-width: 3; }
.quiz-number.answered::after {
  content: '';
  position: absolute;
  right: 5px;
  bottom: 5px;
  background: var(--muted);
  border-radius: 50%;
  width: 4px;
  height: 4px;
}

@container (max-width: 315px) {
  .quiz-jump { min-width: 0; font-size: 12px; padding-inline: 8px; gap: 4px; }
}
@media (hover: hover) and (pointer: fine) {
  button:enabled:hover:not([aria-current], .correct, .wrong) { background: var(--line); color: var(--text-primary); }
  .quiz-number:is(.correct, .wrong):hover:not([aria-current]) { box-shadow: inset 0 0 0 1px var(--status); }
}
@media (prefers-reduced-motion: no-preference) {
  .quiz-sheet-enter-active { transition: opacity 135ms ease-out; }
  .quiz-sheet-leave-active { transition: opacity 90ms ease-out; pointer-events: none; }
  .quiz-sheet-enter-from, .quiz-sheet-leave-to { opacity: 0; }
  .quiz-sheet-enter-active .quiz-sheet { transition: transform 135ms cubic-bezier(.18,.8,.22,1); }
  .quiz-sheet-leave-active .quiz-sheet { transition: transform 90ms ease-out; }
  .quiz-sheet-enter-from .quiz-sheet, .quiz-sheet-leave-to .quiz-sheet { transform: translateY(5px) scale(.97); }
  button:enabled:active:not(:focus-visible) { transform: scale(.97); }
}
@media (forced-colors: active) {
  input { border: 1px solid ButtonText; }
  .quiz-number[aria-current] { border: 2px solid Highlight; }
  .quiz-number:not([aria-current]) { border: 1px solid ButtonText; }
}
</style>
