<template>
  <aside ref="outline" class="outline">
    <div class="heading">
      <h2>章节目录</h2>
      <button type="button" :aria-pressed="!active" @click="emit('select', '')">全部</button>
    </div>
    <div v-if="!chapters.length" class="empty">{{ emptyText }}</div>
    <StudyOutlineEntry
      v-for="{ node, number } in chapters"
      :key="node.id"
      :node="node"
      :number="number"
      :depth="0"
      :active-id="active?.id"
      :path="activePath"
      @select="forwardSelection"
    />
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import StudyOutlineEntry from './StudyOutlineEntry.vue'
import type { StudyGraphNode } from '../../utils/study/studyGraph'

const props = defineProps<{ graph: StudyGraphNode | null; active: StudyGraphNode | null; emptyText: string }>()
const emit = defineEmits<{ select: [name: string, id?: string] }>()
const outline = ref<HTMLElement | null>(null)

const forwardSelection = (name: string, id?: string) => emit('select', name, id)
const chapters = computed(() => {
  let index = 0
  return (props.graph?.children ?? []).map(node => ({
    node,
    number: node.name === '待整理' ? '··' : String(++index).padStart(2, '0'),
  }))
})

// Keep the path to a question's linked knowledge point visible, even for nested chapters.
const activePath = computed(() => {
  const path = new Set<string>()
  const visit = (node: StudyGraphNode): boolean => {
    if (node.id !== props.active?.id && !node.children.some(visit)) return false
    path.add(node.id)
    return true
  }
  const roots = props.graph?.children ?? []
  if (props.active) roots.some(visit)
  return path
})

watch(() => props.active?.id, () => {
  outline.value?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' })
}, { flush: 'post' })
</script>

<style scoped>
.outline {
  box-sizing: border-box;
  width: clamp(210px, 21%, 290px);
  flex-shrink: 0;
  overflow: auto;
  padding: 19px 14px;
  border-right: 1px solid color-mix(in srgb, var(--study-line) 50%, transparent);
  background: color-mix(in srgb, var(--text-primary) 1.4%, transparent);
}

.heading {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
  padding: 0 5px 15px 10px;
}

h2 { font-size: 17px; margin: 0; }
button {
  border: none;
  background: transparent;
  border-radius: 8px;
  color: var(--text-tertiary);
  font-size: 12px;
  padding: 5px 8px;
}

button:hover { background: var(--hover-bg); }
button:focus-visible { outline: 2px solid var(--border-focus); }

button[aria-pressed=true] {
  color: var(--text-primary);
  background: var(--nav-item-bg-active);
  font-weight: 600;
}

.empty { font-size: 13px; color: var(--text-secondary); padding: 8px; }

@container study (max-width: 850px) {
  .outline { width: 188px; padding: 12px 7px; }
}
</style>
