<template>
  <div class="segmented-control" role="radiogroup" :aria-label="label"
    :style="{ '--segment-count': options.length, '--segment-index': selectedIndex }">
    <span v-if="selectedIndex >= 0" class="segmented-indicator" aria-hidden="true"></span>
    <label v-for="option in options" :key="option.value" class="segmented-option">
      <input v-model="selected" type="radio" :name="groupName" :value="option.value" />
      <span class="segmented-label">
        <slot name="icon" :option="option" />
        <span class="segmented-text" :data-label="option.label">{{ option.label }}</span>
      </span>
    </label>
  </div>
</template>

<script setup lang="ts" generic="Value extends string">
import { computed, useId } from 'vue'

const props = defineProps<{
  label: string
  options: readonly { value: Value; label: string }[]
}>()

const selected = defineModel<Value>({ required: true })
const groupName = useId()
const selectedIndex = computed(() => props.options.findIndex(option => option.value === selected.value))
</script>

<style scoped>
.segmented-control {
  --segment-padding: var(--segmented-padding, 3px);
  --segment-radius: var(--segmented-radius, 8px);
  position: relative;
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  flex: none;
  width: max-content;
  padding: var(--segment-padding);
  border-radius: var(--segment-radius);
  background: var(--segmented-background, var(--platform-toggle-bg));
}

.segmented-option {
  position: relative;
  min-width: 3.6em;
  font-size: var(--segmented-font-size, 14px);
}

.segmented-option input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
}

.segmented-label {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: var(--segmented-option-height, auto);
  padding: var(--segmented-option-padding, 0.15rem 0.45rem);
  border-radius: calc(var(--segment-radius) - var(--segment-padding));
  color: var(--segmented-color, var(--text-secondary));
  font-weight: var(--segmented-font-weight, 400);
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  transition: color 150ms ease;
}

/* 预留选中时的字宽，切换到 Agent 等英文选项时滑轨宽度不变。 */
.segmented-text::after {
  content: attr(data-label);
  display: block;
  height: 0;
  visibility: hidden;
  font-weight: var(--segmented-selected-font-weight, 600);
}

input:checked + .segmented-label {
  color: var(--text-primary);
  font-weight: var(--segmented-selected-font-weight, 600);
}

input:focus-visible + .segmented-label {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.segmented-indicator {
  position: absolute;
  inset: var(--segment-padding) auto var(--segment-padding) var(--segment-padding);
  width: calc((100% - 2 * var(--segment-padding)) / var(--segment-count));
  border-radius: calc(var(--segment-radius) - var(--segment-padding));
  background: var(--platform-toggle-slider);
  box-shadow: var(--segmented-shadow, none);
  transform: translateX(calc(var(--segment-index) * 100%));
  transition: transform 220ms cubic-bezier(0.4, 0, 0.2, 1);
  pointer-events: none;
}

[data-theme="dark"] .segmented-indicator { background: #383838; }

@media (prefers-reduced-motion: reduce) {
  .segmented-indicator, .segmented-label { transition: none; }
}
</style>
