<template>
  <aside id="agent-chat-sidebar" class="chat-sidebar workspace-sidebar" aria-label="对话列表" :class="{ 'is-collapsed': chatListCollapsed }" :inert="chatListCollapsed">
    <WorkspaceHeading title="Agent" class="chat-sidebar-header">
      <button
        class="icon-action-btn icon-action-btn--ghost chat-filter"
        type="button"
        aria-label="只显示运行中的对话"
        :aria-pressed="runningOnly"
        :title="runningOnly ? '显示全部对话' : '只显示运行中的对话'"
        @click="runningOnly = !runningOnly"
      >
        <Icon icon="lucide:list-filter" width="16" height="16" aria-hidden="true" />
      </button>
    </WorkspaceHeading>
    <div class="chat-list-wrap">
      <div ref="contentRef" class="chat-list">
        <button
          class="chat-item new-chat"
          :class="{ 'is-selected': newChatSelected }"
          type="button"
          :aria-current="newChatSelected ? 'true' : undefined"
          @click="selectChat(null)"
        >
          <Icon icon="lucide:square-pen" width="16" height="16" aria-hidden="true" />
          <span class="chat-item-name">新对话</span>
        </button>
        <div
          v-for="session in visibleSessions"
          :key="session.id"
          class="chat-item"
          :class="{
            'is-selected': session.id === activeChatId,
            'has-time': editingId !== session.id && timeLabels.has(session.id),
            'is-running': sessionIsStreaming(session)
          }"
          @click="selectChat(session.id)"
          @contextmenu.prevent="openTitleMenu($event, session)"
        >
          <input
            v-if="editingId === session.id"
            ref="titleInputs"
            v-model="draftTitle"
            class="chat-rename"
            aria-label="对话标题"
            maxlength="80"
            @click.stop
            @keydown.enter.stop="!$event.isComposing && finishRename()"
            @keydown.esc.stop="!$event.isComposing && (editingId = '')"
            @blur="finishRename"
          />
          <div v-else class="chat-item-main" :title="titleTooltip(session)">
            <div class="chat-item-name">{{ session.title || '新对话' }}</div>
            <span v-if="timeLabels.has(session.id)" class="chat-item-time">{{ timeLabels.get(session.id) }}</span>
          </div>
          <button
            class="chat-item-delete"
            type="button"
            title="删除对话"
            @click.stop="removeChat(session.id)"
          >
            <span class="chat-item-spinner" aria-hidden="true"></span>
            <svg class="chat-item-close" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
        <div v-if="!visibleSessions.length" class="list-empty">
          {{ runningOnly ? '没有运行中的对话' : '还没有对话' }}
        </div>
      </div>
      <div
        class="custom-scrollbar"
        :class="{ 'is-visible': visible }"
        ref="barRef"
        @mousedown="onMousedown"
      >
        <div class="custom-scrollbar-thumb" ref="thumbRef"></div>
      </div>
    </div>
    <div v-if="titleNotice" class="title-notice" role="status">{{ titleNotice }}</div>
  </aside>
  <UnifiedContextMenu
    :visible="!!menu"
    :x="menu?.x || 0"
    :y="menu?.y || 0"
    :menu-items="menuItems"
    @item-click="onTitleAction"
    @close="menu = null"
  />
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { Icon } from '@iconify/vue/offline'
import UnifiedContextMenu, { type MenuItem } from '../../components/ui/UnifiedContextMenu.vue'
import WorkspaceHeading from '../WorkspaceHeading.vue'
import '../../utils/ui/agentIcons'
import {
  activeChatId,
  chatListCollapsed,
  chatSessions,
  newChatSelected,
  removeChat,
  selectChat,
} from '../../services/agent/chat'
import type { AgentChatSession } from '../../services/agent/chatTypes'
import { renameChat, sessionIsStreaming, titleRequests } from '../../services/agent/chatStore'
import { isTopicMessage } from '../../services/agent/chatTitle'
import { summarizeChatTitle } from '../../services/agent/chatTitleGeneration'
import { useCustomScrollbar } from '../../composables/useCustomScrollbar'

const {
  contentRef,
  barRef,
  thumbRef,
  visible,
  onMousedown,
  bind,
} = useCustomScrollbar()

const runningOnly = ref(false)
const visibleSessions = computed(() =>
  runningOnly.value ? chatSessions.value.filter(sessionIsStreaming) : chatSessions.value
)

const timeLabels = computed(() => {
  const groups = new Map<string, AgentChatSession[]>()
  for (const session of chatSessions.value) {
    if (!session.createdAt) continue
    const group = groups.get(session.title) || []
    group.push(session)
    groups.set(session.title, group)
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const times = group.map(item => new Date(item.createdAt).toTimeString().slice(0, 8))
    const minutes = times.map(time => time.slice(0, 5))
    group.forEach(({ id }, i) => {
      const minute = minutes[i]
      labels.set(id, minutes.indexOf(minute) === minutes.lastIndexOf(minute) ? minute : times[i])
    })
  }
  return labels
})
const titleTooltip = (session: AgentChatSession) => [
  session.title, session.createdAt && new Date(session.createdAt).toLocaleString(),
].filter(Boolean).join('\n')

const menu = ref<{ session: AgentChatSession; x: number; y: number } | null>(null)
const editingId = ref('')
const draftTitle = ref('')
const titleInputs = ref<HTMLInputElement[]>([])
const titleNotice = ref('')
let noticeTimer: number | undefined
let noticeVersion = 0
const menuItems = computed<MenuItem[]>(() => {
  const session = menu.value?.session
  if (!session) return []
  const busy = titleRequests.has(session.id)
  return [
    { id: 'rename', icon: 'lucide:square-pen', label: '重命名' },
    { id: 'summarize', icon: 'lucide:sparkles', label: busy ? '正在概括…' : '重新概括标题',
      title: '使用当前 Agent 模型概括这段对话', disabled: busy || sessionIsStreaming(session) || !session.messages.some(isTopicMessage) },
  ]
})
const openTitleMenu = (event: MouseEvent, session: AgentChatSession) => {
  menu.value = { session, x: event.clientX, y: event.clientY }
}
const finishRename = () => {
  if (editingId.value) renameChat(editingId.value, draftTitle.value)
  editingId.value = ''
}
const onTitleAction = async (item: MenuItem) => {
  const session = menu.value?.session
  menu.value = null
  if (!session) return
  if (item.id === 'rename') {
    editingId.value = session.id
    draftTitle.value = session.title
    await nextTick()
    const input = titleInputs.value[0]
    input?.focus({ preventScroll: true })
    input?.select()
  } else if (item.id === 'summarize') {
    const version = ++noticeVersion
    titleNotice.value = '正在概括标题…'
    window.clearTimeout(noticeTimer)
    const error = await summarizeChatTitle(session.id)
    if (version !== noticeVersion) return
    titleNotice.value = error || ''
    if (titleNotice.value) noticeTimer = window.setTimeout(() => { titleNotice.value = '' }, 3000)
  }
}
onUnmounted(() => {
  noticeVersion++
  window.clearTimeout(noticeTimer)
})
onMounted(() => bind())
</script>

<style scoped src="../../styles/icon-action-button.css"></style>
<style scoped>
.chat-sidebar {
  width: var(--workspace-sidebar-width);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  transition: width 180ms cubic-bezier(0.23, 1, 0.32, 1),
    opacity 160ms cubic-bezier(0.23, 1, 0.32, 1);
}

.chat-sidebar.is-collapsed {
  width: 0;
  min-width: 0;
  opacity: 0;
  pointer-events: none;
  border: none;
}

.chat-sidebar-header {
  width: var(--workspace-sidebar-width);
}

.chat-filter[aria-pressed="true"] {
  background: var(--nav-item-bg-active);
  color: var(--text-primary);
}

@media (prefers-reduced-motion: reduce) {
  .chat-sidebar {
    transition: none;
  }
}

.chat-list-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.chat-list {
  -webkit-user-select: none;
  user-select: none;
  position: absolute;
  inset: 0;
  overflow: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
  padding: 4px 12px 4px 6px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  box-sizing: border-box;
}

.chat-list::-webkit-scrollbar,
.chat-list::-webkit-scrollbar-button {
  display: none;
}

.custom-scrollbar {
  position: absolute;
  right: 3px;
  top: 4px;
  bottom: 4px;
  width: 4px;
  border-radius: 4px;
  opacity: 0;
  transition: opacity 0.2s;
  cursor: pointer;
  pointer-events: none;
  z-index: 2;
}

.custom-scrollbar.is-visible {
  opacity: 1;
  pointer-events: auto;
}

.custom-scrollbar-thumb {
  width: 4px;
  border-radius: 4px;
  background: var(--custom-scrollbar-thumb);
  transition: background 0.15s;
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}

.custom-scrollbar-thumb:hover,
.custom-scrollbar:hover .custom-scrollbar-thumb {
  background: var(--custom-scrollbar-thumb-hover);
}

.chat-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  text-align: left;
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 5px 6px 5px 8px;
  min-height: 28px;
  cursor: pointer;
}

.chat-item:hover {
  background: var(--model-item-hover-bg, #efefef);
}

.new-chat {
  flex-shrink: 0;
  font-size: 14px;
  font-weight: 450;
  color: var(--text-secondary, #718096);
}

.new-chat:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: -2px;
}

.chat-item.is-selected,
.chat-item.is-running {
  background: var(--nav-item-bg-active);
}

.chat-item-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 400;
}

.chat-item-time {
  flex: none;
  margin-left: auto;
  line-height: 1;
  color: var(--text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

/* 同名对话共用右侧的时间与操作位，悬停时不挤动标题。 */
.chat-item.has-time .chat-item-delete {
  position: absolute;
  right: 6px;
}

.chat-item.has-time:is(:hover, :focus-within, .is-running) .chat-item-time {
  visibility: hidden;
}

.chat-rename {
  flex: 1;
  min-width: 0;
  padding: 0 3px;
  border: none;
  border-radius: 4px;
  outline: 1px solid var(--color-primary, #2563eb);
  color: var(--text-primary);
  background: transparent;
  font: inherit;
  font-size: 14px;
  user-select: text;
}

.title-notice {
  margin: 4px 8px 8px;
  padding: 8px;
  line-height: 1.5;
  border-radius: 8px;
  background: var(--nav-item-bg-active);
  color: var(--text-primary);
  font-size: 12px;
}

.chat-item-name {
  line-height: 18px;
  color: var(--text-primary, #2d3748);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-item-delete {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, #718096);
  cursor: pointer;
  opacity: 0;
}

.chat-item:hover .chat-item-delete,
.chat-item:focus-within .chat-item-delete,
.chat-item.is-selected:not(.has-time) .chat-item-delete {
  opacity: 1;
}

.chat-item-delete:hover {
  color: var(--text-primary, #2d3748);
  background: color-mix(in srgb, var(--text-primary, #2d3748) 8%, transparent);
}

.chat-item-spinner {
  display: none;
  width: 12px;
  height: 12px;
  border: 1.5px solid color-mix(in srgb, var(--text-secondary, #718096) 28%, transparent);
  border-top-color: var(--text-secondary, #718096);
  border-radius: 50%;
  animation: chat-spin 0.7s linear infinite;
}

.chat-item-close {
  display: block;
}

.chat-item.is-running .chat-item-delete {
  opacity: 1;
}

.chat-item.is-running .chat-item-spinner {
  display: block;
}

.chat-item.is-running .chat-item-close {
  display: none;
}

.chat-item.is-running:hover .chat-item-spinner {
  display: none;
}

.chat-item.is-running:hover .chat-item-close {
  display: block;
}

@keyframes chat-spin {
  to { transform: rotate(360deg); }
}

.list-empty {
  color: var(--text-secondary, #718096);
  font-size: 14px;
  font-weight: 450;
  padding: 16px 10px;
}
</style>
