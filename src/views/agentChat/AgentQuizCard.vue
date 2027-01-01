<template>
  <button class="quiz-entry" type="button" :aria-expanded="open" :title="title">
    <AgentQuizMark />
    <span class="quiz-entry-body">
      <span class="quiz-entry-title">{{ title }}</span>
      <span class="quiz-entry-meta">{{ meta }}</span>
    </span>
    <ChatPaneIcon side="right" :expanded="open" />
  </button>
</template>

<script setup lang="ts">
import AgentQuizMark from './AgentQuizMark.vue'
import ChatPaneIcon from './ChatPaneIcon.vue'

defineProps<{ title: string; meta: string; open: boolean }>()
</script>

<style scoped>
.quiz-entry {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: min(100%, 408px);
  padding: 12px 14px;
  margin-block: 2px;
  border: 0;
  border-radius: 14px;
  background: var(--bg-secondary);
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--text-primary) 8%, transparent),
    0 2px 5px rgb(0 0 0 / 5%);
  color: var(--text-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
  -webkit-user-select: none;
  user-select: none;
}

.quiz-entry[aria-expanded="true"] {
  background: color-mix(in srgb, var(--text-primary) 3%, var(--bg-secondary));
}

.quiz-entry-body {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.quiz-entry-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}

.quiz-entry-meta {
  color: var(--assistant-meta-color, var(--text-tertiary));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
}

.quiz-entry:focus-visible {
  outline: 2px solid var(--text-tertiary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .quiz-entry:hover {
    background: color-mix(in srgb, var(--text-primary) 5%, var(--bg-secondary));
  }
}

@media (forced-colors: none) {
  :where(html[data-motion="on"]) {
    .quiz-entry:not(:focus-visible) {
      transition: transform 120ms var(--disclosure-feedback), background-color 120ms ease;
    }
    .quiz-entry:active:not(:focus-visible) { transform: scale(.985); }
  }
}

:where(html[data-motion="reduced"]) {
  .quiz-entry, .quiz-entry * { transition: none; }
}

@media (forced-colors: active) {
  .quiz-entry, .quiz-entry * { transition: none; }
  .quiz-entry { border: 1px solid ButtonText; }
}
</style>
