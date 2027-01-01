<template>
  <AgentSiteCourses v-if="courses" :courses="courses" />
  <div v-else ref="root" class="agent-table" :class="{ 'has-index': hasIndex, 'has-quotes': actions }">
    <TableNode v-bind="$attrs" :node="node" :index-key="indexKey" />
    <Teleport v-for="(cell, i) in targets" :key="i" :to="cell">
      <button
        type="button"
        class="table-quote"
        :aria-label="i ? '引用第 ' + i + ' 行' : '引用整张表'"
        :title="i ? '点击引用此行，或拖到输入框' : '点击引用整张表，或拖到输入框'"
        @pointerdown.stop="actions?.start($event, quote(i))"
        @click.stop="actions?.click($event, quote(i))"
      >
        <Icon icon="lucide:quote" width="14" height="14" aria-hidden="true" />
      </button>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, onMounted, onUpdated, ref, shallowRef } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { TableNode } from 'markstream-vue'
import { tableQuoteKey, courseListKey } from './useTableQuotes'
import AgentSiteCourses from './AgentSiteCourses.vue'
import type { SiteCourse } from '../../services/agent/siteCourses'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  node: InstanceType<typeof TableNode>['$props']['node']
  indexKey: string | number
}>()
const actions = inject(tableQuoteKey, null)
const listed = inject(courseListKey, null)
// Only replace a simple list whose visible fields match a successful tool result.
// Preserve the original Markdown for extra columns, links or ambiguous names.
const courses = computed(() => {
  const items = listed?.()
  const { header, rows } = props.node
  if (!items?.length || !rows.length || props.node.loading) return
  const plain = (value: string) => value.trim().replace(/^\*\*(.+)\*\*$/, '$1').replace(/\s+/g, '')
  const headers = header.cells.map(cell => plain(cell.raw))
  const title = headers.findIndex(name => /^(课程名称|课程名|课程|课名)$/.test(name))
  const teacher = headers.findIndex(name => /^(任课|授课|主讲)?(教师|老师)$/.test(name))
  if (title < 0 || headers.some((name, i) => i !== title && i !== teacher && !/^(#|序号)$/.test(name))) return
  const matches: SiteCourse[] = []
  for (const [index, row] of rows.entries()) {
    const cells = row.cells.map(cell => plain(cell.raw))
    if (cells.length !== headers.length || cells.some((v, i) => i !== title && i !== teacher && v !== String(index + 1))) return
    const found = items.filter(item => plain(item.title) === cells[title] &&
      (teacher < 0 || plain(item.teacher) === cells[teacher]))
    if (!found.length || found.some(item => item.id !== found[0].id || item.site !== found[0].site)) return
    if (matches.length && matches[0].site !== found[0].site) return
    matches.push(found[0])
  }
  return matches
})
const root = ref<HTMLElement>()
const targets = shallowRef<HTMLTableCellElement[]>([])
const hasIndex = computed(() => props.node.header.cells.length > 1 &&
  /^(#|序号|No\.?|序)$/i.test(props.node.header.cells[0].raw.trim()))

// Keep Markstream's inline renderer and column resizing, including during streaming.
function syncTargets() {
  const table = root.value?.querySelector('table')
  if (!table || !actions) {
    if (targets.value.length) targets.value = []
    return
  }
  const cells = Array.from(table.rows, row => row.cells[row.cells.length - 1])
  if (cells.length !== targets.value.length || cells.some((cell, i) => cell !== targets.value[i])) {
    targets.value = cells
  }
}
onMounted(syncTargets)
onUpdated(syncTargets)

function quote(index: number) {
  const values = (i: number) => {
    const row = targets.value[i].parentElement as HTMLTableRowElement
    return Array.from(row.cells, cell => (cell.innerText ?? cell.textContent ?? '').trim())
  }
  const headers = values(0)
  if (!index) return targets.value.map((_, i) => values(i).join('\t')).join('\n')
  return values(index).map((value, i) => {
    if (!value || (i === 0 && headers[i] === '#' && value === String(index) && headers.length > 1)) return ''
    return headers[i] ? headers[i] + '：' + value : value
  }).filter(Boolean).join('\n')
}
</script>

<style scoped>
.agent-table {
  --line: color-mix(in srgb, var(--text-primary) 9%, transparent);
  --surface: color-mix(in srgb, var(--text-primary) 3.5%, transparent);
  --ms-flow-table-y: 0.45em;
  --ms-flow-table-cell: 10px 14px;
  --table-border: var(--line);
  --table-header-bg: var(--surface);
}

.agent-table :deep(.table-node-wrapper) {
  scrollbar-gutter: auto;
  scrollbar-width: thin;
}

.agent-table :deep(table.table-node) {
  border-radius: 11px;
  font-size: 13px;
  line-height: 1.55;
}

.agent-table :deep(table.table-node:not(:has(> colgroup))) {
  table-layout: auto;
}

.agent-table :deep(.table-node tr > :is(th, td)) {
  border-right: 0;
  min-width: 5em;
  vertical-align: middle;
  overflow-wrap: anywhere;
}

.agent-table :deep(.table-node thead th) {
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding-block: 8px;
  border-bottom-width: 1px;
}

.agent-table.has-index :deep(.table-node tr > :first-child) {
  width: 1%;
  min-width: 0;
  white-space: nowrap;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.agent-table :deep(.table-node tbody tr:nth-child(2n)) {
  background: transparent;
}

.agent-table :deep(.table-node tbody tr:is(:hover, :focus-within)) {
  background: var(--surface);
}

.agent-table.has-quotes :deep(.table-node tr > :last-child) {
  position: relative;
  padding-right: 40px;
}

.agent-table .table-quote {
  position: absolute;
  top: 50%;
  right: 7px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 7px;
  padding: 0;
  color: var(--text-secondary);
  opacity: 0.65;
  background: transparent;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.agent-table .table-quote:is(:hover, :focus-visible, :active) {
  color: var(--text-primary);
  opacity: 1;
  background: var(--line);
}

.agent-table .table-quote:active {
  cursor: grabbing;
}
</style>
