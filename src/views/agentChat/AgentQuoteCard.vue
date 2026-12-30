<template>
  <div ref="card" class="quote-card" :class="{ 'is-compact': compact, 'is-clickable': canOpen }">
    <component
      :is="canOpen ? 'button' : 'div'"
      class="quote-card-main"
      :type="canOpen ? 'button' : undefined"
      :aria-label="option ? (canOpen ? `返回原题，选项 ${option.key}，${text}` : undefined) : '查看引用原文'"
      :aria-expanded="option ? undefined : preview"
      :aria-haspopup="option ? undefined : 'dialog'"
      @click="open"
    >
      <Icon icon="lucide:quote" width="14" height="14" aria-hidden="true" />
      <span class="quote-card-text">
        <span class="quote-card-label">{{ option ? '选项 ' + option.key : '文字引用' }}</span>
        <span class="quote-card-content" dir="auto">{{ text }}</span>
        <span v-if="!compact && option" class="quote-card-question">{{ option.question }}</span>
      </span>
    </component>
    <button
      v-if="removable"
      class="attachment-corner-remove"
      type="button"
      :aria-label="option ? `移除选项 ${option.key} 的引用` : '移除文字引用'"
      @click="emit('remove')"
    >
      <Icon icon="lucide:x" width="10" height="10" aria-hidden="true" />
    </button>
    <AgentQuotePreview v-if="preview && card" :anchor="card" :text="text" @close="preview = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { AgentChatQuote } from '../../services/agent/chat'
import '../../utils/ui/agentIcons'
import { openQuizReview, quizCardForReview } from './useAgentChatPanes'
import AgentQuotePreview from './AgentQuotePreview.vue'

const props = defineProps<{ quote: AgentChatQuote; removable?: boolean; compact?: boolean }>()
const emit = defineEmits<{ remove: [] }>()
const card = ref<HTMLElement>()
const preview = ref(false)
const option = computed(() => typeof props.quote === 'string' ? null : props.quote)
const text = computed(() => typeof props.quote === 'string' ? props.quote : props.quote.text)
const canOpen = computed(() => !option.value || Boolean(quizCardForReview(option.value, option.value)))
const open = () => {
  if (!option.value) preview.value = !preview.value
  else if (canOpen.value) openQuizReview(option.value, option.value)
}
</script>

<style scoped>
.quote-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  width: min(400px, 100%);
  box-sizing: border-box;
  border-radius: 10px;
  padding: 2px;
  background: var(--bg-tertiary, #e8e8ed);
  color: var(--text-primary);
}

.quote-card-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-align: start;
}

.quote-card.is-compact {
  flex: 0 0 min(220px, 100%);
  height: var(--composer-attachment-height, 56px);
  border: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}

.is-compact .quote-card-main {
  gap: 6px;
  padding: 3px 5px 3px 7px;
}

.is-compact .quote-card-text {
  gap: 1px;
}

.is-compact .quote-card-label {
  line-height: 1.15;
}

.quote-card-content {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  line-height: 1.35;
}

.is-compact .quote-card-content {
  line-height: 1.18;
}

.quote-card-main > svg {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.quote-card-text {
  display: grid;
  gap: 2px;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.quote-card-label,
.quote-card-question {
  color: var(--text-secondary);
  font-size: 11px;
}

.quote-card-question {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

button.quote-card-main {
  cursor: pointer;
}

.quote-card-main:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--text-primary) 42%, transparent);
  outline-offset: -2px;
}

@media (hover: hover) {
  .quote-card.is-clickable:has(.quote-card-main:hover) {
    background: color-mix(in srgb, var(--text-primary) 8%, var(--bg-secondary, #fff));
  }
}
</style>
