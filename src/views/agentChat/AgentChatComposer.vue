<template>
  <div ref="composerRoot" class="composer">
    <button
      v-if="!threadPinned"
      class="thread-jump"
      type="button"
      @click="emit('jump-thread')"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 9l6 6 6-6" />
      </svg>
      回到底部
    </button>
    <div class="composer-status">
      <slot name="status" />
      <div v-if="pendingTurns?.length" class="turn-queue" aria-live="polite" aria-label="待发送消息">
        <div v-for="(item, index) in pendingTurns" :key="item.id" class="queued-turn">
          <span>{{ item.awaitingRedaction ? '未发送' : item.steer ? '正在调整' : sending ? '排队中' : '已暂停' }}</span>
          <span v-if="item.awaitingRedaction" class="queued-text">安全检查未完成，消息仅临时保留在本机</span>
          <span v-else class="queued-text">{{ item.text || (typeof item.quotes?.[0] === 'string' ? item.quotes[0] : '练习题引用') }}</span>
          <button v-if="!sending && index === 0" type="button" @click="emit('resume-queue')">继续发送</button>
          <button v-if="!item.steer" type="button" aria-label="取消排队" @click="emit('cancel-queued', item.id)">
            <Icon icon="lucide:x" width="14" height="14" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
    <form class="composer-box" @submit.prevent="submitComposer">
      <div
        v-if="composerImages.length || composerFiles.length || attachedPageHost || quotes?.length"
        ref="attachmentStrip"
        class="composer-attachments"
        role="group"
        aria-label="待发送附件和引用"
        @wheel="onAttachmentWheel"
      >
        <div v-if="attachedPageHost" class="composer-file" title="本次发送时将网页文字附给模型">
          <Icon icon="lucide:globe" width="16" height="16" aria-hidden="true" />
          <span class="composer-file-name">{{ attachedPageHost }}</span>
          <button class="attachment-corner-remove" type="button" aria-label="移除当前网页" title="移除当前网页" @click="emit('remove-page')">
            <Icon icon="lucide:x" width="10" height="10" aria-hidden="true" />
          </button>
        </div>
        <div
          v-for="item in composerImages"
          :key="item.filePath"
          class="composer-image"
        >
          <button
            class="composer-image-preview"
            type="button"
            :title="item.fileName"
            :aria-label="`预览图片 ${item.fileName}`"
            @click="emit('preview-image', item)"
          >
            <img :src="item.imageUrl" alt="" />
          </button>
          <button
            class="attachment-corner-remove"
            type="button"
            title="移除"
            :aria-label="`移除图片 ${item.fileName}`"
            @click.stop="emit('remove-attachment', item.filePath)"
          >
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <path d="M6 6l12 12" />
              <path d="M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div
          v-for="item in composerFiles"
          :key="item.filePath"
          class="composer-file"
          :class="{ 'is-openable': isDiskPath(item.filePath) }"
          :title="isDiskPath(item.filePath) ? `${item.fileName}\n${fileManagerLabel}` : item.fileName"
          @click="emit('reveal-file', item.filePath)"
        >
          <span class="composer-file-icon" :class="'is-' + fileTypeOf(item.fileName)">
            {{ fileTypeLabel(item.fileName) }}
          </span>
          <span class="composer-file-name">{{ item.fileName }}</span>
          <button
            class="attachment-corner-remove"
            type="button"
            title="移除"
            :aria-label="`移除文件 ${item.fileName}`"
            @click.stop="emit('remove-attachment', item.filePath)"
          >
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <path d="M6 6l12 12" />
              <path d="M18 6L6 18" />
            </svg>
          </button>
        </div>
        <AgentQuoteCard
          v-for="(quote, index) in quotes"
          :key="quoteKey(quote)"
          :quote="quote"
          removable
          compact
          @remove="emit('remove-quote', index)"
        />
      </div>
      <p v-if="imageError" class="composer-image-notice" role="status">{{ imageError }}</p>
      <div v-if="speechStatus || speechError" class="composer-speech-status">
        <div class="speech-indicator">
          <span v-if="speechPhase === 'recording'" class="speech-levels" aria-hidden="true">
            <i v-for="(level, index) in speechLevels" :key="index" :style="{ height: Math.max(2, level * 0.16) + 'px' }" />
          </span>
          <span role="status">{{ speechError || speechStatus }}</span>
          <span v-if="speechPhase === 'recording'" class="speech-elapsed">{{ Math.floor(speechElapsed / 60) }}:{{ String(speechElapsed % 60).padStart(2, '0') }}</span>
          <button v-if="speechPhase !== 'idle'" type="button" class="speech-discard" title="取消语音输入 (Esc)" @click="cancelSpeech">取消</button>
        </div>
        <div v-if="speechPreview" ref="previewRef" class="speech-preview" aria-label="语音识别预览">{{ speechPreview }}</div>
      </div>
      <p v-if="composerImages.length && !agentHasVision" class="composer-image-notice" role="status">
        发送图片需要支持视觉的模型。<button type="button" @click="emit('choose-vision-model')">选择视觉模型</button>
      </p>
      <div
        ref="composerRef"
        class="composer-input"
        :class="{ 'is-empty': !draft.trim() && !composing }"
        contenteditable="true"
        role="textbox"
        :data-placeholder="composerPlaceholder"
        @input="onComposerInput"
        @paste="onComposerPaste"
        @compositionstart="onComposerCompositionStart"
        @compositionend="onComposerCompositionEnd"
        @keydown="onComposerKeydown"
        @blur="endSpeechPress(-2, true)"
        @mousedown="onComposerMouseDown"
        @mouseup="onComposerMouseUp"
        @keyup="onComposerKeyup"
        @contextmenu.prevent="onComposerContextMenu"
      />
      <div class="composer-toolbar">
        <div ref="attachmentPickerRef" class="composer-attachment-picker" @keydown.esc="onAttachmentEscape" @focusout="onAttachmentFocusOut">
          <button
            ref="attachmentTriggerRef"
            class="composer-add"
            type="button"
            aria-label="添加附件"
            title="添加附件"
            :aria-expanded="attachmentPickerOpen"
            @mousedown="saveComposerSelection"
            @click="attachmentPickerOpen = !attachmentPickerOpen"
          >
            <Icon icon="lucide:plus" width="18" height="18" aria-hidden="true" />
          </button>
          <div v-if="attachmentPickerOpen" class="composer-attachment-menu" role="group" aria-label="添加附件">
            <button type="button" @click="chooseAttachment('add-attachments')">
              <Icon icon="lucide:paperclip" width="14" height="14" aria-hidden="true" />
              文件/图片
            </button>
            <button v-if="pageAvailable && !attachedPageHost" type="button" title="本次发送时将网页文字附给模型" @click="chooseAttachment('add-page')">
              <Icon icon="lucide:globe" width="14" height="14" aria-hidden="true" />
              当前网页
            </button>
            <button type="button" @click="chooseAttachment('add-folder')">
              <Icon icon="lucide:folder-plus" width="14" height="14" aria-hidden="true" />
              题库文件夹
            </button>
          </div>
        </div>
        <button class="composer-model" type="button" @click="emit('open-model')" :title="agentModelLabel">
          {{ agentModelLabel }}
        </button>
        <slot name="permissions" />
        <div
          ref="contextMeterRef"
          class="context-meter"
          :class="{
            'is-warn': contextUsagePercent >= 70,
            'is-alert': contextUsagePercent >= 90,
            'is-compacting': contextCompacting,
          }"
          tabindex="0"
          :aria-label="contextCompacting ? '正在压缩上下文' : `下次上下文预估 ${contextUsageLabel}`"
          @pointerenter="openContextTip"
          @pointerleave="onContextLeave"
          @focus="openContextTip"
          @blur="onContextLeave"
          @keydown.tab.exact="focusHistoryOption"
          @keydown.enter="focusHistoryOption"
          @keydown.esc="closeContextTip"
        >
          <svg class="context-meter-ring" viewBox="0 0 20 20" aria-hidden="true">
            <circle class="context-meter-track" cx="10" cy="10" r="7.2" />
            <circle
              class="context-meter-arc"
              cx="10"
              cy="10"
              r="7.2"
              :stroke-dasharray="contextRingDash"
            />
          </svg>
        </div>
        <button
          type="button"
          class="composer-speech"
          :class="{ 'is-recording': speechPhase === 'recording' }"
          :title="speechPhase === 'idle' ? '点击录音，或按住说话、松开结束（输入框内 Ctrl+Shift+M）' : speechLabel"
          aria-keyshortcuts="Control+Shift+M"
          :aria-label="speechLabel"
          @pointerdown="onSpeechDown"
          @pointerup="endSpeechPress($event.pointerId)"
          @pointercancel="endSpeechPress($event.pointerId, true)"
          @lostpointercapture="endSpeechPress($event.pointerId, true)"
          @contextmenu.prevent
          @click="onSpeechClick"
          @keydown.space.prevent="onSpeechSpace"
          @keyup.space.prevent="endSpeechPress(-1)"
          @blur="endSpeechPress(-1, true)"
          @keydown.esc="onSpeechEscape"
        >
          <svg v-if="speechPhase === 'recording'" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
          <svg v-else-if="speechPhase !== 'idle'" class="composer-speech-spinner" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M12 3a9 9 0 1 1-9 9" stroke-linecap="round" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="2.5" width="6" height="12" rx="3" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5m-3 0h6" />
          </svg>
        </button>
        <template v-if="sending && canSubmit">
          <button class="queue-action" type="button" title="当前任务完成后发送" @click="queueComposer">排队</button>
          <button class="queue-action is-steer" type="submit" title="停止本轮，立即按补充内容继续（Enter）">立即补充</button>
        </template>
        <button
          v-if="sending"
          class="composer-send is-stop"
          type="button"
          aria-label="终止对话"
          title="终止对话"
          @click="emit('stop')"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <rect x="7" y="7" width="10" height="10" rx="2" />
          </svg>
        </button>
        <button
          v-else
          class="composer-send"
          type="submit"
          :disabled="!canSubmit"
          aria-label="发送"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 19V5" />
            <path d="M5 12l7-7 7 7" />
          </svg>
        </button>
      </div>
    </form>
  </div>

  <UnifiedContextMenu
    :visible="composerMenuVisible"
    :x="composerMenuX"
    :y="composerMenuY"
    :menu-items="composerMenuItems"
    exclusive-key="agent-chat-composer-menu"
    @item-click="onComposerMenuClick"
    @close="composerMenuVisible = false"
  />

  <AgentVoiceDownloadDialog
    v-if="speechDownloadProgress"
    :progress="speechDownloadProgress"
    @background="cancelSpeech"
  />

  <Teleport to="body">
    <Transition name="context-meter-tip">
      <div
        v-if="contextTipOpen"
        ref="contextTipRef"
        class="context-meter-tip"
        :class="{ 'is-interactive': showHistoryOption }"
        :role="showHistoryOption ? 'group' : 'tooltip'"
        aria-label="上下文用量"
        :style="{ left: `${contextTipPos.x}px`, top: `${contextTipPos.y}px`, '--tip-height': `${contextTipPos.y - 20}px` }"
        @pointerleave="onContextLeave"
        @focusout="onContextLeave"
        @keydown.esc.stop="dismissContextTip"
        @keydown.tab="leaveHistoryOption"
      >
        <div class="context-meter-tip-card">
          <div class="context-meter-tip-head">
            <span>下次预估</span>
            <span>{{ contextUsageLabel }}</span>
          </div>
          <div class="context-meter-tip-row" v-for="row in contextUsageRows" :key="row.label">
            <span>{{ row.label }}</span>
            <span>{{ row.value }}</span>
          </div>
          <label v-if="showHistoryOption" class="history-image-option">
            <input
              ref="historyOptionRef"
              type="checkbox"
              :checked="skipHistoryImages"
              @change="emit('skip-history-images', ($event.target as HTMLInputElement).checked)"
            />
            本对话跳过历史图片
          </label>
          <div
            v-if="contextTipNote"
            class="context-meter-tip-note"
            :class="{ 'is-live': contextCompacting }"
          >
            <div v-if="lastInputLabel" class="context-meter-tip-row">
              <span>上次实际输入</span>
              <span>{{ lastInputLabel }}</span>
            </div>
            {{ contextTipNote }}
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import UnifiedContextMenu, { type MenuItem } from '../../components/ui/UnifiedContextMenu.vue'
import { encodeFolderToken } from '../../services/agent/chat'
import type { AgentChatAttachment, AgentChatQuote } from '../../services/agent/chat'
import { quoteKey } from '../../services/agent/chatInput'
import AgentQuoteCard from './AgentQuoteCard.vue'
import AgentVoiceDownloadDialog from './AgentVoiceDownloadDialog.vue'
import { shouldSubmitComposerEnter } from '../../utils/ui/composerEnter'
import { fileTypeLabel, fileTypeOf } from '../../utils/ui/fileKind'
import { useComposerSpeech } from './useComposerSpeech'

const props = defineProps<{
  active: boolean
  speechSessionId?: string | null
  threadPinned: boolean
  composerFiles: AgentChatAttachment[]
  pageAvailable?: boolean
  attachedPageHost?: string
  composerImages: AgentChatAttachment[]
  imageError?: string
  quotes?: AgentChatQuote[]
  pendingTurns?: import('../../services/agent/turnInbox').PendingTurn[]
  sending: boolean
  canSubmit: boolean
  agentHasVision: boolean
  agentModelLabel: string
  composerPlaceholder: string
  contextUsagePercent: number
  contextCompacting: boolean
  contextUsageLabel: string
  lastInputLabel?: string
  contextRingDash: string
  contextUsageRows: { label: string; value: string }[]
  contextTipNote: string
  showHistoryOption?: boolean
  skipHistoryImages?: boolean
  fileManagerLabel: string
}>()

const emit = defineEmits<{
  'height-change': [height: number]
  submit: []
  queue: []
  'resume-queue': []
  'cancel-queued': [id: string]
  stop: []
  'jump-thread': []
  'add-attachments': []
  'add-folder': []
  'add-page': []
  'remove-page': []
  'open-model': []
  'choose-vision-model': []
  'skip-history-images': [skip: boolean]
  'remove-attachment': [filePath: string]
  'remove-quote': [index: number]
  'preview-image': [item: { imageUrl?: string; fileName?: string; filePath?: string }]
  'reveal-file': [filePath: string]
  'paste-images': [files: File[]]
  'hide-selection-menu': []
}>()

const draft = defineModel<string>('draft', { required: true })
const attachmentStrip = ref<HTMLElement | null>(null)
watch(() => props.quotes?.length ?? 0, (count, previous) => {
  const strip = attachmentStrip.value
  if (strip && count > previous) strip.scrollLeft = strip.scrollWidth
}, { flush: 'post' })

const attachmentPickerRef = ref<HTMLElement | null>(null)
const attachmentTriggerRef = ref<HTMLButtonElement | null>(null)
const attachmentPickerOpen = ref(false)

const chooseAttachment = (action: 'add-attachments' | 'add-folder' | 'add-page') => {
  attachmentPickerOpen.value = false
  if (action === 'add-page') emit('add-page')
  else if (action === 'add-folder') emit('add-folder')
  else emit('add-attachments')
}

const onAttachmentEscape = (event: KeyboardEvent) => {
  if (!attachmentPickerOpen.value) return
  event.stopPropagation()
  attachmentPickerOpen.value = false
  attachmentTriggerRef.value?.focus()
}

const onAttachmentFocusOut = (event: FocusEvent) => {
  if (event.relatedTarget instanceof Node && !attachmentPickerRef.value?.contains(event.relatedTarget)) {
    attachmentPickerOpen.value = false
  }
}

const onAttachmentOutside = (event: PointerEvent) => {
  if (event.target instanceof Node && !attachmentPickerRef.value?.contains(event.target)) attachmentPickerOpen.value = false
}

const isDiskPath = (path?: string) => {
  const value = String(path || '').trim()
  return Boolean(value) && !value.startsWith('image:') && !value.startsWith('folder:') && !value.startsWith('data:')
}

const composerRoot = ref<HTMLElement | null>(null)

const onAttachmentWheel = (event: WheelEvent) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || !event.cancelable) return
  if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  const strip = event.currentTarget as HTMLElement
  if (strip.scrollWidth <= strip.clientWidth) return
  const distance = event.deltaY * (event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? strip.clientWidth : 1)
  const previous = strip.scrollLeft
  strip.scrollLeft += distance
  if (strip.scrollLeft !== previous) event.preventDefault()
}

let composerObserver: ResizeObserver | null = null
const composerRef = ref<HTMLElement | null>(null)
const composing = ref(false)
let compositionEndedAt = 0
let savedComposerRange: Range | null = null

const FOLDER_ICON_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></svg>'

const serializeComposer = (root: HTMLElement) => {
  let out = ''
  const walk = (node: Node, isRoot = false) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent || '').replace(/\u00A0/g, ' ').replace(/\u200B/g, '')
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (node.classList.contains('folder-mention')) {
      const id = Number(node.dataset.folderId)
      const name = node.dataset.folderName || '文件夹'
      const path = node.dataset.folderPath || name
      out += encodeFolderToken({ folderId: id, folderName: name, folderPath: path })
      return
    }
    if (node.tagName === 'BR') {
      out += '\n'
      return
    }
    const block = node.tagName === 'DIV' || node.tagName === 'P'
    if (block && !isRoot && out && !out.endsWith('\n')) out += '\n'
    for (const child of Array.from(node.childNodes)) walk(child)
  }
  walk(root, true)
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n+$/g, '')
}

const mentionFromNode = (node: Node | null) => {
  const el = node instanceof Element ? node : node?.parentElement
  return el?.closest?.('.folder-mention') as HTMLElement | null
}

const isZwspText = (node: Node | null) =>
  node instanceof Text && !node.data.replace(/\u200B/g, '')

const placeCaretBesideMention = (chip: HTMLElement, after: boolean) => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel) return
  const neighbor = after ? chip.nextSibling : chip.previousSibling
  const range = document.createRange()
  if (neighbor instanceof Text) {
    if (after) {
      const skip = neighbor.data.match(/^\u200B*/)?.[0].length || 0
      range.setStart(neighbor, skip)
    } else {
      range.setStart(neighbor, neighbor.data.replace(/\u200B+$/, '').length)
    }
  } else if (after) {
    range.setStartAfter(chip)
  } else {
    range.setStartBefore(chip)
  }
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
  savedComposerRange = range.cloneRange()
}

const ejectCaretFromMention = () => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel || !sel.rangeCount) return
  const range = sel.getRangeAt(0)
  const startChip = mentionFromNode(range.startContainer)
  if (startChip && input.contains(startChip)) {
    placeCaretBesideMention(startChip, true)
    return
  }
  const endChip = mentionFromNode(range.endContainer)
  if (endChip && input.contains(endChip)) {
    placeCaretBesideMention(endChip, true)
  }
}

const saveComposerSelection = () => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel || !sel.rangeCount) return
  const range = sel.getRangeAt(0)
  if (!input.contains(range.commonAncestorContainer)) return
  if (mentionFromNode(range.startContainer) || mentionFromNode(range.endContainer)) {
    ejectCaretFromMention()
    return
  }
  savedComposerRange = range.cloneRange()
}

const onComposerMouseDown = (event: MouseEvent) => {
  const chip = mentionFromNode(event.target as Node)
  if (!chip || !composerRef.value?.contains(chip)) return
  event.preventDefault()
  const rect = chip.getBoundingClientRect()
  placeCaretBesideMention(chip, event.clientX >= rect.left + rect.width / 2)
}

const onComposerMouseUp = () => {
  ejectCaretFromMention()
  saveComposerSelection()
}

const onComposerKeyup = (event: KeyboardEvent) => {
  if (event.code === 'KeyM') endSpeechPress(-2)
  ejectCaretFromMention()
  saveComposerSelection()
}

const skipZwspSibling = (node: Node | null, dir: 'before' | 'after') => {
  let current = node
  while (isZwspText(current)) {
    current = dir === 'before' ? current.previousSibling : current.nextSibling
  }
  return current
}

const nodeBesideCaret = (range: Range, dir: 'before' | 'after') => {
  const node = range.startContainer
  const offset = range.startOffset
  let neighbor: Node | null = null
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text
    if (dir === 'before') {
      neighbor = offset > 0 && text.data.slice(0, offset).replace(/\u200B/g, '')
        ? null
        : text.previousSibling
    } else {
      neighbor = offset < text.data.length && text.data.slice(offset).replace(/\u200B/g, '')
        ? null
        : text.nextSibling
    }
  } else if (node instanceof HTMLElement) {
    neighbor = dir === 'before' ? node.childNodes[offset - 1] || null : node.childNodes[offset] || null
  }
  return skipZwspSibling(neighbor, dir)
}

const chipFromNeighbor = (node: Node | null) => {
  if (node instanceof HTMLElement && node.classList.contains('folder-mention')) return node
  return mentionFromNode(node)
}

const handleMentionArrow = (forward: boolean, extend: boolean) => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel || !sel.rangeCount || !sel.isCollapsed) return false
  const range = sel.getRangeAt(0)
  if (!input.contains(range.startContainer)) return false
  const chip = chipFromNeighbor(nodeBesideCaret(range, forward ? 'after' : 'before'))
  if (!chip || !input.contains(chip)) return false
  if (extend) {
    const select = document.createRange()
    select.selectNode(chip)
    sel.removeAllRanges()
    sel.addRange(select)
    savedComposerRange = select.cloneRange()
    return true
  }
  placeCaretBesideMention(chip, forward)
  return true
}

const selectMention = (chip: HTMLElement) => {
  const range = document.createRange()
  const start = isZwspText(chip.previousSibling) ? chip.previousSibling as Text : chip
  const end = isZwspText(chip.nextSibling) ? chip.nextSibling as Text : chip
  if (start instanceof Text) range.setStart(start, 0)
  else range.setStartBefore(chip)
  if (end instanceof Text) range.setEnd(end, end.data.length)
  else range.setEndAfter(chip)
  const sel = window.getSelection()
  if (!sel) return
  sel.removeAllRanges()
  sel.addRange(range)
}

const removeMention = (chip: HTMLElement) => {
  selectMention(chip)
  document.execCommand('delete')
  syncDraftFromComposer()
  resizeComposer()
}

const handleMentionDelete = (forward: boolean) => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel || !sel.rangeCount || !sel.isCollapsed) return false
  const range = sel.getRangeAt(0)
  if (!input.contains(range.startContainer)) return false
  const chip = chipFromNeighbor(nodeBesideCaret(range, forward ? 'after' : 'before'))
  if (!chip || !input.contains(chip)) return false
  removeMention(chip)
  return true
}

const restoreComposerSelection = () => {
  const input = composerRef.value
  if (!input) return
  input.focus()
  const sel = window.getSelection()
  if (!sel) return
  if (savedComposerRange && input.contains(savedComposerRange.startContainer) && input.contains(savedComposerRange.endContainer)) {
    sel.removeAllRanges()
    sel.addRange(savedComposerRange)
    return
  }
  const range = document.createRange()
  range.selectNodeContents(input)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const mentionHtml = (folder: { folderId: number; folderName: string; folderPath: string }) =>
  `\u200B<span class="folder-mention" contenteditable="false" unselectable="on" data-folder-id="${folder.folderId}" data-folder-name="${escapeHtml(folder.folderName)}" data-folder-path="${escapeHtml(folder.folderPath)}"><span class="folder-mention-icon" aria-hidden="true">${FOLDER_ICON_SVG}</span><span class="folder-mention-name">${escapeHtml(folder.folderName)}</span></span>\u200B`

const insertFolderMention = (folder: { folderId: number; folderName: string; folderPath: string }) => {
  const input = composerRef.value
  if (!input) return
  restoreComposerSelection()
  input.focus()
  document.execCommand('insertHTML', false, mentionHtml(folder))
  const sel = window.getSelection()
  if (sel?.rangeCount) {
    const chip = chipFromNeighbor(nodeBesideCaret(sel.getRangeAt(0), 'before'))
    if (chip && input.contains(chip)) placeCaretBesideMention(chip, true)
  }
  syncDraftFromComposer()
  resizeComposer()
}

const syncDraftFromComposer = () => {
  const input = composerRef.value
  if (!input) {
    draft.value = ''
    return
  }
  const text = serializeComposer(input)
  draft.value = text.trim() ? text : ''
}

const COMPOSER_LINE_HEIGHT = 22
const COMPOSER_MAX_HEIGHT = 110

const resizeComposer = () => {
  const input = composerRef.value
  if (!input) return
  input.style.height = `${COMPOSER_LINE_HEIGHT}px`
  const next = Math.min(Math.max(input.scrollHeight, COMPOSER_LINE_HEIGHT), COMPOSER_MAX_HEIGHT)
  input.style.height = `${next}px`
  input.style.overflowY = next >= COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden'
}

const onComposerInput = () => {
  if (composing.value) {
    resizeComposer()
    return
  }
  syncDraftFromComposer()
  resizeComposer()
}

const insertComposerText = (text: string) => {
  restoreComposerSelection()
  if (document.queryCommandSupported?.('insertText')) {
    document.execCommand('insertText', false, text)
  } else {
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount) return
    const range = sel.getRangeAt(0)
    range.deleteContents()
    const inserted = document.createTextNode(text)
    range.insertNode(inserted)
    range.setStartAfter(inserted)
    range.collapse(true)
  }
  syncDraftFromComposer()
  resizeComposer()
}

let pendingDictation = ''
const appendDictation = (text: string) => {
  if (composing.value) {
    pendingDictation += (pendingDictation ? '\n' : '') + text
    return
  }
  const input = composerRef.value
  if (!input) return
  // 语音追加到现有草稿，保留录音期间新输入的文字和文件夹引用。
  savedComposerRange = null
  insertComposerText((serializeComposer(input).trim() ? '\n' : '') + text)
  saveComposerSelection()
}

const {
  phase: speechPhase, status: speechStatus, error: speechError, downloadProgress: speechDownloadProgress,
  preview: speechPreview, levels: speechLevels, elapsed: speechElapsed,
  pressStart: startSpeechPress, pressEnd: endSpeechPress, interruptPress: interruptSpeechPress,
  toggle: toggleSpeech, cancel: discardRecording,
} = useComposerSpeech(appendDictation)
const cancelSpeech = () => {
  pendingDictation = ''
  discardRecording()
}

const previewRef = ref<HTMLElement | null>(null)
watch(speechPreview, () => {
  if (previewRef.value) previewRef.value.scrollTop = previewRef.value.scrollHeight
}, { flush: 'post' })
let startedOnDown = false
const onSpeechDown = (event: PointerEvent) => {
  if (event.button !== 0 || !event.isPrimary) return
  startedOnDown = startSpeechPress(event.pointerId)
  if (startedOnDown) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
const onSpeechClick = (event: MouseEvent) => {
  if (!startedOnDown || event.detail === 0) toggleSpeech()
  startedOnDown = false
}
const onSpeechSpace = (event: KeyboardEvent) => {
  if (!event.repeat && !startSpeechPress(-1)) toggleSpeech()
}
const speechLabel = computed(() => {
  if (speechPhase.value === 'idle') return '语音输入'
  if (speechPhase.value === 'recording') return '停止录音'
  return '取消语音输入'
})

watch(() => [props.active, props.speechSessionId], cancelSpeech, { flush: 'sync' })

const onSpeechEscape = (event: KeyboardEvent) => {
  if (speechPhase.value === 'idle') return
  event.preventDefault()
  event.stopPropagation()
  cancelSpeech()
}

const submitComposer = () => {
  cancelSpeech()
  emit('submit')
}

const queueComposer = () => {
  cancelSpeech()
  emit('queue')
}

const onComposerPaste = (event: ClipboardEvent) => {
  const data = event.clipboardData
  if (!data) return
  const imageFiles = Array.from(data.items || []).flatMap(item => {
    const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null
    return file ? [file] : []
  })
  const images = imageFiles.length ? imageFiles : Array.from(data.files || []).filter(file => file.type.startsWith('image/'))
  if (images.length) {
    event.preventDefault()
    emit('paste-images', images)
    return
  }
  const text = data.getData('text/plain')
  if (!text) return
  event.preventDefault()
  insertComposerText(text)
}

const clearComposer = () => {
  draft.value = ''
  savedComposerRange = null
  const input = composerRef.value
  if (!input) return
  input.innerHTML = ''
  input.style.height = `${COMPOSER_LINE_HEIGHT}px`
  input.style.overflowY = 'hidden'
}

const fillComposer = async (text: string) => {
  draft.value = text
  await nextTick()
  const input = composerRef.value
  if (!input) return
  input.textContent = text
  input.focus()
  const selection = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(input)
  range.collapse(false)
  selection?.removeAllRanges()
  selection?.addRange(range)
  resizeComposer()
}

const onComposerCompositionStart = () => {
  composing.value = true
}

const onComposerCompositionEnd = () => {
  composing.value = false
  compositionEndedAt = Date.now()
  syncDraftFromComposer()
  resizeComposer()
  if (pendingDictation) {
    appendDictation(pendingDictation)
    pendingDictation = ''
  }
}

const onComposerKeydown = (event: KeyboardEvent) => {
  if (event.code === 'KeyM' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
    && !event.isComposing && !composing.value) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat && !startSpeechPress(-2)) toggleSpeech()
    return
  }
  if (event.key === 'Escape') {
    if (speechPhase.value !== 'idle') onSpeechEscape(event)
    else if (props.sending) emit('stop')
    return
  }
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (handleMentionDelete(event.key === 'Delete')) {
      event.preventDefault()
      return
    }
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (handleMentionArrow(event.key === 'ArrowRight', event.shiftKey)) {
      event.preventDefault()
      return
    }
  }
  if (!shouldSubmitComposerEnter(event, composing.value, compositionEndedAt)) return
  event.preventDefault()
  submitComposer()
}

const composerMenuVisible = ref(false)
const composerMenuX = ref(0)
const composerMenuY = ref(0)
const composerMenuHasSelection = ref(false)
const composerMenuHasContent = ref(false)

const composerMenuItems = computed<MenuItem[]>(() => [
  { id: 'cut', label: '剪切', action: 'cut', disabled: !composerMenuHasSelection.value },
  { id: 'copy', label: '复制', action: 'copy', disabled: !composerMenuHasSelection.value },
  { id: 'paste', label: '粘贴', action: 'paste' },
  { id: 'select-all', label: '全选', action: 'select-all', disabled: !composerMenuHasContent.value },
])

const hideContextMenu = () => {
  composerMenuVisible.value = false
}

const serializeComposerRange = (range: Range) => {
  const wrap = document.createElement('div')
  wrap.appendChild(range.cloneContents())
  return serializeComposer(wrap)
}

const composerRangeText = (range: Range | null) => {
  const input = composerRef.value
  if (!input || !range || range.collapsed || !input.contains(range.commonAncestorContainer)) return ''
  return serializeComposerRange(range)
}

const currentComposerRange = () => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (sel?.rangeCount) {
    const range = sel.getRangeAt(0)
    if (input?.contains(range.commonAncestorContainer)) return range
  }
  if (savedComposerRange && input?.contains(savedComposerRange.commonAncestorContainer)) {
    return savedComposerRange
  }
  return null
}

const writeClipboardText = async (text: string) => {
  try {
    await writeText(text)
  } catch {
    await navigator.clipboard.writeText(text)
  }
}

const readClipboardText = async () => {
  try {
    return await readText()
  } catch {
    try {
      return await navigator.clipboard.readText()
    } catch {
      return ''
    }
  }
}

const onComposerContextMenu = (event: MouseEvent) => {
  saveComposerSelection()
  const input = composerRef.value
  const range = currentComposerRange()
  composerMenuHasSelection.value = Boolean(composerRangeText(range))
  composerMenuHasContent.value = Boolean(input && serializeComposer(input).trim())
  composerMenuX.value = event.clientX
  composerMenuY.value = event.clientY
  emit('hide-selection-menu')
  composerMenuVisible.value = true
}

const applyComposerMenuRange = () => {
  restoreComposerSelection()
  return currentComposerRange()
}

const cutComposerSelection = async () => {
  const range = applyComposerMenuRange()
  const text = composerRangeText(range)
  if (!text) return
  await writeClipboardText(text)
  document.execCommand('delete')
  syncDraftFromComposer()
  resizeComposer()
  saveComposerSelection()
}

const copyComposerSelection = async () => {
  const text = composerRangeText(applyComposerMenuRange())
  if (!text) return
  await writeClipboardText(text)
}

const pasteComposerSelection = async () => {
  const text = await readClipboardText()
  if (!text) return
  insertComposerText(text)
}

const selectAllComposer = () => {
  const input = composerRef.value
  const sel = window.getSelection()
  if (!input || !sel) return
  input.focus()
  const range = document.createRange()
  range.selectNodeContents(input)
  sel.removeAllRanges()
  sel.addRange(range)
  savedComposerRange = range.cloneRange()
}

const onComposerMenuClick = async (item: MenuItem) => {
  hideContextMenu()
  if (item.action === 'cut') await cutComposerSelection()
  if (item.action === 'copy') await copyComposerSelection()
  if (item.action === 'paste') await pasteComposerSelection()
  if (item.action === 'select-all') selectAllComposer()
}

const contextMeterRef = ref<HTMLElement | null>(null)
const contextTipRef = ref<HTMLElement | null>(null)
const historyOptionRef = ref<HTMLInputElement | null>(null)
const contextTipOpen = ref(false)
const contextTipPos = ref({ x: 0, y: 0 })

const syncContextTipPos = () => {
  const el = contextMeterRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  contextTipPos.value = {
    x: Math.min(Math.max(rect.right, 264), window.innerWidth - 12),
    y: Math.max(rect.top, 12),
  }
}

const openContextTip = () => {
  syncContextTipPos()
  contextTipOpen.value = true
}

const closeContextTip = () => {
  contextTipOpen.value = false
}

// 浮层挂在 body，鼠标和键盘从圆环移到选项时视为仍在同一区域。
const onContextLeave = (event: PointerEvent | FocusEvent) => {
  const target = event.relatedTarget
  if (target instanceof Node && (contextMeterRef.value?.contains(target) || contextTipRef.value?.contains(target))) return
  closeContextTip()
}

const focusHistoryOption = (event: KeyboardEvent) => {
  if (!props.showHistoryOption) return
  event.preventDefault()
  openContextTip()
  nextTick(() => historyOptionRef.value?.focus({ preventScroll: true }))
}

const dismissContextTip = () => {
  contextMeterRef.value?.focus({ preventScroll: true })
  closeContextTip()
}

const leaveHistoryOption = (event: KeyboardEvent) => {
  // 从原触发点继续浏览，避免 Tab 跳到 body 末尾。
  if (event.shiftKey) event.preventDefault()
  contextMeterRef.value?.focus({ preventScroll: true })
}

const onContextScroll = (event: Event) => {
  if (!(event.target instanceof Node && contextTipRef.value?.contains(event.target))) closeContextTip()
}

onMounted(() => {
  // Measure the whole overlay, including monitoring/approval status and attachments.
  // The thread reserves this space without directly changing its scroll position.
  const root = composerRoot.value
  const updateHeight = (height: number) => {
    if (height > 0) emit('height-change', Math.ceil(height))
  }
  if (root && typeof ResizeObserver !== 'undefined') {
    composerObserver = new ResizeObserver(([entry]) => {
      updateHeight(entry.borderBoxSize?.[0]?.blockSize ?? root.getBoundingClientRect().height)
    })
    composerObserver.observe(root, { box: 'border-box' })
  } else if (root) {
    updateHeight(root.getBoundingClientRect().height)
  }
  window.addEventListener('resize', closeContextTip)
  window.addEventListener('blur', interruptSpeechPress)
  document.addEventListener('pointerdown', onAttachmentOutside)
  window.addEventListener('scroll', onContextScroll, true)
})

onUnmounted(() => {
  cancelSpeech()
  composerObserver?.disconnect()
  window.removeEventListener('resize', closeContextTip)
  window.removeEventListener('blur', interruptSpeechPress)
  document.removeEventListener('pointerdown', onAttachmentOutside)
  window.removeEventListener('scroll', onContextScroll, true)
})

defineExpose({
  focusComposer: restoreComposerSelection,
  fillComposer,
  insertFolderMention,
  saveComposerSelection,
  syncDraftFromComposer,
  clearComposer,
  hideContextMenu,
})
</script>

<style scoped src="./AgentChatComposer.css"></style>
