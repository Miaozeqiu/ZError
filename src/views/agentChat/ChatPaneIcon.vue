<template>
  <svg class="chat-pane-icon" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-width="1.25" aria-hidden="true">
    <g :transform="side === 'right' ? 'translate(20 0) scale(-1 1)' : undefined">
      <path v-if="expanded" d="M8 3.5H5.5a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3H8Z" fill="currentColor" fill-opacity=".24" />
      <rect x="2.5" y="3.5" width="15" height="13" rx="3" stroke="currentColor" />
      <path :d="expanded ? 'M8 3.5v13' : 'M6 7v6'" stroke="currentColor" stroke-linecap="round" />
    </g>
  </svg>
</template>

<script setup lang="ts">
defineProps<{ side: 'left' | 'right'; expanded: boolean }>()
</script>

<style scoped>
.chat-pane-icon {
  display: block;
  color: var(--text-secondary);
}
</style>
