<template>
  <header class="workspace-heading">
    <h1>{{ title }}</h1>
    <slot />
  </header>
</template>

<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<style scoped>
.workspace-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 44px;
  min-height: 44px;
  box-sizing: border-box;
  padding-inline: 14px 12px;
  gap: 8px;
}

h1 {
  margin: 0;
  color: var(--text-primary);
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.workspace-heading :slotted(.icon-action-btn) {
  width: 28px;
  height: 28px;
  border-radius: 7px;
}

.workspace-heading :slotted(.icon-action-btn:focus-visible) {
  outline: 2px solid var(--border-focus);
  outline-offset: -2px;
}
</style>
