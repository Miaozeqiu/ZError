<template>
  <button ref="button" type="button" class="dialog-close" :aria-label="label" :title="label">
    <Icon icon="lucide:x" width="18" height="18" aria-hidden="true" />
  </button>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'

withDefaults(defineProps<{ label?: string }>(), { label: '关闭' })
const button = ref<HTMLButtonElement>()
defineExpose({ focus: (options?: FocusOptions) => button.value?.focus(options) })
</script>

<style scoped>
.dialog-close {
  flex: none;
  align-self: start;
  display: grid;
  place-items: center;
  width: var(--close-size, 32px);
  height: var(--close-size, 32px);
  padding: 0;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
  color: var(--platform-config-dialog-close-text);
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.dialog-close:enabled:hover {
  background: var(--platform-config-dialog-close-hover-bg);
  color: var(--platform-config-dialog-close-hover-text);
}

.dialog-close:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.dialog-close:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

:where(html[data-motion="on"]) .dialog-close {
  transition: background-color 150ms ease, color 150ms ease, transform 100ms ease;
}

:where(html[data-motion="on"]) .dialog-close:enabled:active {
  transform: scale(0.96);
}
</style>
