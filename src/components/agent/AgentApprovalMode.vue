<template>
  <div ref="picker" class="approval-picker" @keydown.esc.stop.prevent="close" @focusout="onFocusOut">
    <button ref="trigger" type="button" class="approval-trigger" :class="{ automatic }"
      :title="label" :aria-label="'操作权限，' + label" aria-haspopup="menu" :aria-expanded="open"
      @click="open ? close() : show()" @keydown.down.prevent="show()" @keydown.up.prevent="show()">
      <Icon icon="lucide:shield" width="15" height="15" aria-hidden="true" />
      <span>{{ label }}</span>
      <Icon class="chevron" icon="lucide:chevron-down" width="12" height="12" aria-hidden="true" />
    </button>
    <div v-if="open" class="approval-menu" role="menu" aria-label="当前对话的操作权限"
      :style="{ '--anchor': anchor + 'px' }" @keydown.down.prevent="move" @keydown.up.prevent="move">
      <p>当前对话的操作权限</p>
      <button v-for="option in options" :key="option.label" type="button" role="menuitemradio"
        :aria-checked="automatic === option.auto" :class="{ automatic: option.auto }" @click="select(option.auto)">
        <span>{{ option.label }}</span>
        <Icon v-if="automatic === option.auto" icon="lucide:check" width="16" height="16" aria-hidden="true" />
        <small>{{ option.description }}</small>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { activeChatId, ensureNewChatDraft } from '../../services/agent/chatStore'
import { approvesAutomatically, setAutomaticApproval } from '../../services/agent/agentApproval'

const options = [
  { auto: false, label: '请求批准', description: '需要确认时询问你，已授权的操作除外。' },
  { auto: true, label: '帮我批准', description: '完全访问，自动批准后续的提交、删除、同意协议等操作。' },
]
const automatic = computed(() => approvesAutomatically(activeChatId.value))
const label = computed(() => options[automatic.value ? 1 : 0].label)
const picker = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const open = ref(false)
const anchor = ref(0)

async function show() {
  anchor.value = trigger.value?.offsetLeft ?? 0
  open.value = true
  await nextTick()
  picker.value?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
}
function close() {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}
function select(enabled: boolean) {
  setAutomaticApproval(activeChatId.value || ensureNewChatDraft().id, enabled)
  close()
}
function move() {
  picker.value?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:focus)')?.focus()
}
function onFocusOut(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !picker.value?.contains(event.relatedTarget)) open.value = false
}
watch(activeChatId, () => { open.value = false })
watch(open, (visible, _, cleanup) => {
  if (!visible) return
  const outside = (event: PointerEvent) => {
    if (event.target instanceof Node && !picker.value?.contains(event.target)) open.value = false
  }
  document.addEventListener('pointerdown', outside, true)
  cleanup(() => document.removeEventListener('pointerdown', outside, true))
})
</script>

<style scoped>
.approval-picker { flex: none; }
button { border: 0; background: transparent; font: inherit; color: var(--text-primary); cursor: pointer; }
.approval-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  border-radius: 14px;
  height: 30px;
  font-size: 13px;
  color: var(--text-secondary);
}
.approval-menu {
  position: absolute;
  bottom: calc(100% + 7px);
  left: clamp(0px, var(--anchor), 100% - 284px);
  z-index: 2;
  box-sizing: border-box;
  width: min(284px, 100%);
  padding: 6px;
  background: var(--bg-secondary);
  border: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
  box-shadow: 0 4px 18px rgb(0 0 0 / 12%);
  border-radius: 16px;
}
.approval-menu p { margin: 6px 10px; font-size: 12px; color: var(--text-secondary); }
.approval-menu button {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 3px;
  align-items: center;
  width: 100%;
  padding: 8px 10px;
  border-radius: 10px;
  font-size: 14px;
  text-align: left;
}
.approval-menu small { grid-column: 1 / -1; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
.automatic { color: color-mix(in srgb, #ef8116 78%, var(--text-primary)); }
button:hover, .approval-trigger[aria-expanded="true"], .approval-menu button:focus-visible {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
@container (max-width: 410px) {
  .approval-trigger span, .chevron { display: none; }
}
</style>
