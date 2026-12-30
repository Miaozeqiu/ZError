<template>
  <header class="quiz-heading">
    <AgentQuizMark class="heading-mark" />
    <strong :title="title">{{ label.title }}</strong>
    <div class="heading-meta">
      <span v-if="description" class="heading-source" :title="description">{{ description }}</span>
      <span class="heading-stat">{{ stat }}</span>
    </div>
    <button type="button" title="关闭" aria-label="关闭题目" @click="emit('close')">
      <Icon icon="lucide:x" width="17" aria-hidden="true" />
    </button>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { paperLabel } from '../../services/agent/campusPaper'
import AgentQuizMark from './AgentQuizMark.vue'

const props = defineProps<{ title: string; source?: string; stat: string; mode: 'browse' | 'practice' }>()
const emit = defineEmits<{ close: [] }>()
const label = computed(() => props.mode === 'browse' ? paperLabel(props.title) : { title: props.title, type: '' })
const description = computed(() => [label.value.type, props.source].filter(Boolean).join(' · '))
</script>

<style scoped>
.quiz-heading {
  --quiz-icon-size: 34px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas: "mark title close" "mark meta close";
  align-items: center;
  gap: 3px 11px;
  padding: 14px var(--quiz-inset);
  border-bottom: 1px solid var(--quiz-line);
}

.heading-mark { grid-area: mark; }
strong {
  grid-area: title;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-wrap: balance;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 14px;
  font-weight: 550;
  line-height: 1.45;
  color: var(--text-primary);
}

.heading-meta {
  grid-area: meta;
  display: flex;
  align-items: center;
  min-width: 0;
  line-height: 1.4;
  color: var(--text-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.heading-source {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.heading-source + .heading-stat::before { content: '·'; margin-inline: 6px; }
.heading-stat { flex-shrink: 0; }

button {
  grid-area: close;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-inline-end: -5px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}
button:focus-visible { outline: 2px solid currentColor; }
@media (hover: hover) and (pointer: fine) {
  button:hover { background: var(--quiz-line); color: var(--text-primary); }
}
@media (prefers-reduced-motion: no-preference) {
  button:active:not(:focus-visible) { transform: scale(.96); }
}
@container (max-width: 345px) {
  .quiz-heading { grid-template-areas: "mark title close" "mark meta meta"; }
  button { margin-block: -4px; }
}
@container (max-width: 310px) {
  .quiz-heading { --quiz-icon-size: 30px; column-gap: 8px; }
  strong { font-size: 13px; }
  .heading-meta { font-size: 11px; }
}
</style>
