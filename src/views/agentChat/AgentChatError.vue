<template>
  <div v-if="needsModel || needsKey" class="setup-notice" role="status">
    <span class="setup-icon" :class="{ 'is-key': needsKey }" aria-hidden="true">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
        <path v-if="needsModel" d="
          M9.8 3.6c.6 0 1 .4 1.1 1 1 4.8 3 6.8 7.8 7.8a1.12 1.12 0 0 1 0 2.2
          c-4.8 1-6.8 3-7.8 7.8a1.12 1.12 0 0 1-2.2 0c-1-4.8-3-6.8-7.8-7.8a1.12 1.12 0 0 1 0-2.2
          c4.8-1 6.8-3 7.8-7.8.1-.6.5-1 1.1-1Z
          M18.3 1.2a.7.7 0 0 1 1.4 0q.6 3 3.6 3.6a.7.7 0 0 1 0 1.4q-3 .6-3.6 3.6a.7.7 0 0 1-1.4 0q-.6-3-3.6-3.6a.7.7 0 0 1 0-1.4q3-.6 3.6-3.6Z" />
        <path v-else fill-rule="evenodd" d="
          M8.5 10.9a7.2 7.2 0 1 1 4.6 4.6l-2 2a1.5 1.5 0 0 1-1.06.44H8v1.56A1.5 1.5 0 0 1 6.5 21H5l-1 1H2.5a1 1 0 0 1-1-1v-2.48a2 2 0 0 1 .59-1.41Z
          M19 7a2 2 0 1 0-4 0 2 2 0 1 0 4 0Z" />
      </svg>
    </span>
    <div class="setup-copy">
      <strong v-if="needsModel">还没选择模型</strong>
      <strong v-else>当前平台需要 <span class="key-label">API Key</span></strong>
      <span v-if="needsModel">选好后，发送「继续」即可。</span>
      <span v-else>请填写密钥，或<button type="button" class="switch-model" @click="emit('open-model')">换个模型</button>。</span>
    </div>
    <button type="button" class="setup-action" @click="needsModel ? emit('open-model') : openKeySettings()">
      {{ needsModel ? '选择模型' : '模型设置' }}
      <Icon icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" />
    </button>
  </div>
  <template v-else>
    <div class="chat-error">{{ message }}</div>
    <ModelResponseHint :message="message" />
  </template>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue/offline'
import ModelResponseHint from '../../components/ui/ModelResponseHint.vue'
import { AGENT_MODEL_REQUIRED, PLATFORM_KEY_REQUIRED } from '../../services/model/setupErrors'

const props = defineProps<{ message: string }>()
const emit = defineEmits<{ 'open-model': [] }>()
const needsModel = computed(() => props.message === AGENT_MODEL_REQUIRED)
const needsKey = computed(() => props.message === PLATFORM_KEY_REQUIRED)

function openKeySettings() {
  window.dispatchEvent(new CustomEvent('navigate-tab', { detail: 'settings' }))
  window.dispatchEvent(new CustomEvent('open-model-settings', { detail: 'agent' }))
}
</script>

<style scoped>
.setup-notice {
  --action-color: color-mix(in srgb, var(--color-primary) 70%, var(--text-primary));
  container-type: inline-size;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  max-width: 408px;
  padding: 13px 14px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 9%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--text-primary) 2.5%, transparent);
  color: var(--text-primary);
}

.setup-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  color: #3885ff;
  background: color-mix(in srgb, currentColor 11%, transparent);
}

.setup-icon.is-key {
  color: #18b887;
}

.setup-icon svg {
  filter: drop-shadow(0 3px 3px color-mix(in srgb, currentColor 22%, transparent));
}

.setup-copy {
  display: grid;
  gap: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--assistant-meta-color, var(--text-tertiary));
  overflow-wrap: anywhere;
}

.setup-copy strong {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
}

.setup-notice button {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--action-color);
  font: inherit;
  cursor: pointer;
}

.setup-notice button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.setup-notice .setup-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 32px;
  padding: 0 9px 0 13px;
  border-radius: 20px;
  background: color-mix(in srgb, var(--color-primary) 9%, transparent);
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
  transition: background-color 120ms ease;
}

.setup-notice .setup-action:hover {
  background: color-mix(in srgb, var(--color-primary) 15%, transparent);
}

.setup-notice .setup-action:active {
  background: color-mix(in srgb, var(--color-primary) 21%, transparent);
}

.key-label, .switch-model { white-space: nowrap; }
.switch-model:hover { text-decoration: underline; }
.switch-model:active { opacity: .75; }

@container (max-width: 340px) {
  .setup-icon { align-self: start; }
  .setup-copy, .setup-notice .setup-action { grid-column: 2 / -1; }
  .setup-notice .setup-action { justify-self: start; }
}

@container (max-width: 198px) {
  .setup-icon { display: none; }
  .setup-copy, .setup-notice .setup-action { grid-column: 1 / -1; }
}

.chat-error {
  font-size: 12px;
  color: var(--color-error, #dc2626);
  overflow-wrap: anywhere;
}
</style>
