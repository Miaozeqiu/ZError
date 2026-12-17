<template>
  <button
    type="button"
    class="entry"
    :class="{ child: depth, expanded }"
    :style="{ '--indent': Math.min(depth, 5) }"
    :aria-current="activeId === node.id ? 'true' : undefined"
    :aria-expanded="node.children.length ? expanded : undefined"
    :title="node.name"
    @click="activeId === node.id ? emit('select', '') : emit('select', node.name, node.id)"
  >
    <span v-if="!depth" class="number">{{ number }}</span>
    <i v-else :class="{ studied: node.stats.progress > 0, strong: node.stats.progress >= 0.7 }" />
    <span class="name">{{ node.name }}</span>
    <Icon v-if="node.children.length" icon="lucide:chevron-right" width="14" />
  </button>
  <div v-if="node.children.length" class="branch" :class="{ open: expanded }" :inert="expanded ? undefined : true">
    <div class="children">
      <template v-if="visited">
        <StudyOutlineEntry
          v-for="child in node.children"
          :key="child.id"
          :node="child"
          :depth="depth + 1"
          :active-id="activeId"
          :path="path"
          @select="forwardSelection"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { StudyGraphNode } from '../../utils/study/studyGraph'

const props = defineProps<{
  node: StudyGraphNode
  depth: number
  number?: string
  activeId?: string
  path: Set<string>
}>()
const emit = defineEmits<{ select: [name: string, id?: string] }>()
const forwardSelection = (name: string, id?: string) => emit('select', name, id)
const expanded = computed(() => props.path.has(props.node.id))
// Mount a branch on first use and keep it available for interrupted transitions.
const visited = ref(expanded.value)
watch(expanded, open => { if (open) visited.value = true })
</script>

<style scoped>
.entry {
  display: flex;
  align-items: center;
  gap: 10px;
  border: none;
  background: transparent;
  border-radius: 8px;
  width: 100%;
  color: var(--text-primary);
  text-align: left;
  font-size: 14px;
  line-height: 21px;
  margin: 0 0 2px;
  padding: 11px;
}

.number, svg { color: var(--text-secondary); flex-shrink: 0; }
.number { width: 18px; font-size: 12px; font-variant-numeric: tabular-nums; }
.name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.child {
  position: relative;
  padding: 8px 9px 8px calc(22px + var(--indent) * 16px);
  font-size: 13px;
  font-weight: 400;
  color: color-mix(in srgb, var(--text-primary) 78%, transparent);
}

.child::before {
  position: absolute;
  content: '';
  left: calc(4px + var(--indent) * 16px);
  inset-block: -1px;
  border-left: 1px solid var(--study-line);
}

.child i { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--text-light); }
.child i.studied { background: color-mix(in srgb, var(--study-green) 50%, transparent); }
.child i.strong { background: var(--study-green); }
button:hover { background: var(--hover-bg); }
button:focus-visible { outline: 2px solid var(--border-focus); }

.entry[aria-current] {
  color: var(--text-primary);
  background: var(--nav-item-bg-active);
  font-weight: 600;
}

.branch {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
}

.children { min-height: 0; overflow: clip; }
.branch.open { grid-template-rows: 1fr; opacity: 1; }
.expanded svg { transform: rotate(90deg); }

@media (prefers-reduced-motion: no-preference) {
  .branch { transition: grid-template-rows 200ms ease-out, opacity 140ms ease-out; }
  .entry svg { transition: transform 200ms ease-out; }
}

@container study (max-width: 850px) {
  .entry { font-size: 13px; gap: 6px; padding-block: 8px; }
}
</style>
