<template>
  <div class="chat-thread-root">
        <div class="chat-thread-wrap">
          <div
            ref="threadRef"
            class="chat-thread"
            tabindex="0"
            aria-label="对话内容"
            @scroll.passive="updateThreadPinned"
            @wheel.capture.passive="onThreadWheel"
            @touchstart.passive="onThreadTouchStart"
            @touchmove.passive="onThreadTouchMove"
            @pointerdown="onThreadPointerDown"
            @contextmenu="onThreadContextMenu"
          >
            <AgentChatFeatureCards
              v-if="showFeatureCards"
              @course="emit('course')"
              @import="emit('import')"
              @organize="emit('organize')"
              @explain="emit('explain')"
              @quiz="emit('quiz')"
              @graph="emit('graph')"
            />
            <div
              v-for="{ message, sections, elapsed, timing, hasProcess, compactFailure, notice } in displayedTurns"
              :key="message.id"
              class="chat-turn"
              :class="`is-${message.role}`"
            >
              <div v-if="message.role === 'user'" v-send-motion="message" class="user-turn">
                <AgentQuoteCard
                  v-for="(quote, index) in message.quotes ?? message.quizOptionQuotes"
                  :key="index"
                  :quote="quote"
                />
                <div v-if="imagesForMessage(activeChat, message).length" class="user-images">
                  <template v-for="item in imagesForMessage(activeChat, message)" :key="item.filePath">
                    <img
                      v-if="item.imageUrl"
                      class="user-image"
                      :src="item.imageUrl"
                      :alt="item.fileName"
                      title="预览图片"
                      @click="emit('preview-image', item)"
                    />
                    <div v-else class="user-image is-missing">图片</div>
                  </template>
                </div>
                <div v-if="filesForMessage(activeChat, message).length" class="user-files">
                  <div
                    v-for="item in filesForMessage(activeChat, message)"
                    :key="item.filePath"
                    class="user-file"
                    :class="{ 'is-openable': isDiskPath(item.filePath) }"
                    :title="isDiskPath(item.filePath) ? fileManagerLabel : item.fileName"
                    @click="emit('reveal-file', item.filePath)"
                  >
                    <span class="user-file-icon" :class="'is-' + fileTypeOf(item.fileName)">
                      {{ fileTypeLabel(item.fileName) }}
                    </span>
                    <span class="user-file-name">{{ item.fileName }}</span>
                  </div>
                </div>
                <AgentQuizReview
                  v-if="quizReviews.has(message.id)"
                  :review="quizReviews.get(message.id)!"
                />
                <div v-else-if="message.content" class="user-bubble">
                  <template v-for="(part, partIndex) in parseMessageParts(message.content)" :key="partIndex">
                    <span v-if="part.type === 'folder'" class="folder-mention">
                      <span class="folder-mention-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                        </svg>
                      </span>
                      <span class="folder-mention-name">{{ part.folderName }}</span>
                    </span>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </div>
              </div>
              <div v-else class="assistant-turn" :class="{ 'is-failure-card': compactFailure }">
                <button
                  v-if="hasProcess"
                  class="task-elapsed reasoning-toggle"
                  type="button"
                  :aria-expanded="processStates.get(message.id) ?? false"
                  :aria-controls="`${processPanelId}-${message.id}`"
                  @pointerdown.left="preparePanel($event, processStates, message.id)"
                  @click="togglePanel($event, processStates, message.id)"
                >
                  <span>{{ elapsed || '任务过程' }}</span>
                  <Icon class="reasoning-chevron" icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" />
                </button>
                <div v-else-if="elapsed" class="task-elapsed">{{ elapsed }}</div>

                <div
                  v-for="section in sections"
                  :id="section.process ? `${processPanelId}-${message.id}` : undefined"
                  :key="section.process ? 'process' : 'reply'"
                  class="thread-section"
                  :class="{ 'is-process disclosure-panel': section.process, 'is-open': section.process && processStates.get(message.id) }"
                  :inert="section.process && !processStates.get(message.id) || undefined"
                >
                  <div class="thread-section-body">
                    <template v-if="!section.process || processStates.has(message.id)">
                      <div v-if="section.process && timing" class="task-breakdown">{{ timing }}</div>
                      <div v-if="section.reasoning" class="assistant-reasoning">
                        <button
                          class="reasoning-toggle"
                          type="button"
                          :aria-expanded="expandedReasoning.get(message.id) ?? false"
                          :aria-controls="`${reasoningPanelId}-${message.id}`"
                          @click="togglePanel($event, expandedReasoning, message.id)"
                        >
                          <span>{{ reasoningLabel(message.reasoningDurationMs) }}</span>
                          <Icon class="reasoning-chevron" icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" />
                        </button>
                        <div
                          :id="`${reasoningPanelId}-${message.id}`"
                          class="reasoning-panel disclosure-panel"
                          :class="{ 'is-open': expandedReasoning.get(message.id) }"
                          :inert="!expandedReasoning.get(message.id) || undefined"
                        >
                          <div class="reasoning-clip">
                            <div class="reasoning-content">{{ message.reasoning }}</div>
                          </div>
                        </div>
                      </div>
                      <template v-for="block in section.timeline" :key="block.key">
                        <button
                          v-if="block.type === 'step' && block.groupHead"
                          class="activity-line is-group-toggle"
                          type="button"
                          :aria-description="block.groupHead.failed ? '可展开查看未成功的步骤' : undefined"
                          :aria-expanded="toolGroupStates.get(block.groupHead.key) ?? false"
                          :aria-controls="`${toolPanelId}-${block.key}`"
                          @pointerdown.left="preparePanel($event, toolGroupStates, block.groupHead.key)"
                          @click="togglePanel($event, toolGroupStates, block.groupHead.key)"
                        >
                          <span v-if="block.groupHead.activeStep && !toolGroupStates.get(block.groupHead.key)" class="activity-text is-live">
                            {{ activeToolLabel(block.groupHead.activeStep) }}
                          </span>
                          <span v-else class="activity-text">{{ activitySummary(block.groupHead) }}</span>
                          <Icon class="search-results-chevron" icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" />
                        </button>
                        <div
                          v-if="block.type === 'step'"
                          :id="block.groupHead ? `${toolPanelId}-${block.key}` : undefined"
                          :class="{ 'tool-group-panel disclosure-panel': block.groupHead, 'is-open': block.groupHead && toolGroupStates.get(block.groupHead.key) }"
                          :inert="block.groupHead && !toolGroupStates.get(block.groupHead.key) || undefined"
                        >
                          <div :class="{ 'tool-group-content': block.groupHead }">
                            <template v-if="!block.groupHead || toolGroupStates.has(block.groupHead.key)">
                              <div
                                v-for="{ key, step, message: stepMessage, quiz } in block.groupHead?.entries ?? [block]"
                                :key="key"
                                class="activity-entry"
                                :class="{ 'is-group-child': block.groupHead }"
                              >
                                <component
                                  v-if="!block.catalog && (step.name !== 'present_quiz' || !quiz)"
                                  :is="canExpandStep(step) ? 'button' : 'div'"
                                  class="activity-line"
                                  :class="`is-${step.status}`"
                                  :type="canExpandStep(step) ? 'button' : undefined"
                                  :aria-expanded="canExpandStep(step) ? stepPanelStates.get(key) ?? false : undefined"
                                  :aria-controls="canExpandStep(step) ? `${stepPanelId}-${key}` : undefined"
                                  @click="canExpandStep(step) && togglePanel($event, stepPanelStates, key)"
                                >
                                  <span v-if="step.status === 'failed'" class="activity-icon" role="img" aria-label="步骤未成功">
                                    <svg v-if="compactFailure" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                                      <path fill="currentColor" fill-rule="evenodd" d="M8 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm-.75-10.5a.75.75 0 0 1 1.5 0V8a.75.75 0 0 1-1.5 0ZM8 12a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" />
                                    </svg>
                                    <Icon v-else icon="lucide:x" width="14" height="14" />
                                  </span>
                                  <span v-else class="activity-icon" aria-hidden="true">
                                    <Icon :icon="activityIconName(step.name)" width="14" height="14" />
                                  </span>
                                  <span
                                    class="activity-text"
                                    :class="{
                                      'is-live': step.status === 'running' && (!block.groupHead || toolGroupStates.get(block.groupHead.key)),
                                      'is-url': /https?:\/\//i.test(step.label),
                                    }"
                                    :title="block.groupHead || /https?:\/\//i.test(step.label) ? activityStepLabel(step) : undefined"
                                  >{{ activityStepLabel(step) }}</span>
                                  <Icon
                                    v-if="canExpandStep(step)"
                                    class="search-results-chevron"
                                    icon="lucide:chevron-right"
                                    width="14"
                                    height="14"
                                    aria-hidden="true"
                                  />
                                </component>
                                <div
                                  v-if="canExpandStep(step)"
                                  :id="`${stepPanelId}-${key}`"
                                  class="step-panel disclosure-panel"
                                  :class="{ 'is-open': stepPanelStates.get(key) }"
                                  :inert="!stepPanelStates.get(key) || undefined"
                                >
                                  <p v-if="step.status === 'failed' && stepPanelStates.has(key)" class="activity-detail">{{ step.detail }}</p>
                                  <div v-if="step.status === 'done' && stepPanelStates.has(key)" class="search-results-block" @wheel="onSearchResultsWheel">
                                    <TransitionGroup name="search-result-item" tag="div" class="search-results-list">
                                      <button
                                        v-for="item in searchResultsFor(step)"
                                        :key="item.url"
                                        class="search-result-card"
                                        type="button"
                                        @click="openSearchResult(item.url)"
                                      >
                                        <span class="search-result-title-row">
                                          <span class="search-result-favicon-wrap">
                                            <Icon icon="lucide:globe" width="14" height="14" />
                                            <img
                                              class="search-result-favicon"
                                              :src="item.siteIcon || faviconUrlFor(item.url)"
                                              alt=""
                                              loading="lazy"
                                              @error="hideBrokenFavicon"
                                            />
                                          </span>
                                          <span class="search-result-title">{{ item.title }}</span>
                                        </span>
                                        <span v-if="item.snippet" class="search-result-snippet">{{ item.snippet }}</span>
                                        <span class="search-result-url">{{ item.url }}</span>
                                      </button>
                                    </TransitionGroup>
                                    <span v-if="!searchResultsFor(step).length" class="search-empty">没有找到可展示的搜索结果</span>
                                  </div>
                                </div>

                                <AgentCampusCatalog
                                  v-if="block.catalog"
                                  :catalog="block.catalog"
                                  :message-id="stepMessage.id"
                                />
                                <AgentQuizCard
                                  v-if="quiz"
                                  :title="quizTitleFor(step)"
                                  :meta="quizCardMeta(stepMessage, step.id, quiz, isBrowseQuizStep(step))"
                                  :open="isQuizOpen(stepMessage.id, step.id)"
                                  @click="toggleQuiz(stepMessage.id, step.id)"
                                />

                                <div
                                  v-if="step.name === 'save_questions' && step.preview?.length"
                                  class="write-block"
                                  :class="{ 'is-running': step.status === 'running', 'is-open': openedWriteStepId === step.id }"
                                >
                                  <button class="write-head" type="button" @click="openWrite(step.id)">
                                    <span class="write-file">
                                      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                        <path d="M14 2v6h6" />
                                      </svg>
                                      {{ activeChat.attachments?.[0]?.folderName || '题库' }}
                                    </span>
                                    <span class="write-stat">+{{ step.previewCount || step.preview.length }}</span>
                                  </button>
                                  <div class="write-body">
                                    <div
                                      v-for="(item, index) in visiblePreview(step)"
                                      :key="`${step.id}-${index}`"
                                      class="write-item"
                                    >
                                      <span class="write-gutter">+</span>
                                      <div class="write-question">
                                        <div class="write-q-top">
                                          <span class="write-index">{{ index + 1 }}</span>
                                          <span
                                            v-if="item.question_type"
                                            class="write-type"
                                            :class="`is-${typeTagKind(item.question_type)}`"
                                          >
                                            {{ item.question_type }}
                                          </span>
                                        </div>
                                        <div class="write-stem">{{ item.question }}</div>
                                        <div v-if="parseOptions(item.options).length" class="write-options">
                                          <div
                                            v-for="option in parseOptions(item.options)"
                                            :key="`${step.id}-${index}-${option.key}-${option.text}`"
                                            class="write-option"
                                          >
                                            <span v-if="option.key" class="write-opt-key">{{ option.key }}</span>
                                            <span class="write-opt-text">{{ option.text }}</span>
                                          </div>
                                        </div>
                                        <div v-if="item.answer" class="write-answer">
                                          <span class="write-answer-label">答案</span>
                                          <span class="write-answer-text">{{ item.answer }}</span>
                                        </div>
                                      </div>
                                    </div>
                                    <div class="write-fade">
                                      <button class="write-more" type="button" @click="openWrite(step.id)">
                                        查看所有 {{ step.previewCount || step.preview.length }} 道
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </template>
                          </div>
                        </div>
                        <button
                          v-else-if="block.catalogOriginal"
                          class="activity-line is-group-toggle"
                          type="button"
                          :aria-controls="`${stepPanelId}-original-${block.key}`"
                          :aria-expanded="stepPanelStates.get(block.key) ?? false"
                          @click="togglePanel($event, stepPanelStates, block.key)"
                        >
                          <span class="activity-text">查看原回复</span>
                          <Icon class="search-results-chevron" icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" />
                        </button>
                        <div
                          v-if="block.type === 'text' && block.content.trim()"
                          v-show="!block.catalogOriginal || stepPanelStates.get(block.key)"
                          :id="block.catalogOriginal ? `${stepPanelId}-original-${block.key}` : undefined"
                          class="assistant-text"
                          :class="{ dark: themeState.isDark }"
                        >
                          <MarkdownRender
                            v-if="!block.catalogOriginal || stepPanelStates.get(block.key)"
                            :key="block.key"
                            custom-id="agent-chat"
                            :courses="block.process ? undefined : siteCourses.get(message.id)"
                            mode="chat"
                            :content="block.content"
                            :final="message.status !== 'streaming'"
                            :index-key="block.key"
                            :max-live-nodes="0"
                            :fade="false"
                            :smooth-streaming="message.status === 'streaming' && !(message.steps || []).length"
                            :typewriter="false"
                            html-policy="safe"
                            :render-code-blocks-as-pre="true"
                            :d2-props="{ progressiveRender: true, progressiveIntervalMs: 450 }"
                          />
                        </div>
                      </template>
                    </template>
                  </div>
                </div>

                <template v-for="item in message.attachments" :key="item.filePath">
                  <AgentGeneratedImage v-if="item.generatedBy" :image="item" @preview="emit('preview-image', item)" />
                </template>

                <AgentQuizCard
                  v-for="homework in homeworkByMessage.get(message.id)"
                  :key="homework.assignmentId"
                  :title="homework.title || '课程作业'"
                  :meta="`共 ${homework.total} 题`"
                  :open="openedQuizKey === homeworkPaneKey(homework.assignmentId)"
                  @click="openHomeworkPane(homework.assignmentId)"
                />

                <AgentQuizCard
                  v-if="fallbackQuizCards(message).length"
                  :title="quizTitleFor(undefined, `${message.id}-md`)"
                  :meta="quizCardMeta(message, `${message.id}-md`, fallbackQuizCards(message))"
                  :open="isQuizOpen(message.id, `${message.id}-md`)"
                  @click="toggleQuiz(message.id, `${message.id}-md`)"
                />

                <AgentImportTemplateOffer
                  v-for="offer in message.importTemplateOffers || []" :key="offer.id"
                  :session-id="activeChatId || ''" :message-id="message.id" :offer="offer"
                />
                <AgentLoginForm
                  v-if="loginRequest && message.status === 'streaming'"
                  :key="loginRequest.id"
                  :request="loginRequest"
                  @contextmenu.stop
                />
                <div v-else-if="message.status === 'streaming' && waitingForWebsiteVerification" class="assistant-notice" role="status">
                  请在浏览器完成验证码并点击登录，登录成功后会自动继续。
                </div>
                <div v-else-if="message.status === 'streaming' && message.awaitingVideo" class="assistant-notice" role="status">正在监控视频，等待完成后继续任务</div>
                <AgentThinking v-else-if="waitingForReply(message)" />
                <AgentChatError
                  v-if="message.error && hasTurnError(message)"
                  :message="message.error"
                  @open-model="emit('open-model')"
                />
                <div v-if="notice || resumeId === message.id" class="task-footer">
                  <span v-if="notice" class="chat-stopped" role="status">{{ notice }}</span>
                  <button v-if="resumeId === message.id" type="button" class="resume-task" @click="emit('resume', message.id)">
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M2.5 2a1 1 0 0 1 1.52-.85l6.5 4a1 1 0 0 1 0 1.7l-6.5 4A1 1 0 0 1 2.5 10Z" />
                    </svg>
                    继续任务
                  </button>
                </div>
              </div>
            </div>
            <div class="chat-thread-spacer" aria-hidden="true"></div>
          </div>
          <div
            class="custom-scrollbar"
            :class="{ 'is-visible': threadScroll.visible }"
            ref="threadBarRef"
            @mousedown="onThreadScrollbarDown"
          >
            <div class="custom-scrollbar-thumb" ref="threadThumbRef"></div>
          </div>
          </div>

    <UnifiedContextMenu
      :visible="selectionMenuVisible"
      :x="selectionMenuX"
      :y="selectionMenuY"
      :menu-items="selectionMenuItems"
      exclusive-key="agent-chat-selection-menu"
      @item-click="onSelectionMenuClick"
      @close="selectionMenuVisible = false"
    />
  </div>
</template>

<script setup lang="ts">
import { useThreadView } from './useThreadView'
import { defineAsyncComponent, computed, ref, useId, watch, type ObjectDirective } from 'vue'
import { Icon } from '@iconify/vue/offline'
import AgentImportTemplateOffer from '../../components/agent/AgentImportTemplateOffer.vue'
import AgentGeneratedImage from './AgentGeneratedImage.vue'
import AgentLoginForm from '../../components/agent/AgentLoginForm.vue'
import { chatLoginRequests, pendingWebsiteVerification } from '../../services/agent/chatLogin'
import { activeChat, activeChatId, activeModelRequests, parseMessageParts } from '../../services/agent/chat'
import { resumableTurn } from '../../services/agent/taskGoals'
import type { AgentChatMessage } from '../../services/agent/chat'
import { themeState } from '../../composables/useTheme'

import { activityIconName } from '../../utils/ui/agentIcons'
import { activeToolLabel, activitySummary } from './activitySummary'
import type { HomeworkProgress } from '../../services/agent/homeworkProgress'
import type { ImportTaskStep } from '../../services/app/importTasks'
import { fileTypeLabel, fileTypeOf } from '../../utils/ui/fileKind'
import { parseOptions } from '../../utils/question/quizPractice'
import UnifiedContextMenu from '../../components/ui/UnifiedContextMenu.vue'
import AgentChatError from './AgentChatError.vue'
import AgentThinking from './AgentThinking.vue'
import AgentChatFeatureCards from './AgentChatFeatureCards.vue'
import AgentQuizCard from './AgentQuizCard.vue'
import AgentCampusCatalog from './AgentCampusCatalog.vue'
import { coursesByMessage } from '../../services/agent/siteCourses'
import AgentQuizReview from './AgentQuizReview.vue'
import AgentQuoteCard from './AgentQuoteCard.vue'
import {
  filesForMessage,
  imagesForMessage,
  searchQueryFor,
  searchResultsFor,
  isBrowseQuizStep,
  isCompletedTask,
  quizReviewsFor,
  quizCardMeta,
  quizTitleFor,
  reasoningLabel,
  taskElapsedLabel,
  taskTimingLabel,
  threadTurns,
  typeTagKind,
  visiblePreview,
} from './threadDisplay'
import {
  fallbackQuizCards,
  homeworkPaneKey,
  isQuizOpen,
  openedQuizKey,
  openHomeworkPane,
  openWrite,
  openedWriteStepId,
  toggleQuiz,
} from './useAgentChatPanes'

defineProps<{
  showFeatureCards: boolean
  fileManagerLabel: string
}>()

const MarkdownRender = defineAsyncComponent(() => import('./markdown').then(module => module.default))

const threadPinned = defineModel<boolean>('pinned', { default: true })

// 新对话可能在同一个 tick 内先建空会话再追加首轮。只识别原列表的追加，切换或恢复历史时不重播。
let justSent: AgentChatMessage | undefined
watch(
  [() => activeChat.value?.messages, () => activeChat.value?.messages.length ?? 0],
  ([messages, count], [previous, before]) => {
    const sent = messages === previous && count > before ? messages?.[before] : undefined
    justSent = sent?.role === 'user' && !sent.kind ? sent : undefined
  },
  { flush: 'sync' },
)

const vSendMotion: ObjectDirective<HTMLElement, AgentChatMessage> = {
  beforeMount(el, { value }) {
    if (value !== justSent) return
    justSent = undefined
    el.classList.add('is-entering')
  },
  mounted(el) {
    if (!el.classList.contains('is-entering')) return
    // 只等当前气泡本身。动画被取消、窗口隐藏或系统关闭动效时也清除标记。
    const transitions = el.getAnimations?.() ?? []
    void Promise.allSettled(transitions.map(transition => transition.finished))
      .then(() => el.classList.remove('is-entering'))
  },
}

const loginRequest = computed(() => chatLoginRequests.get(activeChatId.value || ''))
const waitingForWebsiteVerification = computed(() => pendingWebsiteVerification.has(activeChatId.value || ''))
const quizReviews = computed(() => quizReviewsFor(activeChat.value?.messages || []))
const homeworkByMessage = computed(() => {
  const reports = new Map<string, HomeworkProgress[]>()
  for (const report of activeChat.value?.homework || []) {
    if (!report.messageId) continue
    const group = reports.get(report.messageId)
    if (group) group.push(report)
    else reports.set(report.messageId, [report])
  }
  return reports
})

const emit = defineEmits<{
  course: []
  import: []
  organize: []
  explain: []
  quiz: []
  graph: []
  'preview-image': [item: { imageUrl?: string; fileName?: string; filePath?: string }]
  'reveal-file': [filePath: string]
  quote: [text: string]
  ask: [text: string]
  resume: [messageId: string]
  'open-model': []
  'hide-composer-menu': []
}>()

const isDiskPath = (path?: string) => {
  const value = String(path || '').trim()
  return Boolean(value) && !value.startsWith('image:') && !value.startsWith('folder:') && !value.startsWith('data:')
}

const openSearchResult = async (url: string) => {
  if (!/^https?:\/\//i.test(url)) return
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

const activityStepLabel = (step: ImportTaskStep) => {
  if (step.name !== 'web_search') return step.label
  if (step.status === 'failed') return '搜索失败'
  return `${step.status === 'running' ? '正在搜索' : '搜索了'} ${searchQueryFor(step) || '网页资料'}`
}

const canExpandStep = (step: ImportTaskStep) =>
  (step.name === 'web_search' && step.status === 'done')
  || (step.status === 'failed' && Boolean(step.detail && step.detail !== step.label))
const stepPanelStates = ref(new Map<string, boolean>())
const stepPanelId = useId()
const toolGroupStates = ref(new Map<string, boolean>())
const processStates = ref(new Map<string, boolean>())
const toolPanelId = useId()
const processPanelId = useId()
const hasTurnError = (message: AgentChatMessage) => Boolean(message.error
  && !(message.kind === 'tool' && message.steps.some(step => step.detail === message.error)))
// 请求会持续到整个流结束。正文开始输出后，只有下一轮请求才需要再次显示等待状态。
const waitingForReply = (message: AgentChatMessage) =>
  message.status === 'streaming' && message.waiting !== false && activeModelRequests.has(message.id)
  && (!message.run || message.run.status === 'running' || message.run.status === 'preparing')
  && !message.steps.some(step => step.status === 'running')
const hasTurnFooter = (message: AgentChatMessage) => Boolean(
  hasTurnError(message)
  || message.importTemplateOffers?.length || homeworkByMessage.value.has(message.id)
  || (message.content.trim() && fallbackQuizCards(message).length)
  || (message.status === 'done' && (message.taskOutcome === 'blocked' || message.taskOutcome === 'incomplete'))
  || (message.status === 'streaming' && (loginRequest.value || waitingForWebsiteVerification.value || message.awaitingVideo))
  || waitingForReply(message)
)
const siteCourses = computed(() => coursesByMessage(activeChat.value?.messages || []))
const resumeId = computed(() => resumableTurn(activeChat.value?.messages || []))
const taskNotice = (message: AgentChatMessage) => {
  if (message.status === 'stopped') {
    if (message.stopReason === 'steer') return '已按补充要求调整任务'
    if (message.stopReason === 'browser-takeover') return '已接管浏览器，自动操作已停止'
    return '已停止生成'
  }
  if (message.status !== 'done' || (message.taskOutcome !== 'blocked' && message.taskOutcome !== 'incomplete')) return ''
  const pending = message.todos?.filter(item => item.status === 'pending').length
  if (pending) return `还有 ${pending} 项未完成`
  return message.taskOutcome === 'blocked' ? '任务受阻' : '任务未全部完成'
}
const displayedTurns = computed(() => threadTurns(activeChat.value?.messages || [], hasTurnFooter)
  .filter(({ message }) => !message.inputUnavailable)
  .map(({ message, timeline, receipt }) => ({
    message,
    receipt,
    timeline: timeline.filter(block => block.type !== 'step' || !block.group || block.groupHead),
  }))
  .filter(({ message, timeline, receipt }) => !receipt || timeline.length || hasTurnFooter(message))
  .map(({ message, timeline }) => {
    const reasoning = Boolean(message.reasoning)
    if (!isCompletedTask(message)) {
      const first = timeline[0]
      // 单次操作的失败标题已经说明状态，长回复和多步骤任务保留正常阅读宽度。
      const compactFailure = message.status === 'done' && (message.taskOutcome === 'blocked' || message.taskOutcome === 'incomplete')
        && first?.type === 'step' && first.step.status === 'failed' && !first.group && !first.quiz && !first.catalog
        && (timeline.length === 1 || (timeline.length === 2 && timeline[1].type === 'text'))
        && message.content.length <= 200 && !message.todos?.length && !message.attachments?.length && !message.error
      return {
        message, sections: [{ process: false, reasoning, timeline }], elapsed: '', timing: '', hasProcess: false,
        compactFailure, notice: compactFailure ? '' : taskNotice(message),
      }
    }
    const progress = [], reply = []
    for (const block of timeline) {
      const inProcess = block.type === 'text' ? block.process
        : !(block.quiz || block.catalog || (block.step.name === 'save_questions' && block.step.preview?.length))
      if (inProcess) progress.push(block)
      else reply.push(block)
    }
    const hasProcess = reasoning || progress.length > 0
    return {
      message,
      sections: [
        ...(hasProcess ? [{ process: true, reasoning, timeline: progress }] : []),
        { process: false, reasoning: false, timeline: reply },
      ],
      elapsed: taskElapsedLabel(message),
      timing: hasProcess ? taskTimingLabel(message) : '',
      hasProcess,
    }
  }))
const expandedReasoning = ref(new Map<string, boolean>())
const reasoningPanelId = useId()

// 鼠标按下时先挂载折叠内容，避免首次解析 Markdown 占用展开的前几帧。
const preparePanel = (event: PointerEvent, states: Map<string, boolean>, key: string) => {
  if (event.pointerType === 'mouse' && !states.has(key)) states.set(key, false)
}

const togglePanel = (event: MouseEvent, states: Map<string, boolean>, key: string) => {
  if (selectedChatText()) return
  states.set(key, !states.get(key))
  void holdForDisclosure(event.currentTarget as HTMLButtonElement)
}

const onSearchResultsWheel = (event: WheelEvent) => {
  if (event.ctrlKey || event.metaKey || !event.cancelable) return
  const list = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('.search-results-list')
  if (!list || list.scrollWidth <= list.clientWidth) return
  // Native horizontal gestures already scroll this list. Vertical wheel input is
  // mapped once, without adding another animation to native smoothed events.
  if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? list.clientWidth : 1
  const before = list.scrollLeft
  list.scrollLeft += event.deltaY * unit
  if (list.scrollLeft !== before) { event.preventDefault(); event.stopPropagation() }
}

const faviconUrlFor = (url: string) => {
  try {
    return `${new URL(url).origin}/favicon.ico`
  } catch {
    return ''
  }
}

const hideBrokenFavicon = (event: Event) => {
  const image = event.currentTarget as HTMLImageElement
  image.style.display = 'none'
}

const { threadRef, threadBarRef, threadThumbRef, threadScroll, selectedChatText, holdForDisclosure, selectionMenuVisible, selectionMenuX, selectionMenuY, selectionMenuItems, onSelectionMenuClick, onThreadContextMenu, hideSelectionMenu, onThreadPointerDown, updateThreadPinned, jumpThreadToBottom, onThreadWheel, onThreadTouchStart, onThreadTouchMove, onThreadScrollbarDown } = useThreadView({
  chatId: activeChatId, pinned: threadPinned,
  contentStamp: () => {
    const last = activeChat.value?.messages.at(-1)
    return last ? `${activeChat.value?.messages.length}:${last.id}:${last.content.length}:${last.steps.length}:${last.status}` : '0'
  },
  onReset: () => {
    processStates.value.clear()
    toolGroupStates.value.clear()
    stepPanelStates.value.clear()
    expandedReasoning.value.clear()
    openedWriteStepId.value = null
  },
  onQuote: text => emit('quote', text), onAsk: text => emit('ask', text),
  onHideComposerMenu: () => emit('hide-composer-menu'),
})

defineExpose({
  threadPinned,
  jumpThreadToBottom,
  hideSelectionMenu,
})
</script>

<style scoped>
.chat-thread-root {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.chat-thread-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.chat-thread {
  position: absolute;
  inset: 0;
  overflow: auto;
  overflow-anchor: none;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.chat-thread::-webkit-scrollbar,
.chat-thread::-webkit-scrollbar-button {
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

.attach-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.attach-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 5px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-primary, #fff) 70%, var(--bg-tertiary, #eef0f3));
  font-size: 12px;
  color: var(--text-secondary, #718096);
}

.attach-name {
  color: var(--text-primary, #2d3748);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attach-folder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-thread {
  padding: 16px var(--chat-gutter);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  overscroll-behavior: none;
}

/* Let WebKit own hit testing, multiline ranges, drag autoscroll and copying. */
.chat-thread {
  -webkit-user-select: text;
  user-select: text;
}

.task-elapsed,
.activity-icon,
.search-results-chevron {
  -webkit-user-select: none;
  user-select: none;
}

.chat-thread > * {
  flex-shrink: 0;
  width: 100%;
  max-width: var(--chat-max-width);
}

.chat-thread-spacer {
  flex: none;
  height: var(--chat-composer-height, 108px);
  max-width: none;
  pointer-events: none;
}

.chat-thread-wrap > .custom-scrollbar {
  bottom: 56px;
}

.chat-turn {
  --chat-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
}

.chat-turn.is-user {
  display: flex;
  justify-content: flex-end;
}

.user-turn {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  max-width: 72%;
}

@media (forced-colors: none) {
  :where(html[data-motion="on"]) {
    .user-turn.is-entering {
      transform-origin: right bottom;
      transition: transform 240ms var(--chat-ease-out), opacity 240ms var(--chat-ease-out);
    }

    .user-turn.is-entering > .user-bubble:not(:first-child) {
      transition: transform 200ms var(--chat-ease-out) 30ms, opacity 160ms var(--chat-ease-out) 30ms;
    }

    @starting-style {
      .user-turn.is-entering {
        opacity: 0;
        transform: translateY(14px) scale(.97);
      }
      .user-turn.is-entering > .user-bubble:not(:first-child) {
        opacity: 0;
        transform: translateY(6px);
      }
    }
  }
}

@media (forced-colors: none) {
  :where(html[data-motion="reduced"]) {
    .user-turn.is-entering { transition: opacity 120ms ease; }
    @starting-style {
      .user-turn.is-entering { opacity: 0; }
    }
  }
}

.user-images {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.user-image {
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary, #2d3748) 6%, transparent);
  cursor: zoom-in;
}

.user-image.is-missing {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: color-mix(in srgb, var(--text-primary, #2d3748) 42%, transparent);
}

.user-files {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.user-file {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  height: 26px;
  padding: 0 8px 0 4px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary, #2d3748) 5%, transparent);
  font-size: 12px;
}

.user-file.is-openable {
  cursor: pointer;
}

.user-file.is-openable:hover {
  background: color-mix(in srgb, var(--text-primary, #2d3748) 9%, transparent);
}

.user-file-icon {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 7px;
  font-weight: 800;
  letter-spacing: -0.04em;
  line-height: 1;
  color: #fff;
  background: #6b7280;
}

.user-file-icon.is-pdf { background: #e24b4a; }
.user-file-icon.is-word { background: #2b579a; font-size: 10px; }
.user-file-icon.is-excel { background: #217346; font-size: 10px; }
.user-file-icon.is-csv { background: #0d9488; }
.user-file-icon.is-md { background: #4b5563; }
.user-file-icon.is-text { background: #6b7280; }

.user-file-name {
  min-width: 0;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary, #2d3748);
}

.user-bubble {
  max-width: 100%;
  padding: 10px 16px;
  border-radius: 22px;
  background: var(--chat-user-bubble-bg, #e8f3fe);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.55;
  color: var(--chat-user-bubble-text, #0d274a);
  -webkit-text-stroke: 0.2px currentColor;
  white-space: pre-wrap;
}

:deep(.folder-mention) {
  -webkit-text-stroke: 0;
  display: inline-block;
  vertical-align: middle;
  height: 18px;
  padding: 0 7px 0 5px;
  margin: 0 1px;
  border-radius: 6px;
  background: #f3e2c4;
  color: #8a5310;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  user-select: all;
  -webkit-user-select: all;
  cursor: default;
}

:deep(.folder-mention-icon) {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 4px;
  vertical-align: -1px;
}

:deep(.folder-mention-name) {
  display: inline;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.assistant-turn {
  --assistant-meta-color: color-mix(in srgb, var(--text-secondary, #86868b) 78%, var(--text-primary, #1d1d1f));
  --assistant-turn-gap: 10px;
  --disclosure-ease: cubic-bezier(0.4, 0, 0.2, 1);
  --disclosure-feedback: var(--chat-ease-out);
  display: flex;
  flex-direction: column;
  gap: var(--assistant-turn-gap);
  max-width: 100%;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif;
}

.thread-section,
.thread-section-body {
  display: contents;
}

.thread-section.is-process > .thread-section-body {
  display: flex;
  flex-direction: column;
  gap: var(--assistant-turn-gap);
}

.activity-entry {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.activity-line {
  --activity-line-height: 22px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.disclosure-panel {
  --panel-gap: 0px;
  --open-duration: 240ms;
  display: grid;
  grid-template-rows: 0px 0fr;
  margin-block-start: calc(-1 * var(--panel-gap));
  min-inline-size: 0;
  opacity: 0;
  transition: grid-template-rows 160ms var(--disclosure-ease), opacity 140ms var(--disclosure-ease);
}

/* 第一行收放外层 flex 间距，第二行按内容自然高度展开。 */
.tool-group-panel,
.thread-section.is-process {
  --panel-gap: var(--assistant-turn-gap);
}

.disclosure-panel > * {
  grid-row: 2;
  min-block-size: 0;
  min-inline-size: 0;
  overflow: clip;
}

.disclosure-panel:has(> * > :nth-child(6)) {
  --open-duration: 280ms;
}

.disclosure-panel.is-open {
  grid-template-rows: var(--panel-gap) 1fr;
  opacity: 1;
  transition: grid-template-rows var(--open-duration) var(--disclosure-ease),
    opacity 160ms var(--disclosure-feedback) 30ms;
}

.tool-group-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-inline-start: 7px;
  padding-inline-start: 15px;
  border-inline-start: 1px solid color-mix(in srgb, var(--text-primary, #1d1d1f) 12%, transparent);
}

button.activity-line {
  width: fit-content;
  max-width: 100%;
  border: 0;
  padding: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: start;
  cursor: pointer;
}

button.activity-line.is-group-toggle {
  width: auto;
  align-self: flex-start;
  align-items: center;
}

.is-group-toggle .activity-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-panel { --panel-gap: 6px; }

.search-results-chevron {
  flex: 0 0 auto;
  margin-block-start: calc((var(--activity-line-height) - 14px) / 2);
}

.search-results-chevron,
.reasoning-chevron {
  transition: transform 140ms var(--disclosure-feedback);
}

.is-group-toggle .search-results-chevron { margin-block-start: 0; }

.activity-line[aria-expanded="true"] .search-results-chevron {
  transform: rotate(90deg);
}

button:focus-visible + .disclosure-panel,
button:focus-visible .reasoning-chevron,
button:focus-visible .search-results-chevron {
  transition: none;
}

:where(html[data-motion="reduced"]) {
  .search-results-chevron,
  .reasoning-chevron,
  .disclosure-panel,
  .disclosure-panel.is-open {
    transition: none;
  }
}

.activity-icon {
  flex: 0 0 16px;
  height: var(--activity-line-height);
  display: grid;
  place-items: center;
}

.activity-text {
  font-size: 13px;
  line-height: var(--activity-line-height);
}

.assistant-text {
  /* 中文 Windows 的默认 monospace 可能把整段英文代码也交给新宋体。 */
  --chat-code-font: 'SFMono-Regular', Menlo, Consolas, 'Cascadia Mono', 'Liberation Mono', 'Microsoft YaHei UI', 'PingFang SC', monospace;
  color: var(--chat-assistant-text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif;
  font-size: 15px;
  font-weight: 400;
  line-height: 1.65;
}

.activity-icon,
.activity-text,
.search-results-chevron {
  color: var(--assistant-meta-color);
}

.search-results-block {
  margin-inline-start: 24px;
  max-width: min(640px, calc(100% - 24px));
}

.search-results-list {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 2px 0 6px;
  scrollbar-width: thin;
  scroll-snap-type: x proximity;
}

.search-result-item-enter-active,
.search-result-item-leave-active {
  overflow: hidden;
  transform-origin: top center;
  transition: opacity .14s ease, transform .16s cubic-bezier(.2, .8, .2, 1);
}

.search-result-item-enter-from,
.search-result-item-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(.98);
}

.search-result-item-move {
  transition: transform .16s ease;
}

.search-result-card {
  display: grid;
  flex: 0 0 240px;
  min-width: 0;
  max-width: 100%;
  align-content: start;
  gap: 3px;
  scroll-snap-align: start;
  padding: 9px 11px;
  border: 1px solid var(--border-primary, #e2e8f0);
  border-radius: 9px;
  background: var(--bg-secondary, #fff);
  color: var(--text-primary, #2d3748);
  text-align: left;
  cursor: pointer;
  transition: box-shadow .15s ease;
}

.search-result-card:hover {
  box-shadow: 0 2px 6px color-mix(in srgb, var(--text-primary, #2d3748) 12%, transparent);
}

.search-result-title {
  overflow: hidden;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-result-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.search-result-favicon-wrap {
  position: relative;
  display: flex;
  flex: 0 0 14px;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--text-secondary, #718096);
}

.search-result-favicon {
  position: absolute;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  object-fit: contain;
  background: var(--bg-secondary, #fff);
}

.search-result-snippet {
  display: -webkit-box;
  overflow: hidden;
  color: var(--text-secondary, #718096);
  font-size: 11px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.search-result-url {
  overflow: hidden;
  color: var(--color-primary, #667eea);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-empty {
  color: var(--text-secondary, #718096);
  font-size: 11px;
}

/* Offscreen Markdown must retain its real height. Markstream's default auto
   visibility substitutes a 600px estimate, changing the scroll range as short
   tool-interleaved blocks enter view (even after generation has finished). */
.assistant-text :deep(.markdown-renderer) {
  content-visibility: visible;
  contain-intrinsic-size: none;
}

.assistant-text :deep(.markstream-vue) {
  --fade-duration: 0.32s;
  --ms-text-body: 1em;
  --ms-text-h1: 19px;
  --ms-text-h2: 17px;
  --ms-text-h3: 15px;
  --ms-text-h4: 14px;
  --ms-text-h5: 14px;
  --ms-text-h6: 14px;
  --ms-text-label: 11px;
  --ms-leading-body: 1.65;
  --ms-flow-paragraph-y: 0.55em;
  --ms-flow-list-y: 0.45em;
  --ms-flow-heading-1-mt: 0.7em;
  --ms-flow-heading-1-mb: 0.4em;
  --ms-flow-heading-2-mt: 0.7em;
  --ms-flow-heading-2-mb: 0.35em;
  --ms-flow-heading-3-mt: 0.6em;
  --ms-flow-heading-3-mb: 0.3em;
  --ms-flow-codeblock-y: 0.55em;
  --ms-flow-hr-y: 0.7em;
  --hr-border: color-mix(in srgb, var(--border-primary, #e2e8f0) 88%, transparent);
  --code-bg: color-mix(in srgb, var(--text-primary, #2d3748) 5.5%, var(--bg-secondary, #fff));
  --code-fg: var(--text-primary, #2d3748);
  --code-border: transparent;
  --diagram-bg: var(--code-bg);
  --diagram-header-bg: var(--code-bg);
  --ms-shadow-subtle: none;
  --vscode-editor-font-size: 12px;
  font-family: inherit;
}

.activity-text {
  min-width: 0;
  white-space: pre-wrap;
}

.activity-text.is-url,
.is-group-child .activity-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-detail {
  margin: 0 0 0 24px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--assistant-meta-color);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-text :deep(.table-node__loading) {
  display: none;
}

.assistant-text :deep(.table-node--loading tbody td > *) {
  visibility: visible;
}

.assistant-text :deep(.table-node--loading tbody td::after) {
  display: none;
}

.assistant-text :deep(.mermaid-block-container),
.assistant-text :deep(.infographic-block-container) {
  max-width: 100%;
  overflow: auto;
}

.assistant-text :deep(.d2-block-container),
.assistant-text :deep(.d2-render) {
  max-width: 100%;
  overflow: hidden;
}

.assistant-text :deep(.mermaid-preview-area svg),
.assistant-text :deep(.infographic-preview svg) {
  max-width: 100%;
  height: auto;
}

.assistant-text :deep(p) {
  margin: 0 0 10px;
}

/* WebKit paints selection gaps to the edge of block boxes. Keep prose boxes
   content-sized so short paragraphs/list items don't highlight the empty row.
   The native selection, full-width renderer and rich content remain intact. */
.assistant-text :deep(:is(p, li, h1, h2, h3, h4, h5, h6)) {
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
}

.assistant-text :deep(p:last-child),
.assistant-text :deep(ul:last-child),
.assistant-text :deep(ol:last-child) {
  margin-bottom: 0;
}

.assistant-text :deep(ul),
.assistant-text :deep(ol),
.assistant-text :deep(.list-node) {
  margin: 0 0 10px;
  padding-left: 1.15em;
  list-style: none;
}

.assistant-text :deep(li),
.assistant-text :deep(.list-item) {
  position: relative;
  display: block !important;
  list-style: none !important;
  padding-left: 0 !important;
  contain: none !important;
}

.assistant-text :deep(ul > li)::before,
.assistant-text :deep(ul > .list-item)::before {
  content: '•';
  position: absolute;
  left: -1em;
  color: var(--assistant-meta-color);
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

.assistant-text :deep(ol) {
  counter-reset: agent-ol;
}

.assistant-text :deep(ol > li),
.assistant-text :deep(ol > .list-item) {
  counter-increment: agent-ol;
}

.assistant-text :deep(ol > li)::before,
.assistant-text :deep(ol > .list-item)::before {
  content: counter(agent-ol) '.';
  position: absolute;
  left: -1.15em;
  color: var(--assistant-meta-color);
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

.assistant-text :deep(li:has(.checkbox-node))::before,
.assistant-text :deep(.list-item:has(.checkbox-node))::before {
  content: none;
}

.assistant-text :deep(.agent-html),
.assistant-text :deep(.agent-html-frame) {
  overflow: hidden;
}

.assistant-text :deep(.code-block-container),
.assistant-text :deep(pre),
.assistant-text :deep(pre[data-markstream-pre]) {
  contain: none !important;
  transform: none !important;
  backface-visibility: visible !important;
  position: relative;
  margin: 0 0 10px;
  padding: 10px 12px;
  overflow: auto;
  max-width: 100%;
  height: auto;
  min-height: 0;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  -webkit-appearance: none;
  border-radius: 8px;
  background: var(--code-bg, color-mix(in srgb, var(--text-primary, #2d3748) 5.5%, var(--bg-secondary, #fff)));
  color: var(--code-fg, var(--text-primary, #2d3748));
  font-family: var(--chat-code-font);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre;
}

.assistant-text :deep(pre:focus),
.assistant-text :deep(pre:focus-visible),
.assistant-text :deep(.code-block-container:focus) {
  outline: none !important;
  box-shadow: none !important;
}

.assistant-text :deep(pre[data-lang-label]) {
  padding-top: 26px;
}

.assistant-text :deep(pre[data-lang-label])::before {
  content: attr(data-lang-label);
  position: absolute;
  top: 6px;
  right: 10px;
  font-family: system-ui, sans-serif;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
  line-height: 1;
  color: var(--assistant-meta-color);
  pointer-events: none;
  user-select: none;
}

.assistant-text :deep(pre code),
.assistant-text :deep(.markstream-pre__code),
.assistant-text :deep(pre code.hljs) {
  display: block;
  font-family: var(--chat-code-font);
  font-size: inherit;
  line-height: inherit;
  background: transparent;
  padding: 0;
  white-space: inherit;
}

.assistant-text :deep(pre code.language-json) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-text :deep(hr),
.assistant-text :deep(.hr-node),
.assistant-text :deep(.agent-hr) {
  display: block;
  width: 100%;
  height: 0;
  margin: 10px 0;
  padding: 0;
  border: none;
  border-top: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 88%, transparent);
  background: none;
  overflow: hidden;
}

.assistant-text :deep(:not(pre) > code) {
  color: var(--chat-assistant-text);
  font-family: var(--chat-code-font);
  font-size: 0.875em;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--text-primary, #1d1d1f) 8%, var(--bg-secondary, #fff));
}

.assistant-text :deep(.code-block),
.assistant-text :deep(.monaco-editor),
.assistant-text :deep(.monaco-editor-background) {
  max-width: 100%;
  font-size: 12px;
}

.assistant-text :deep([data-custom-id="agent-chat"]) {
  overflow: visible;
  height: auto;
  max-height: none;
}

.assistant-reasoning {
  margin: 0 0 6px;
  color: var(--assistant-meta-color);
  font-size: 13px;
  line-height: 1.6;
}

.reasoning-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.task-breakdown,
.task-elapsed,
.reasoning-toggle.task-elapsed {
  color: var(--assistant-meta-color);
  font-size: 13px;
  line-height: 22px;
}

.reasoning-chevron {
  flex: none;
}

.reasoning-toggle[aria-expanded="true"] .reasoning-chevron {
  transform: rotate(90deg);
}

.reasoning-content {
  max-height: 320px;
  overflow: auto;
  padding: 6px 0 0 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.assistant-notice {
  font-size: 13px;
  line-height: 1.7;
  color: var(--assistant-meta-color);
}

.study-eval-note {
  max-width: 36em;
  padding: 8px 10px;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.6;
  color: color-mix(in srgb, var(--text-primary, #2d3748) 78%, transparent);
  background: color-mix(in srgb, var(--color-primary, #0a84ff) 8%, var(--bg-secondary, #fff));
  border: 1px solid color-mix(in srgb, var(--color-primary, #0a84ff) 16%, transparent);
}

.study-eval-note.is-running {
  color: var(--text-secondary, #718096);
}

.study-eval-note.is-failed,
.study-eval-note.is-empty {
  background: color-mix(in srgb, var(--text-primary, #2d3748) 4%, var(--bg-secondary, #fff));
  border-color: color-mix(in srgb, var(--border-primary, #e2e8f0) 80%, transparent);
}

.study-eval-note.is-failed {
  color: var(--color-warning, #c2410c);
}

.write-block {
  border: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 80%, transparent);
  border-radius: 8px;
  overflow: hidden;
  background: color-mix(in srgb, var(--bg-primary, #fff) 55%, var(--bg-secondary, #fff));
}

.write-block.is-open {
  border-color: color-mix(in srgb, var(--color-success, #16a34a) 35%, var(--border-primary, #e2e8f0));
}

.write-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  border: none;
  background: color-mix(in srgb, var(--bg-primary, #fff) 58%, var(--bg-tertiary, #e8e8ed));
  cursor: pointer;
}

.write-head:hover {
  background: color-mix(in srgb, var(--bg-primary, #fff) 28%, var(--bg-tertiary, #e8e8ed));
}

.write-file {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary, #2d3748);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.write-file svg {
  flex-shrink: 0;
}

.write-stat {
  flex-shrink: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--color-success, #16a34a);
}

.write-body {
  position: relative;
  max-height: 280px;
  overflow: hidden;
}

.write-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 36px 10px 8px;
  background: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in srgb, var(--bg-secondary, #fff) 55%, transparent) 42%,
    var(--bg-secondary, #fff) 100%
  );
  pointer-events: none;
}

.write-item {
  display: flex;
  align-items: flex-start;
  padding: 8px 10px 8px 0;
  background: rgba(22, 163, 74, 0.06);
  box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--border-primary, #e2e8f0) 45%, transparent);
}

.write-item:last-of-type {
  box-shadow: none;
}

.write-gutter {
  flex-shrink: 0;
  width: 22px;
  padding-top: 2px;
  text-align: center;
  font-size: 12px;
  line-height: 1.4;
  color: var(--color-success, #16a34a);
}

.write-question {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.write-q-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.write-index {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #718096);
}

.write-type {
  font-size: 10px;
  font-weight: 600;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--ql-type-tag-bg, #eef2f7);
  color: var(--ql-type-tag-text, #64748b);
}

.write-type.is-single {
  background: var(--ql-type-tag-single-bg, #edf4ff);
  color: var(--ql-type-tag-single-text, #2563eb);
}

.write-type.is-multiple {
  background: var(--ql-type-tag-multiple-bg, #f3e8ff);
  color: var(--ql-type-tag-multiple-text, #7c3aed);
}

.write-type.is-judgement {
  background: var(--ql-type-tag-judgement-bg, #fff7ed);
  color: var(--ql-type-tag-judgement-text, #c2410c);
}

.write-type.is-fill {
  background: var(--ql-type-tag-fill-bg, #ecfdf5);
  color: var(--ql-type-tag-fill-text, #047857);
}

.write-stem {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary, #2d3748);
}

.write-options {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.write-option {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
  line-height: 1.45;
  color: color-mix(in srgb, var(--text-primary, #2d3748) 82%, transparent);
}

.write-opt-key {
  flex-shrink: 0;
  min-width: 16px;
  height: 16px;
  margin-top: 1px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 600;
  color: var(--ql-type-tag-single-text, #2563eb);
  background: var(--ql-type-tag-single-bg, #edf4ff);
}

.write-opt-text {
  min-width: 0;
}

.write-answer {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
  line-height: 1.45;
}

.write-answer-label {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  color: var(--color-success, #15803d);
  background: color-mix(in srgb, var(--color-success, #16a34a) 16%, transparent);
}

.write-answer-text {
  color: var(--color-success, #166534);
}

.write-more {
  pointer-events: auto;
  width: 100%;
  border: none;
  background: transparent;
  padding: 4px 0;
  text-align: center;
  font-size: 12px;
  color: var(--text-primary, #2d3748);
  cursor: pointer;
}

.write-more:hover {
  color: var(--color-success, #166534);
}

.assistant-turn.is-failure-card {
  --assistant-turn-gap: 8px;
  box-sizing: border-box;
  width: fit-content;
  max-width: min(100%, 390px);
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 9%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--text-primary) 2.5%, transparent);
  overflow-wrap: anywhere;
}

.is-failure-card .activity-text {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 550;
}

.is-failure-card .assistant-text {
  color: color-mix(in srgb, var(--text-primary) 65%, var(--text-secondary));
  font-size: 14px;
  line-height: 1.6;
}

.task-footer {
  display: flex;
  align-self: flex-start;
  align-items: center;
  flex-wrap: wrap;
  max-width: 100%;
  gap: 6px 12px;
}

.resume-task {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 11px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 999px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgb(0 0 0 / 5%);
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  user-select: none;
  cursor: pointer;
}

.resume-task:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-primary));
}

.resume-task:focus-visible {
  outline: 2px solid var(--text-secondary);
  outline-offset: 2px;
}

.chat-stopped {
  font-size: 12px;
  color: var(--assistant-meta-color);
}

[data-theme="dark"] :deep(.folder-mention) {
  background: color-mix(in srgb, var(--color-warning, #ff9f0a) 20%, var(--bg-tertiary, #3a3a3c));
  color: #f0c674;
}

[data-theme="dark"] .assistant-text :deep(.markstream-vue) {
  --code-bg: color-mix(in srgb, var(--text-primary, #f5f5f7) 7%, var(--bg-primary, #1c1c1e));
  --code-fg: var(--text-primary, #f5f5f7);
  --code-header-bg: color-mix(in srgb, var(--text-primary, #f5f5f7) 5%, var(--bg-secondary, #2c2c2e));
  --tooltip-bg: var(--bg-tertiary, #3a3a3c);
  --tooltip-fg: var(--text-secondary, #98989d);
}

[data-theme="dark"] .assistant-text :deep(.hljs),
[data-theme="dark"] .assistant-text :deep(pre code.hljs) {
  color: #c9d1d9;
  background: transparent;
}

[data-theme="dark"] .assistant-text :deep(.hljs-comment),
[data-theme="dark"] .assistant-text :deep(.hljs-code),
[data-theme="dark"] .assistant-text :deep(.hljs-formula) {
  color: #8b949e;
}

[data-theme="dark"] .assistant-text :deep(.hljs-keyword),
[data-theme="dark"] .assistant-text :deep(.hljs-doctag),
[data-theme="dark"] .assistant-text :deep(.hljs-type),
[data-theme="dark"] .assistant-text :deep(.hljs-template-tag),
[data-theme="dark"] .assistant-text :deep(.hljs-template-variable),
[data-theme="dark"] .assistant-text :deep(.hljs-variable.language_) {
  color: #ff7b72;
}

[data-theme="dark"] .assistant-text :deep(.hljs-title),
[data-theme="dark"] .assistant-text :deep(.hljs-title.class_),
[data-theme="dark"] .assistant-text :deep(.hljs-title.function_) {
  color: #d2a8ff;
}

[data-theme="dark"] .assistant-text :deep(.hljs-attr),
[data-theme="dark"] .assistant-text :deep(.hljs-attribute),
[data-theme="dark"] .assistant-text :deep(.hljs-literal),
[data-theme="dark"] .assistant-text :deep(.hljs-meta),
[data-theme="dark"] .assistant-text :deep(.hljs-number),
[data-theme="dark"] .assistant-text :deep(.hljs-operator),
[data-theme="dark"] .assistant-text :deep(.hljs-variable),
[data-theme="dark"] .assistant-text :deep(.hljs-selector-attr),
[data-theme="dark"] .assistant-text :deep(.hljs-selector-class),
[data-theme="dark"] .assistant-text :deep(.hljs-selector-id) {
  color: #79c0ff;
}

[data-theme="dark"] .assistant-text :deep(.hljs-string),
[data-theme="dark"] .assistant-text :deep(.hljs-regexp),
[data-theme="dark"] .assistant-text :deep(.hljs-meta .hljs-string) {
  color: #a5d6ff;
}

[data-theme="dark"] .assistant-text :deep(.hljs-built_in),
[data-theme="dark"] .assistant-text :deep(.hljs-symbol) {
  color: #ffa657;
}

[data-theme="dark"] .assistant-text :deep(.hljs-name),
[data-theme="dark"] .assistant-text :deep(.hljs-quote),
[data-theme="dark"] .assistant-text :deep(.hljs-selector-tag),
[data-theme="dark"] .assistant-text :deep(.hljs-selector-pseudo) {
  color: #7ee787;
}

[data-theme="dark"] .assistant-text :deep(.hljs-section) {
  color: #409cff;
}

[data-theme="dark"] .assistant-text :deep(.hljs-bullet) {
  color: #f2cc60;
}

[data-theme="dark"] .assistant-text :deep(.hljs-addition) {
  color: #aff5b4;
  background-color: #033a16;
}

[data-theme="dark"] .assistant-text :deep(.hljs-deletion) {
  color: #ffdcd7;
  background-color: #67060c;
}

[data-theme="dark"] .assistant-text :deep(a) {
  color: var(--color-primary, #409cff);
}

[data-theme="dark"] .assistant-text :deep(blockquote),
[data-theme="dark"] .assistant-text :deep(.blockquote-node) {
  border-left-color: color-mix(in srgb, var(--text-primary, #f5f5f7) 22%, transparent);
  color: var(--text-secondary, #98989d);
}

[data-theme="dark"] .study-eval-note {
  background: color-mix(in srgb, var(--color-primary, #0a84ff) 14%, var(--bg-tertiary, #3a3a3c));
  border-color: color-mix(in srgb, var(--color-primary, #0a84ff) 28%, transparent);
  color: color-mix(in srgb, var(--text-primary, #f5f5f7) 86%, transparent);
}

[data-theme="dark"] .study-eval-note.is-failed,
[data-theme="dark"] .study-eval-note.is-empty {
  background: color-mix(in srgb, var(--bg-tertiary, #3a3a3c) 88%, transparent);
  border-color: color-mix(in srgb, var(--border-primary, #3d3d3f) 88%, transparent);
}

@media (forced-colors: none) {
  :where(html[data-motion="on"]) {
    .activity-text.is-live,
    .study-eval-note.is-running {
      animation: chat-think-pulse 1.2s ease-in-out infinite;
    }
  }
}

@keyframes chat-think-pulse {
  0%, 100% { opacity: 0.72; }
  50% { opacity: 1; }
}
</style>
