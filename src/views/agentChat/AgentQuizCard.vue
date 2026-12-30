<template>
  <button class="quiz-entry" type="button" :aria-expanded="open" :title="title">
    <span class="quiz-entry-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
        <rect x="3" y="3" width="15" height="18" rx="3" transform="rotate(-10 10.5 12)" opacity=".35" />
        <path fill-rule="evenodd" d="M9 2h9a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Zm1 5a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2Zm0 4a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2Zm0 4a1 1 0 0 0 0 2h4a1 1 0 0 0 0-2Z" />
      </svg>
    </span>
    <span class="quiz-entry-body">
      <span class="quiz-entry-title">{{ title }}</span>
      <span class="quiz-entry-meta">{{ meta }}</span>
    </span>
    <svg class="quiz-entry-pane" viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <rect x="2" y="3" width="16" height="14" rx="3" stroke="currentColor" stroke-width="1.5" />
      <path v-if="open" d="M11 3h4a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-4Z" fill="currentColor" />
      <path v-else d="M12 3v14" stroke="currentColor" stroke-width="1.5" />
    </svg>
  </button>
</template>

<script setup lang="ts">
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

.quiz-entry-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  color: #e99a18;
  background: color-mix(in srgb, #ffb523 15%, var(--bg-secondary));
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

.quiz-entry-pane { color: var(--text-secondary); }
.quiz-entry[aria-expanded="true"] .quiz-entry-pane { color: var(--text-primary); }

.quiz-entry:focus-visible {
  outline: 2px solid var(--text-tertiary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .quiz-entry:hover {
    background: color-mix(in srgb, var(--text-primary) 5%, var(--bg-secondary));
  }
  .quiz-entry:hover .quiz-entry-pane { color: var(--text-primary); }
}

@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
  .quiz-entry:not(:focus-visible) {
    transition: transform 120ms var(--disclosure-feedback), background-color 120ms ease;
  }
  .quiz-entry:active:not(:focus-visible) { transform: scale(.985); }
}

@media (prefers-reduced-motion: reduce), (forced-colors: active) {
  .quiz-entry, .quiz-entry * { transition: none; }
}

@media (forced-colors: active) {
  .quiz-entry { border: 1px solid ButtonText; }
}
</style>
