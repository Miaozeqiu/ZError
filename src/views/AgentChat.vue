<template>
  <div class="chat-page">
    <AgentChatSidebar />

    <div class="chat-workspace workspace-panel">
      <section
        ref="fileDropTarget"
        class="chat-main"
        :class="{ 'is-table-drag': tableDrag, 'is-table-drop': tableDrag?.over }"
        :style="{ '--chat-composer-height': `${composerHeight}px` }"
        @dragenter="fileDrop.enter"
        @dragover="fileDrop.over"
        @dragleave="fileDrop.leave"
        @drop="fileDrop.drop"
      >
        <Transition name="file-drop">
          <div v-if="fileDrop.hovering.value" class="file-drop-overlay" :class="{ 'is-unsupported': !fileDrop.supported.value }" role="status" aria-live="polite">
            <span class="file-drop-label">{{ fileDrop.message.value }}</span>
          </div>
        </Transition>
        <AgentChatThread
          ref="threadCompRef"
          v-model:pinned="threadPinned"
          :show-feature-cards="showFeatureCards"
          :file-manager-label="fileManagerLabel"
          @import="startImportFromCard"
          @course="startCourseFromCard"
          @organize="startOrganizeFromCard"
          @explain="startExplainFromCard"
          @quiz="startQuizFromCard"
          @graph="startGraphFromCard"
          @preview-image="openImagePreview"
          @reveal-file="revealInFileManager"
          @quote="addQuote"
          @ask="onAskSelection"
          @resume="resumeTask"
          @open-model="openModelSelector()"
          @hide-composer-menu="composerCompRef?.hideContextMenu()"
        />
        <AgentChatComposer
          ref="composerCompRef"
          v-model:draft="draft"
          :active="active"
          :speech-session-id="activeChatId"
          :thread-pinned="threadPinned"
          :composer-files="composerFiles"
          :page-available="!!availablePage"
          :attached-page-host="attachedPageHost"
          @add-page="attachPage"
          @remove-page="attachedPage = undefined"
          :composer-images="composerImages"
          :image-error="imageError"
          :quotes="quotes"
          :sending="sending"
          :can-submit="canSubmit"
          :agent-has-vision="agentHasVision"
          :agent-model-label="agentModelLabel"
          :composer-placeholder="quotes.length ? '针对引用内容提问' : composerPlaceholder"
          :context-usage-percent="contextUsage.percent"
          :context-compacting="contextCompacting"
          :context-usage-label="contextUsageLabel"
          :last-input-label="contextUsage.lastInput ? formatContextTokens(contextUsage.lastInput) : undefined"
          :context-ring-dash="contextRingDash"
          :context-usage-rows="contextUsageRows"
          :context-tip-note="contextTipNote"
          :show-history-option="agentHasVision && (contextUsage.historyImageCount > 0 || !!activeChat?.skipHistoryImages)"
          :skip-history-images="activeChat?.skipHistoryImages"
          @skip-history-images="setSkipHistoryImages"
          :file-manager-label="fileManagerLabel"
          :pending-turns="pendingMessages"
          @submit="submit"
          @queue="submit('queue')"
          @cancel-queued="cancelQueued"
          @resume-queue="resumeQueue"
          @stop="stopChat"
          @jump-thread="jumpThreadToBottom"
          @add-attachments="addAttachments"
          @add-folder="openFolderPicker"
          @open-model="openModelSelector()"
          @choose-vision-model="openModelSelector(true)"
          @remove-attachment="removeComposerAttachment"
          @remove-quote="removeQuote"
          @preview-image="openImagePreview"
          @reveal-file="revealInFileManager"
          @paste-images="pasteImages"
          @hide-selection-menu="hideSelectionMenu"
          @height-change="composerHeight = $event"
        >
          <template #permissions>
            <AgentApprovalMode v-if="active" />
          </template>
          <template #status>
            <BrowserAgentWatchBar v-if="!agentBrowserExpanded" :browser-id="activeChat?.browserId" />
            <AgentApprovalBar v-if="approvalPending" :key="approvalPending.id" :request="approvalPending" />
          </template>
        </AgentChatComposer>
        <Teleport to="body">
          <div v-if="tableDrag" class="table-drag" aria-hidden="true" :style="{ left: tableDrag.x + 'px', top: tableDrag.y + 'px' }">
            {{ tableDrag.over ? '松开引用' : tableDrag.label }}
          </div>
        </Teleport>
      </section>

      <AgentChatWritePane
        :quiz="paneQuiz"
        :quiz-explain-busy="sending"
        :write-step="openedWriteStep"
        :graph="paneGraphView"
        :folder-name="activeChat?.attachments?.[0]?.folderName || '题库'"
        @close-quiz="openedQuizKey = null"
        @close-write="openedWriteStepId = null"
        @close-graph="closeGraphPane"
        @quiz-attempt="onQuizAttempt"
        @quiz-explain="onQuizExplain"
        @quote-quiz-option="addQuote"
        @graph-select="onGraphSelect"
      />
      <AgentBrowserPane
        :active="active && (selectedAgentPane === 'browser' || agentBrowserExpanded)"
        :dismissed="!active || (!browserPaneVisible && !agentBrowserExpanded && paneQuiz?.mode !== 'homework')"
        :obscured="browserObscured || showModelSelector || folderPickerVisible || !!previewImage"
      />
    </div>

    <ModelSelectorDialog
      :show="showModelSelector"
      force-category="agent"
      :require-vision="chooseVisionModel"
      :selected-summary-model-ids="[]"
      :selected-agent-model-id="agentModel?.id || null"
      :available-models="availableModels"
      :platforms="platforms"
      @close="showModelSelector = false"
      @model-selected="onAgentModelSelected"
    />

    <FolderPickerDialog
      :visible="folderPickerVisible"
      :initial-folder-id="folderPickerInitialId"
      selection-mode="all"
      @cancel="cancelFolderPicker"
      @confirm="onFolderPicked"
    />

    <Teleport to="body">
      <Transition name="image-preview">
        <div
          v-if="previewImage"
          class="image-preview-overlay"
          @click="closeImagePreview"
        >
          <img
            class="image-preview-photo"
            :src="previewImage.imageUrl"
            :alt="previewImage.fileName"
            @click.stop
          />
          <button
            v-if="previewImage.filePath"
            class="image-preview-reveal"
            type="button"
            @click.stop="revealInFileManager(previewImage.filePath)"
          >
            {{ fileManagerLabel }}
          </button>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { useWorkspaceEvent } from '../composables/useWorkspaceEvent'
import BrowserAgentWatchBar from '../components/browser/BrowserAgentWatchBar.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  activeChat,
  activeChatId,
  composerAttachments,
  consumeComposerAttachments,
  isImageAttachment,
  startFileImportChat,
  startFolderOrganizeChat,
  draftStudyGraphChat,
  extractFolderAttachments,
  isFileAttachment,
  parseFolderTokens,
  removeComposerAttachment,
  sendChatMessage,
  estimateAgentContext,
  setChatSkipHistoryImages,
  contextCompacting,
  stopChat,
  formatQuizAttempt,
  recordQuizAttempt,
} from '../services/agent/chat'
import type { AgentChatQuote, AgentQuizAttempt } from '../services/agent/chat'
import { formatChatInput, quoteKey } from '../services/agent/chatInput'
import FolderPickerDialog from '../components/ui/FolderPickerDialog.vue'
import { databaseService } from '../services/app/database'
import type { AIModel } from '../services/model/config'
import { modelHasVision, useModelConfig } from '../services/model/config'
import ModelSelectorDialog from './home/ModelSelectorDialog.vue'
import { isTauriEnvironment } from '../services/app/environmentDetector'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import AgentApprovalBar from '../components/agent/AgentApprovalBar.vue'
import AgentApprovalMode from '../components/agent/AgentApprovalMode.vue'
import { pendingAgentApproval } from '../services/agent/agentApproval'
import AgentChatComposer from './agentChat/AgentChatComposer.vue'
import { pendingTurns, cancelQueuedTurn } from '../services/agent/turnInbox'
import { resumeQueuedTurn } from '../services/agent/chatLoop'
import { useComposerAttachments } from './agentChat/useComposerAttachments'
import { useAgentFileDrop } from './agentChat/useAgentFileDrop'
import { useTableQuotes } from './agentChat/useTableQuotes'
import { AGENT_DOCUMENT_EXTENSIONS as DOCUMENT_EXTS } from '../services/agent/attachmentFiles'
import AgentChatSidebar from './agentChat/AgentChatSidebar.vue'
import AgentChatThread from './agentChat/AgentChatThread.vue'
import AgentChatWritePane from './agentChat/AgentChatWritePane.vue'
import AgentBrowserPane from './agentChat/AgentBrowserPane.vue'
import { currentWebsiteQuestions } from '../services/agent/websiteRuntime/observations'
import { agentBrowserExpanded, agentBrowserRevealRequest, currentAgentBrowser } from '../services/agent/agentBrowser'
import { browserControlRevision, userControlsBrowser } from '../services/browser/control'
import { captureOpeningPage, pageUnavailable, sameOpeningPage, type OpeningPage } from '../services/agent/openingObservation'
import { awaitingBrowserVerification } from '../services/browser/engine/verificationHandoff'
import {
  bindAgentChatPanes,
  browserPaneVisible,
  closeGraphPane,
  finishOpenGraphStream,
  onGraphSelect,
  onOpenStudyGraph,
  onStudyGraphUpdated,
  openHomeworkPane,
  openedQuizKey,
  openedWriteStep,
  openedWriteStepId,
  paneGraphView,
  paneQuiz,
  revealBrowserPane,
  selectedAgentPane,
} from './agentChat/useAgentChatPanes'
import 'highlight.js/styles/github.css'

defineEmits<{
  'open-folder': [folderId: number]
}>()
const props = withDefaults(defineProps<{ active?: boolean; browserObscured?: boolean }>(), { active: true, browserObscured: false })

watch(agentBrowserRevealRequest, request => {
  if (props.active && request?.sessionId === activeChatId.value && !agentBrowserExpanded.value) revealBrowserPane()
})

// A CLI or background run may have navigated before this chat was selected.
// Show a preview for its actual foreground tab without taking user control.
watch(() => {
  const id = currentAgentBrowser.value?.id
  return props.active && awaitingBrowserVerification(id) ? id : undefined
}, id => {
  if (id && !agentBrowserExpanded.value && !selectedAgentPane.value) revealBrowserPane()
}, { immediate: true, flush: 'post' })

const {
  availableModels,
  platforms,
  selectedAgentModel,
  selectedTextModel,
  setSelectedAgentModel,
} = useModelConfig()

const showModelSelector = ref(false)
const chooseVisionModel = ref(false)
let composerVersion = 0
const { imageError, readingImages, addAttachments, addAttachmentPaths, addDroppedFiles, pasteImages } = useComposerAttachments({
  version: () => composerVersion, active: () => props.active,
})

const openModelSelector = (requireVision = false) => {
  chooseVisionModel.value = requireVision
  showModelSelector.value = true
}

const selectedFilePath = (selected: unknown): string => {
  if (!selected) return ''
  if (typeof selected === 'string') return selected
  if (Array.isArray(selected)) return selectedFilePath(selected[0])
  if (typeof selected === 'object' && selected !== null && 'path' in selected) {
    return String((selected as { path?: unknown }).path || '')
  }
  return ''
}

const folderPickerVisible = ref(false)
const folderPickerMode = ref<'mention' | 'organize'>('mention')
const folderPickerInitialId = computed(() => {
  const tokens = parseFolderTokens(draft.value)
  return tokens.at(-1)?.folderId ?? null
})
const showFeatureCards = computed(() => !(activeChat.value?.messages.length))
watch([() => paneQuiz.value?.mode, () => !!openedWriteStep.value, () => !!paneGraphView.value], ([quiz, write, graph]) => {
  if (quiz === 'homework') {
    if (agentBrowserExpanded.value) browserPaneVisible.value = true
  } else if (quiz) browserPaneVisible.value = false
  if (quiz || write || graph) agentBrowserExpanded.value = false
})
const approvalPending = computed(() => pendingAgentApproval(activeChat.value?.id))

const ensureAgentModel = () => {
  if (agentModel.value) return true
  alert('请先选择一个模型')
  openModelSelector()
  return false
}

const openFolderPicker = () => {
  composerCompRef.value?.saveComposerSelection()
  folderPickerMode.value = 'mention'
  folderPickerVisible.value = true
}

const cancelFolderPicker = () => {
  folderPickerVisible.value = false
  folderPickerMode.value = 'mention'
}

const resolvePickedFolderPath = async (folderId: number, folderName: string, folderPath: string) => {
  let path = String(folderPath || folderName || '').trim() || folderName
  try {
    const parts = await databaseService.getFolderPath(folderId)
    if (parts.length) path = parts.map((item) => item.name).join(' / ')
  } catch {
    // keep picker path
  }
  return path
}

const onFolderPicked = async (folderId: number, folderName: string, folderPath: string) => {
  const mode = folderPickerMode.value
  folderPickerVisible.value = false
  folderPickerMode.value = 'mention'
  if (!Number.isFinite(folderId) || folderId < 0) {
    return
  }
  const path = await resolvePickedFolderPath(folderId, folderName, folderPath)
  if (mode === 'organize') {
    if (folderId === 0) {
      alert('默认文件夹不能整理，请选择一个子文件夹')
      return
    }
    await startFolderOrganizeChat({ folderId, folderName, folderPath: path })
    return
  }
  composerCompRef.value?.insertFolderMention({
    folderId,
    folderName: folderName || '文件夹',
    folderPath: path,
  })
}

const startImportFromCard = async () => {
  if (!ensureAgentModel()) return
  if (!isTauriEnvironment()) {
    alert('此功能仅在应用中可用')
    return
  }
  try {
    const selected = await open({
      title: '选择要导入的文件',
      multiple: false,
      directory: false,
      filters: [{
        name: '文件',
        extensions: DOCUMENT_EXTS,
      }],
    })
    const filePath = selectedFilePath(selected)
    if (!filePath) return
    await startFileImportChat({ filePath })
  } catch (error) {
    console.error('选择导入文件失败:', error)
  }
}

const startOrganizeFromCard = () => {
  if (!ensureAgentModel()) return
  folderPickerMode.value = 'organize'
  folderPickerVisible.value = true
}

const fillComposer = async (text: string) => {
  await composerCompRef.value?.fillComposer(text)
}

const startCourseFromCard = () => {
  if (draft.value.trim()) return composerCompRef.value?.focusComposer()
  void fillComposer('帮我完成网课：')
}

const startExplainFromCard = () => {
  void fillComposer('请讲解这道题：')
}

const startQuizFromCard = () => {
  void fillComposer('请从题库出几道选择题练习。先看掌握度和练习记录，优先出未掌握或最近答错的，然后用 present_quiz 出示可点选的题目，给这次练习起个短标题，不要把选项写成普通列表。')
}

const startGraphFromCard = () => {
  draftStudyGraphChat()
}
const agentModel = computed(() => selectedAgentModel.value || selectedTextModel.value)
const agentModelLabel = computed(() => agentModel.value?.displayName || '选择模型')
const agentHasVision = computed(() => modelHasVision(agentModel.value))
const composerPlaceholder = '问问题，可粘贴或选择图片'

const onAgentModelSelected = (model: AIModel) => {
  setSelectedAgentModel(model.id)
  showModelSelector.value = false
}

const draft = ref('')
const quotes = ref<AgentChatQuote[]>([])
const composerHeight = ref(108)
const composerCompRef = ref<{
  fillComposer: (text: string) => Promise<void>
  focusComposer: () => void
  insertFolderMention: (folder: { folderId: number; folderName: string; folderPath: string }) => void
  saveComposerSelection: () => void
  syncDraftFromComposer: () => void
  clearComposer: () => void
  hideContextMenu: () => void
} | null>(null)
const attachedPage = ref<OpeningPage>()
const attachedPageHost = computed(() => attachedPage.value && new URL(attachedPage.value.url).host)
const readAvailablePage = () => {
  const tab = currentAgentBrowser.value
  const sessionId = activeChatId.value
  if (!sessionId || !tab?.url) return
  return captureOpeningPage({ id: tab.id, url: tab.url,
    revision: browserControlRevision(sessionId), userControls: userControlsBrowser(sessionId) })
}
const availablePage = computed(readAvailablePage)
const attachPage = () => {
  attachedPage.value = readAvailablePage()
  imageError.value = attachedPage.value ? '' : pageUnavailable
}

const composerFiles = computed(() => composerAttachments.value.filter(isFileAttachment))
const composerImages = computed(() => composerAttachments.value.filter(isImageAttachment))
const CONTEXT_RING = 2 * Math.PI * 7.2

const formatContextTokens = (value: number) => {
  const amount = Math.max(0, Math.round(value))
  if (amount >= 1024) {
    const k = amount / 1024
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`
  }
  return String(amount)
}

const composerTurn = computed(() => {
  const text = draft.value.trim()
  const files = composerFiles.value
  const images = composerImages.value
  const message = text || (files.length
    ? `我附上了「${files.map(item => item.fileName).join('、')}」。`
    : images.length ? '请看我附上的图片。' : attachedPage.value ? '请概括我附上的网页。' : '')
  return { message, attachments: [...files, ...images, ...extractFolderAttachments(text)] }
})

const contextUsage = computed(() => estimateAgentContext(
  activeChat.value,
  formatChatInput(composerTurn.value.message, quotes.value),
  composerTurn.value.attachments,
))

const setSkipHistoryImages = (skip: boolean) => {
  if (activeChat.value) setChatSkipHistoryImages(activeChat.value.id, skip)
}

const contextUsageLabel = computed(() => {
  const usage = contextUsage.value
  return `${formatContextTokens(usage.used)} / ${formatContextTokens(usage.limit)} · ${usage.percent < 1 && usage.used > 0 ? usage.percent.toFixed(1) : Math.round(usage.percent)}%`
})

const contextRingDash = computed(() => {
  const filled = Math.max(0.8, (contextUsage.value.percent / 100) * CONTEXT_RING)
  return `${filled} ${CONTEXT_RING}`
})

const contextUsageRows = computed(() => {
  const usage = contextUsage.value
  const rows = [
    { label: '系统提示', value: usage.system },
    { label: '工具定义', value: usage.tools },
    { label: '前文摘要', value: usage.summary },
    { label: '历史对话', value: usage.history },
    { label: '工具结果', value: usage.toolResults },
    { label: '历史图片', value: usage.historyImages },
    { label: '学习状态', value: usage.study },
    { label: '实时状态', value: usage.live },
    { label: '当前输入', value: usage.draft },
    { label: '本次图片', value: usage.pendingImages },
    { label: '估算校准', value: usage.adjustment },
    { label: '剩余', value: usage.remain },
    { label: '输出预留', value: usage.outputReserve || 0 },
  ]
  return rows
    .filter((row) => row.label === '剩余' || row.value > 0 || (row.label === '历史图片' && usage.historyImageCount))
    .map((row) => ({ label: row.label, value: formatContextTokens(row.value) }))
})

const contextTipNote = computed(() => {
  if (contextCompacting.value) return '正在后台压缩前文…'
  const { compactedCount: count, historyImageCount, estimatedWindow } = contextUsage.value
  return [estimatedWindow ? '按 64k 窗口估算' : '',
    '可用量已扣除输出预留与安全余量',
    historyImageCount && !agentHasVision.value ? '当前模型不支持看图，已跳过历史图片' : '',
    count ? `早期 ${count} 条已归档，原文仍可检索` : ''].filter(Boolean).join('；')
})

const isDiskPath = (path?: string) => {
  const value = String(path || '').trim()
  return Boolean(value) && !value.startsWith('image:') && !value.startsWith('folder:') && !value.startsWith('data:')
}

const fileManagerLabel = /Mac/i.test(navigator.userAgent)
  ? '在访达中显示'
  : /Win/i.test(navigator.userAgent)
    ? '在资源管理器中显示'
    : '在文件夹中显示'

const previewImage = ref<{ imageUrl: string; fileName: string; filePath?: string } | null>(null)
const fileDropTarget = ref<HTMLElement | null>(null)
const fileDrop = useAgentFileDrop({
  target: fileDropTarget,
  enabled: () => props.active && !props.browserObscured && !agentBrowserExpanded.value && !showModelSelector.value && !folderPickerVisible.value && !previewImage.value,
  paths: addAttachmentPaths, files: addDroppedFiles,
  error: message => { imageError.value = message },
})

const openImagePreview = (item: { imageUrl?: string; fileName?: string; filePath?: string }) => {
  if (!item.imageUrl) return
  previewImage.value = {
    imageUrl: item.imageUrl,
    fileName: item.fileName || '图片',
    filePath: isDiskPath(item.filePath) ? item.filePath : undefined,
  }
}

const closeImagePreview = () => {
  previewImage.value = null
}

const revealInFileManager = async (filePath: string) => {
  if (!isDiskPath(filePath) || !isTauriEnvironment()) return
  try {
    await invoke('reveal_in_file_manager', { path: filePath })
  } catch (error) {
    console.error('打开文件位置失败:', error)
  }
}

const onPreviewKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') closeImagePreview()
}
const pendingMessages = computed(() => pendingTurns(activeChatId.value))
const handingOver = computed(() => pendingMessages.value.some(item => item.steer))
const runningMessage = computed(() => activeChat.value?.messages.find(message => message.status === 'streaming'))
const sending = computed(() => Boolean(runningMessage.value) || handingOver.value)
const cancelQueued = (id: string) => {
  if (activeChatId.value) cancelQueuedTurn(activeChatId.value, id)
}
const resumeQueue = () => {
  if (activeChatId.value) void resumeQueuedTurn(activeChatId.value)
}

const canSubmit = computed(() =>
  Boolean((draft.value.trim() || composerFiles.value.length || composerImages.value.length || attachedPage.value || quotes.value.length)
    && runningMessage.value?.kind !== 'tool' && !handingOver.value && !readingImages.value)
)

const addQuote = (input: AgentChatQuote) => {
  const quote = typeof input === 'string' ? input.replace(/\r\n?/g, '\n').trim() : input
  const key = quoteKey(quote)
  if (quote && !quotes.value.some(item => quoteKey(item) === key)) quotes.value.push(quote)
  composerCompRef.value?.focusComposer()
}

const tableDrag = useTableQuotes(fileDropTarget, () => props.active ? activeChatId.value : null, addQuote)

const removeQuote = (index: number) => {
  quotes.value.splice(index, 1)
  composerCompRef.value?.focusComposer()
}

const onQuizAttempt = (messageId: string, attempt: AgentQuizAttempt) => {
  const sessionId = activeChatId.value
  if (sessionId) recordQuizAttempt(sessionId, messageId, attempt)
}

const onQuizExplain = async (messageId: string, attempt: AgentQuizAttempt) => {
  const sessionId = activeChatId.value
  if (!sessionId || sending.value || !ensureAgentModel()) return
  const { stepId, uid } = attempt
  const source = activeChat.value?.messages.find(message => message.id === messageId)
  if (!source) return
  if (!source.quizAttempts?.some(item => item.stepId === stepId && item.uid === uid && item.kind !== 'note')) {
    recordQuizAttempt(sessionId, messageId, attempt)
  }
  threadPinned.value = true
  const turn = sendChatMessage(formatQuizAttempt(attempt), undefined, {
    sessionId, quizAttemptRef: { messageId, stepId, uid },
  })
  await nextTick()
  jumpThreadToBottom()
  await turn
}

const submit = async (whileBusy: 'steer' | 'queue' = 'steer') => {
  composerCompRef.value?.syncDraftFromComposer()
  if (!canSubmit.value) return
  if (composerImages.value.length && !agentHasVision.value) {
    openModelSelector(true)
    return
  }
  const { message, attachments } = composerTurn.value
  if (attachedPage.value && !sameOpeningPage(attachedPage.value, readAvailablePage())) {
    imageError.value = pageUnavailable
    return
  }
  const options = { quotes: quotes.value, whileBusy, openingPage: attachedPage.value }
  attachedPage.value = undefined
  consumeComposerAttachments()
  imageError.value = ''
  composerCompRef.value?.clearComposer()
  quotes.value = []
  threadPinned.value = true
  const turn = sendChatMessage(message, attachments, options)
  await nextTick()
  jumpThreadToBottom()
  await turn
}

const threadCompRef = ref<{
  jumpThreadToBottom: () => void
  hideSelectionMenu: () => void
} | null>(null)
const threadPinned = ref(true)

const jumpThreadToBottom = () => threadCompRef.value?.jumpThreadToBottom()
const hideSelectionMenu = () => threadCompRef.value?.hideSelectionMenu()

const resumeTask = async (messageId: string) => {
  const sessionId = activeChatId.value
  if (!sessionId || sending.value || !ensureAgentModel()) return
  // A continue action does not consume the user's draft or its attachments.
  threadPinned.value = true
  try {
    const turn = sendChatMessage('继续', undefined, { sessionId, resumeFrom: messageId })
    await nextTick()
    jumpThreadToBottom()
    await turn
  } catch (error) {
    if (sessionId === activeChatId.value) imageError.value = error instanceof Error ? error.message : '任务已变化'
  }
}

const onAskSelection = async (text: string) => {
  addQuote(text)
  if (!draft.value.trim()) await fillComposer('请解释这段内容。')
}

const onComposerPrefill = async (event: Event) => {
  const text = (event as CustomEvent<string>).detail
  await nextTick()
  await fillComposer(text)
}

watch(sending, (busy) => {
  if (busy) return
  finishOpenGraphStream()
}, { immediate: true })

watch(activeChatId, () => {
  attachedPage.value = undefined
  composerVersion++
  composerCompRef.value?.clearComposer()
  quotes.value = []
  imageError.value = ''
  threadPinned.value = true
})

bindAgentChatPanes()
watch([() => props.active, () => activeChatId.value, () => {
  const browser = currentAgentBrowser.value
  return browser && activeChatId.value ? currentWebsiteQuestions(browser.id, activeChatId.value, browser.url) : undefined
}], ([active, , assignment]) => {
  if (active && typeof assignment === 'string' && assignment) openHomeworkPane(assignment)
}, { immediate: true })

onMounted(() => {
  document.addEventListener('keydown', onPreviewKeydown)
  window.addEventListener('study-graph-updated', onStudyGraphUpdated)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onPreviewKeydown)
  window.removeEventListener('study-graph-updated', onStudyGraphUpdated)
})
useWorkspaceEvent('agent', 'prefill-agent-composer', onComposerPrefill)
useWorkspaceEvent('agent', 'open-study-graph', onOpenStudyGraph)
</script>

<style scoped>
.chat-page {
  height: 100%;
  display: flex;
}

.file-drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  border-radius: inherit;
  background: color-mix(in srgb, var(--accent-primary, #3b82f6) 11%, transparent);
  pointer-events: none;
}
.file-drop-label {
  padding: 12px 22px;
  border-radius: 14px;
  background: var(--bg-secondary, #fff);
  color: var(--text-primary, #17212e);
  font-size: 16px;
  font-weight: 600;
  box-shadow: 0 4px 18px rgb(0 0 0 / 12%);
}
.file-drop-overlay.is-unsupported .file-drop-label { color: var(--color-error, #c2410c); }
.file-drop-enter-active, .file-drop-leave-active { transition: opacity 120ms cubic-bezier(0.23, 1, 0.32, 1); }
.file-drop-enter-from, .file-drop-leave-to { opacity: 0; }
:where(html[data-motion="reduced"]) {
  .file-drop-enter-active, .file-drop-leave-active { transition: none; }
}

.chat-workspace {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.chat-main {
  --chat-max-width: 720px;
  --chat-gutter: 20px;
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary, #fff);
}

.chat-main.is-table-drag :deep(.composer-box) {
  outline: 1px dashed color-mix(in srgb, var(--text-secondary) 50%, transparent);
  outline-offset: 3px;
}

.chat-main.is-table-drop :deep(.composer-box) {
  outline: 1px solid var(--text-secondary);
}

.table-drag {
  position: fixed;
  z-index: 12000;
  pointer-events: none;
  user-select: none;
  max-width: 220px;
  box-sizing: border-box;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  border-radius: 10px;
  border: 1px solid var(--border-primary);
  padding: 7px 12px;
  color: var(--text-primary);
  font-size: 13px;
  background: var(--bg-secondary);
  box-shadow: 0 4px 16px rgb(0 0 0 / 10%);
}

.image-preview-overlay {
  position: fixed;
  inset: 0;
  z-index: 12000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 32px;
  background: color-mix(in srgb, #000 62%, transparent);
  cursor: zoom-out;
}

.image-preview-photo {
  max-width: min(92vw, 1100px);
  max-height: min(82vh, 860px);
  border-radius: 10px;
  object-fit: contain;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.36);
  cursor: default;
}

.image-preview-reveal {
  height: 32px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, #fff 16%, transparent);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
}

.image-preview-reveal:hover {
  background: color-mix(in srgb, #fff 24%, transparent);
}

.image-preview-enter-active,
.image-preview-leave-active {
  transition: opacity 0.16s ease;
}

.image-preview-enter-from,
.image-preview-leave-to {
  opacity: 0;
}
</style>
