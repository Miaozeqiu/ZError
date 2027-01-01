<template>
  <Teleport to="body" :disabled="!agentBrowserExpanded">
  <Transition
    name="browser-pane"
    @before-enter="paneEntering = true"
    @after-enter="finishPaneEnter"
    @enter-cancelled="finishPaneEnter"
  >
  <aside v-show="paneVisible" class="agent-browser-pane" :inert="obscured || undefined"
    :class="{ 'is-expanded': agentBrowserExpanded, 'is-macos': isMacOS, 'blur-workspace': isWindows && nativeVisible && agentBrowserExpanded }"
    :style="browserFrameStyle" aria-label="浏览器工作区">
    <div class="browser-pane-inner">
    <header class="browser-pane-head" :data-tauri-drag-region="agentBrowserExpanded ? '' : undefined">
      <span class="browser-pane-title"><Icon icon="lucide:monitor" width="15" height="15" /><span>{{ agentBrowserExpanded ? currentAgentBrowser?.title || '浏览器' : '浏览器' }}</span></span>
      <button v-if="agentBrowserExpanded && capabilities.audioMute" class="browser-icon-button" type="button" :title="muted ? '开启声音' : '关闭声音'" :aria-label="muted ? '开启声音' : '关闭声音'" :aria-pressed="muted" :disabled="!currentAgentBrowser || audioBusy" @click="toggleAudio"><Icon :icon="muted ? 'lucide:volume-x' : 'lucide:volume-2'" width="15" height="15" /></button>
      <button ref="toggleRef" class="browser-icon-button" type="button" :title="agentBrowserExpanded ? '收起浏览器' : '放大浏览器'" :aria-label="agentBrowserExpanded ? '收起浏览器' : '放大浏览器'" :aria-expanded="agentBrowserExpanded" aria-controls="agent-browser-screen" @click="toggleBrowser">
        <Icon :icon="agentBrowserExpanded ? 'lucide:minimize-2' : 'lucide:maximize-2'" width="15" height="15" />
      </button>
    </header>

    <button v-if="!agentBrowserExpanded" ref="previewButtonRef" class="browser-preview" type="button" aria-label="放大浏览器" @click="expandBrowser">
      <span class="browser-preview-frame">
        <span ref="previewHostRef" class="browser-preview-screen">
          <img v-if="frozenPreview" class="browser-preview-still" :src="frozenPreview" alt="" draggable="false" />
          <span v-else-if="obscured" class="browser-preview-placeholder"><Icon icon="lucide:monitor" width="28" height="28" /></span>
          <span v-else-if="busy || paneEntering || !currentAgentBrowser" class="browser-preview-placeholder">
            <Icon icon="lucide:monitor" width="28" height="28" />
            <span>{{ error ? '浏览器未能打开' : '正在打开浏览器…' }}</span>
          </span>
          <span class="browser-preview-expand"><Icon icon="lucide:maximize-2" width="15" height="15" /></span>
        </span>
      </span>
      <span class="browser-preview-caption" :title="currentAgentBrowser?.title || currentAgentBrowser?.url">
        <span class="browser-status-dot" :class="{ 'is-working': working }" />
        <span>{{ currentAgentBrowser?.title || (currentAgentBrowser ? hostnameOf(currentAgentBrowser.url) : '浏览器') }}</span>
      </span>
      <span v-if="verificationPending && !userInControl" class="browser-preview-hint" role="status">登录需验证，点击放大后取得控制权</span>
      <span v-else-if="working && !userInControl" class="browser-preview-hint">Agent 正在操作网页</span>
    </button>

    <AgentTaskHistory v-if="!agentBrowserExpanded" />

    <div id="agent-browser-screen" class="browser-screen" :inert="!agentBrowserExpanded">
      <div class="browser-tabs" role="tablist" aria-label="浏览器标签页" :inert="!canInteract" :aria-disabled="!canInteract">
        <div v-for="tab in currentAgentBrowsers" :key="tab.id" class="browser-tab" :class="{ 'is-selected': tab.id === currentAgentBrowser?.id }">
          <button type="button" role="tab" :disabled="!canInteract" :aria-selected="tab.id === currentAgentBrowser?.id" :title="tab.title || tab.url" @click="selectTab(tab.id)">{{ tab.title || hostnameOf(tab.url) }}</button>
          <button class="browser-tab-close" type="button" :disabled="!canInteract || !!closingTabId" :aria-label="`关闭 ${tab.title || '标签页'}`" @click="closeTab(tab.id)"><Icon icon="lucide:x" width="12" height="12" /></button>
        </div>
        <button class="browser-icon-button" type="button" title="新建标签页" aria-label="新建标签页" :disabled="!canInteract || currentAgentBrowsers.length >= 16" @click="newTab()"><Icon icon="lucide:plus" width="15" height="15" /></button>
      </div>
      <form class="browser-toolbar" :inert="!canInteract" :aria-disabled="!canInteract" @submit.prevent="navigate">
        <button class="browser-icon-button" type="button" title="后退" aria-label="后退" :disabled="!canInteract || !currentAgentBrowser || busy" @click="runNavigation('back')"><Icon icon="lucide:chevron-left" width="15" height="15" /></button>
        <button class="browser-icon-button" type="button" title="前进" aria-label="前进" :disabled="!canInteract || !currentAgentBrowser || busy" @click="runNavigation('forward')"><Icon icon="lucide:chevron-right" width="15" height="15" /></button>
        <button class="browser-icon-button" type="button" title="刷新" aria-label="刷新" :disabled="!canInteract || !currentAgentBrowser || busy" @click="runNavigation('reload')"><Icon icon="lucide:refresh-cw" width="14" height="14" /></button>
        <input v-model="address" class="browser-address" aria-label="网址" :disabled="!canInteract" placeholder="输入网址，按回车打开" spellcheck="false" autocomplete="off" @focus="focusAddress" @blur="blurAddress" @keydown.esc="blurAddress" />
        <button class="browser-zoom" type="button" :disabled="!canInteract" :title="`当前缩放 ${zoomPercent}%，点击切换`" @click="cycleZoom">{{ zoomPercent }}%</button>
      </form>
      <form v-if="canInteract && dialog" class="browser-dialog" aria-label="网页对话框" @submit.prevent="answerDialog(true)">
        <span>{{ dialog.origin }}</span>
        <p>{{ dialog.message }}</p>
        <input v-if="dialog.kind === 'prompt'" v-model="dialogText" class="browser-address" aria-label="网页对话框输入" maxlength="1024" autocomplete="off" />
        <div class="browser-dialog-actions">
          <button v-if="dialog.kind !== 'alert'" type="button" @click="answerDialog(false)">取消</button>
          <button type="submit">确定</button>
        </div>
      </form>
      <div v-if="loading" class="browser-loading" role="progressbar" aria-label="网页加载中" />
      <div ref="hostRef" class="browser-host" :aria-readonly="!canInteract"><span v-if="busy" class="browser-opening">正在打开浏览器…</span></div>
    </div>
    <div v-if="agentBrowserExpanded && (shownId || !currentBrowserSessionIdle)" class="browser-control-dock" role="group" aria-label="浏览器操作权">
      <div class="browser-control-pill" :class="{ 'is-controlling': displayedUserControl }">
        <template v-if="displayedUserControl">
          <span class="browser-control-status" role="status"><Icon icon="lucide:square-mouse-pointer" width="18" height="18" />你正在控制</span>
          <button class="browser-stop-control" type="button" :disabled="controlBusy" @click="changeControl('agent')">停止</button>
        </template>
        <template v-else>
          <span class="browser-view-button"><Icon icon="lucide:eye" width="14" height="14" />仅观看</span>
          <button class="browser-claim-button" type="button" :disabled="controlBusy || !currentAgentBrowser" @click="changeControl('user')">取得控制权</button>
        </template>
      </div>
    </div>
    <p v-if="error" class="browser-error" role="alert">{{ error }} <button type="button" @click="retry">重试</button></p>
    <BrowserAgentWatchBar v-if="agentBrowserExpanded" :browser-id="currentAgentBrowser?.id" />
    </div>
  </aside>
  </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowReactive, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { invoke } from '@tauri-apps/api/core'
import '../../utils/ui/agentIcons'
import BrowserAgentWatchBar from '../../components/browser/BrowserAgentWatchBar.vue'
import AgentTaskHistory from './AgentTaskHistory.vue'
import { alignPreviewFrame } from './browserPreview'
import { activeChat, activeChatId, ensureNewChatDraft } from '../../services/agent/chatStore'
import {
  agentBrowserExpanded, agentBrowserHasTasks, bindChatBrowser, discardChatBrowser, createChatBrowserTab,
  currentAgentBrowser, currentAgentBrowsers, currentBrowserSessionIdle, ensureAgentBrowser,
  refreshAgentBrowsers, startAgentBrowserWorkspace, suspendAgentBrowsers,
} from '../../services/agent/agentBrowser'
import {
  browserAudioMuted, browserHomeUrl, goBackBrowserView,
  goForwardBrowserView, hideAllBrowserViews, hostBounds, hostnameOf, isBrowserHome, listenBrowserLoad,
  navigateBrowserView, normalizeBrowserUrl, patchAppBrowser, reloadBrowserView,
  screenshotBrowserView, setBrowserAudioMuted, setBrowserBounds, setBrowserZoom, showBrowserView,
} from '../../services/browser/appBrowser'
import { isTauriEnvironment } from '../../services/app/environmentDetector'
import { browserCapabilities, type BrowserCapabilities } from '../../services/browser/capabilities'
import { setBrowserControl, userControlsBrowser } from '../../services/browser/control'
import { awaitingBrowserVerification, verificationHandoffCount } from '../../services/browser/engine/verificationHandoff'

const props = withDefaults(defineProps<{
  active?: boolean
  obscured?: boolean
  dismissed?: boolean
}>(), { active: true, obscured: false, dismissed: false })
const isMacOS = /mac/i.test(navigator.platform || navigator.userAgent)
const isWindows = /^Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent)
const browserInsets = { paddingRatio: 0.07, paddingMin: 16, paddingMax: 144, compactBreakpoint: 760, compactPadding: 12 }
// Mirrors the collapsed pane's CSS widths and horizontal padding at each breakpoint.
const previewInsets = { wideWidth: 252, mediumWidth: 210, compactWidth: 150, widePadding: 14, mediumPadding: 10, compactPadding: 8, mediumBreakpoint: 1150, compactBreakpoint: 760 }
const browserFrameStyle = {
  '--browser-wide-inset': `clamp(${browserInsets.paddingMin}px, ${browserInsets.paddingRatio * 100}vw, ${browserInsets.paddingMax}px)`,
  '--browser-compact-inset': `${browserInsets.compactPadding}px`,
  '--preview-wide-width': `${previewInsets.wideWidth}px`, '--preview-medium-width': `${previewInsets.mediumWidth}px`, '--preview-compact-width': `${previewInsets.compactWidth}px`,
  '--preview-wide-padding': `${previewInsets.widePadding}px`, '--preview-medium-padding': `${previewInsets.mediumPadding}px`, '--preview-compact-padding': `${previewInsets.compactPadding}px`,
}
const hostRef = ref<HTMLElement | null>(null)
const toggleRef = ref<HTMLButtonElement | null>(null)
const previewButtonRef = ref<HTMLButtonElement | null>(null)
const previewHostRef = ref<HTMLElement | null>(null)
const address = ref('')
const addressFocused = ref(false)
const error = ref('')
const busy = ref(false)
const capabilities = ref<BrowserCapabilities>({ secureFill: false, secureFillInFrames: false, audioMute: false, snapshotViaScript: false, pageScriptActions: false, cdpInput: false, nativeGtkInput: false, nativeAppKitHover: false })
const audioBusy = ref(false)
const loading = ref(false)
const controlTargets = shallowReactive(new Map<string, 'agent' | 'user'>())
const controlBusy = computed(() => controlTargets.has(activeChatId.value || ''))
const closingTabId = ref('')
const shownId = ref('')
// 原生网页不能盖住弹窗。侧栏保留布局，全屏浏览器仍需整体让出弹窗层级。
const nativeVisible = computed(() => props.active && !props.obscured)
const paneVisible = computed(() => props.active && (!agentBrowserExpanded.value || !props.obscured))
const userInControl = computed(() => userControlsBrowser(activeChatId.value || ''))
const verificationPending = computed(() => awaitingBrowserVerification(currentAgentBrowser.value?.id))
const frozenPreview = ref('')

// 只在遮挡开始时取一帧，不等待截图才隐藏原生窗口，也不把图片写入会话。
watch(
  [() => props.obscured, paneVisible, activeChatId, () => currentAgentBrowser.value?.id,
    () => currentAgentBrowser.value?.url, verificationPending] as const,
  ([covered, inPane, chat, id, url, verifying], [wasCovered, , previousChat, previousId, previousUrl], onCleanup) => {
    const samePage = chat === previousChat && id === previousId && url === previousUrl
    // 关闭弹窗后保留这一帧，直到同一网页重新显示。
    if (!covered && inPane && !verifying && samePage) return
    frozenPreview.value = ''
    if (!covered || wasCovered || !inPane || verifying || !samePage || !id || id !== shownId.value) return
    let current = true
    onCleanup(() => { current = false })
    void screenshotBrowserView(id).then(shot => {
      if (current && (!shot.url || shot.url === url)) frozenPreview.value = shot.image
    }).catch(() => { /* 受保护页面保留占位图标。 */ })
  },
)

const canInteract = computed(() => agentBrowserExpanded.value && userInControl.value && !controlBusy.value)
type WebDialog = { id: string; origin: string; kind: string; message: string; defaultText: string }
const dialog = ref<WebDialog | null>(null)
const dialogText = ref('')
// 选中标签早于原生操作权注册。只向已显示且仍由用户控制的标签查询弹窗。
const dialogTabId = computed(() => {
  const id = shownId.value
  return nativeVisible.value && canInteract.value && id === currentAgentBrowser.value?.id && id !== closingTabId.value ? id : ''
})
watch(dialogTabId, (id, _, onCleanup) => {
  dialog.value = null
  if (!id) return
  let current = true
  onCleanup(() => { current = false })
  void invoke<{ dialog: WebDialog | null }>('browser_user_dialog', { id }).then(result => {
    if (current) { dialog.value = result.dialog; dialogText.value = result.dialog?.defaultText || '' }
  }).catch(value => { if (current) showError(value) })
})
const answerDialog = async (accept: boolean) => {
  const id = dialogTabId.value
  const active = dialog.value
  if (!id || !active) return
  const stillActive = () => dialogTabId.value === id && dialog.value === active
  try {
    await invoke('browser_user_dialog', { id, answer: { dialogId: active.id, accept, text: accept && active.kind === 'prompt' ? dialogText.value : '' } })
    if (!stillActive()) return
    const result = await invoke<{ dialog: WebDialog | null }>('browser_user_dialog', { id })
    if (!stillActive()) return
    dialog.value = result.dialog
    dialogText.value = result.dialog?.defaultText || ''
  } catch (error) { if (stillActive()) showError(error) }
}
// 按钮立即显示目标状态；实际操作权仍由原生切换和页面同步完成后确认。
const displayedUserControl = computed(() => controlBusy.value
  ? controlTargets.get(activeChatId.value || '') === 'user' : userInControl.value)
const paneEntering = ref(false)
const muted = computed(() => browserAudioMuted.value[currentAgentBrowser.value?.id || ''] ?? true)
const zoomPercent = computed(() => Math.round((currentAgentBrowser.value?.zoom || 1) * 100))
const working = computed(() => Boolean(activeChat.value?.messages.some(message => message.status === 'streaming'
  && message.steps.some(step => step.name.startsWith('browser_') && step.status === 'running'))))
let resizeObserver: ResizeObserver | undefined
let unlistenLoad: (() => void) | undefined
let boundsRaf = 0
let syncFlight: Promise<void> | undefined
let syncAgain = false
let disposed = false
let shownKey = ''

const showError = (value: unknown) => { error.value = value instanceof Error ? value.message : String(value) }
const requireSession = () => activeChatId.value || ensureNewChatDraft().id
const requireUserControl = () => {
  if (!canInteract.value) throw new Error('浏览器当前仅供观看，请先取得控制权')
}
const changeControl = async (target: 'agent' | 'user' | 'idle') => {
  const sessionId = activeChatId.value
  const id = currentAgentBrowser.value?.id
  if (!sessionId || !id || controlBusy.value || !agentBrowserExpanded.value) return
  controlTargets.set(sessionId, target === 'agent' ? 'agent' : 'user')
  try {
    if (target === 'idle') await setBrowserControl(id, sessionId, 'user', 'idle')
    else await setBrowserControl(id, sessionId, target)
    if (sessionId === activeChatId.value) error.value = ''
  } catch (value) { if (sessionId === activeChatId.value) showError(value) }
  finally { controlTargets.delete(sessionId) }
}
// 只在展开或任务结束时交还，不能在用户点「停止」后又立即自动接管。
const idleExpandedSession = computed(() => {
  if (!nativeVisible.value || !agentBrowserExpanded.value || !currentBrowserSessionIdle.value) return null
  return shownId.value && shownId.value === currentAgentBrowser.value?.id ? activeChatId.value : null
})
watch(idleExpandedSession, sessionId => {
  if (sessionId && !userInControl.value) void changeControl('idle')
}, { flush: 'post' })
const selectTab = async (id: string) => {
  try { requireUserControl(); bindChatBrowser(requireSession(), id) } catch (value) { showError(value) }
}
const newTab = () => {
  if (currentAgentBrowsers.value.length >= 16) return
  try {
    requireUserControl()
    createChatBrowserTab(requireSession(), { url: browserHomeUrl(), title: '导航' })
  } catch (value) { showError(value) }
}
const closeTab = async (id: string) => {
  const session = activeChat.value
  if (!session || closingTabId.value) return
  try {
    requireUserControl()
    closingTabId.value = id
    await discardChatBrowser(session.id, id)
    if (activeChat.value?.id === session.id && !currentAgentBrowsers.value.length) collapseBrowser()
  } catch (value) { showError(value) }
  finally {
    closingTabId.value = ''
    void nextTick(syncView)
  }
}
const syncAddress = () => {
  if (!addressFocused.value) address.value = isBrowserHome(currentAgentBrowser.value?.url || '') ? '' : currentAgentBrowser.value?.url || ''
}
const blurAddress = () => { addressFocused.value = false; syncAddress() }
const focusAddress = () => { if (canInteract.value) addressFocused.value = true }
const navigate = async () => {
  const url = normalizeBrowserUrl(address.value || browserHomeUrl())
  try {
    requireUserControl()
    const id = await ensureAgentBrowser(requireSession())
    await navigateBrowserView(id, url, true)
    blurAddress()
    error.value = ''
  } catch (value) { showError(value) }
}
const runNavigation = async (kind: 'reload' | 'back' | 'forward') => {
  const id = currentAgentBrowser.value?.id
  if (!id) return
  try {
    requireUserControl()
    await ({ reload: reloadBrowserView, back: goBackBrowserView, forward: goForwardBrowserView })[kind](id, true)
    error.value = ''
  } catch (value) { showError(value) }
}
const toggleAudio = async () => {
  const id = currentAgentBrowser.value?.id
  if (!id || audioBusy.value) return
  audioBusy.value = true
  try { await setBrowserAudioMuted(id, !muted.value); error.value = '' } catch (value) { showError(value) }
  finally { audioBusy.value = false }
}
const cycleZoom = async () => {
  const tab = currentAgentBrowser.value
  if (!tab) return
  const zoom = tab.zoom >= 1.5 ? 0.75 : tab.zoom < 1 ? 1 : tab.zoom < 1.25 ? 1.25 : 1.5
  try { requireUserControl(); await setBrowserZoom(tab.id, zoom); patchAppBrowser(tab.id, { zoom }); refreshAgentBrowsers() } catch (value) { showError(value) }
}
const expandBrowser = async () => {
  agentBrowserExpanded.value = true
  if (!isTauriEnvironment()) { error.value = '请在桌面端使用浏览器'; return }
  requireSession()
  await nextTick()
  await syncView()
}
const collapseBrowser = () => {
  agentBrowserExpanded.value = false
  void nextTick(() => toggleRef.value?.focus())
}
const toggleBrowser = () => { if (agentBrowserExpanded.value) collapseBrowser(); else void expandBrowser() }
const retry = () => { error.value = ''; void syncView() }

// Start the browser when the pane opens. Wait for the entrance to settle before
// placing its native view, then reuse it when expanding or collapsing.
const syncView = () => {
  syncAgain = true
  if (syncFlight) return syncFlight
  syncFlight = (async () => {
    do {
      syncAgain = false
      if (disposed) break
      if (!nativeVisible.value) {
        shownKey = ''
        shownId.value = ''
        await hideAllBrowserViews().catch(() => undefined)
        continue
      }
      if (!isTauriEnvironment()) { error.value = '请在桌面端使用浏览器'; continue }
      const sessionId = requireSession()
      const expanded = agentBrowserExpanded.value
      const currentId = currentAgentBrowser.value?.id
      if (currentId && closingTabId.value === currentId) continue
      const initializing = shownId.value !== currentId
      if (initializing) busy.value = true
      try {
        if (shownId.value && shownId.value !== currentId) {
          await hideAllBrowserViews()
          shownId.value = ''
          shownKey = ''
        }
        const id = currentId && shownId.value === currentId ? currentId : await ensureAgentBrowser(sessionId)
        if (initializing) await nextTick()
        if (disposed || !nativeVisible.value || activeChatId.value !== sessionId || currentAgentBrowser.value?.id !== id || agentBrowserExpanded.value !== expanded) { syncAgain = true; continue }
        if (paneEntering.value) continue
        if (!expanded && isWindows) alignPreviewFrame(previewHostRef.value)
        const bounds = expanded ? hostBounds(hostRef.value) : hostBounds(previewHostRef.value, 'preview')
        if (!bounds) continue
        const renderer = expanded ? bounds : hostBounds(hostRef.value)
        // 与展开样式的 clamp(16px, 7vw, 144px) 和 760px 窄窗规则对应。
        bounds.preview = !expanded
        bounds.layout = {
          viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
          ...browserInsets,
          ...(!expanded ? { preview: { ...previewInsets, rendererWidth: renderer?.width, rendererHeight: renderer?.height } } : {}),
        }
        const key = `${id}:${expanded}:${bounds.x},${bounds.y},${bounds.width},${bounds.height}:${renderer?.width},${renderer?.height}:${window.innerWidth},${window.innerHeight},${window.devicePixelRatio}`
        if (key !== shownKey) {
          await setBrowserBounds(id, bounds)
          if (disposed || !nativeVisible.value || activeChatId.value !== sessionId || currentAgentBrowser.value?.id !== id || agentBrowserExpanded.value !== expanded) { syncAgain = true; continue }
          if (paneEntering.value) continue
          // 位置更新不能反复 show/提升原生层级，也不能重新打开标签页。
          if (shownId.value !== id) await showBrowserView(id)
          shownId.value = id
          shownKey = key
          // 用户若在等待原生调用时收起或切换了对话，马上隐藏，禁止旧任务晚到后重新显示。
          if (!nativeVisible.value || activeChatId.value !== sessionId || currentAgentBrowser.value?.id !== id || agentBrowserExpanded.value !== expanded) syncAgain = true
        }
        error.value = ''
      } catch (value) { showError(value) }
      finally { if (initializing) busy.value = false }
      if (nativeVisible.value) frozenPreview.value = ''
    } while (syncAgain)
  })().finally(() => { syncFlight = undefined })
  return syncFlight
}
const finishPaneEnter = () => {
  // ResizeObserver sees size changes, not the sidebar's CSS translation. Never
  // leave the native layer at coordinates measured halfway through the entrance.
  paneEntering.value = false
  shownKey = ''
  void nextTick(syncView)
}
const updateBounds = () => {
  if (boundsRaf) return
  boundsRaf = window.requestAnimationFrame(() => { boundsRaf = 0; void syncView() })
}
const onKey = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && agentBrowserExpanded.value && nativeVisible.value && !(event.target instanceof HTMLInputElement)) collapseBrowser()
}
watch([nativeVisible, agentBrowserExpanded, () => currentAgentBrowser.value?.id, activeChatId], () => { shownKey = ''; error.value = ''; void nextTick(syncView) })
watch([() => props.dismissed, agentBrowserHasTasks, verificationHandoffCount], () => {
  suspendAgentBrowsers(() => props.dismissed)
})
watch(() => currentAgentBrowser.value?.url, syncAddress, { immediate: true })
watch(() => currentAgentBrowser.value?.id, () => { addressFocused.value = false; syncAddress() })
watch([hostRef, previewButtonRef], () => {
  resizeObserver?.disconnect()
  if (hostRef.value) resizeObserver?.observe(hostRef.value)
  if (previewButtonRef.value) resizeObserver?.observe(previewButtonRef.value)
  updateBounds()
}, { flush: 'post' })

onMounted(async () => {
  await startAgentBrowserWorkspace()
  if (disposed) return
  if (import.meta.env.DEV) void import('../../services/agent/cursorBridge').then(m => m.startCursorBridge()).catch(() => undefined)
  if (isTauriEnvironment()) {
    void browserCapabilities().then(value => { if (!disposed) capabilities.value = value })
    const off = await listenBrowserLoad(state => {
      if (state.id !== currentAgentBrowser.value?.id) return
      loading.value = state.phase === 'started'
    }).catch(() => undefined)
    if (disposed) { off?.(); return }
    unlistenLoad = off
  }
  resizeObserver = new ResizeObserver(updateBounds)
  if (hostRef.value) resizeObserver.observe(hostRef.value)
  if (previewButtonRef.value) resizeObserver.observe(previewButtonRef.value)
  window.addEventListener('resize', updateBounds)
  window.addEventListener('keydown', onKey)
  void syncView()
})
onUnmounted(() => {
  disposed = true
  unlistenLoad?.()
  resizeObserver?.disconnect()
  window.cancelAnimationFrame(boundsRaf)
  window.removeEventListener('resize', updateBounds)
  window.removeEventListener('keydown', onKey)
  void hideAllBrowserViews().catch(() => undefined)
})
</script>

<style scoped>
.agent-browser-pane { --browser-pane-width: var(--preview-wide-width); --browser-screen-inset: var(--browser-wide-inset); --browser-expanded-top: 44px; --browser-expanded-bottom: 72px; flex: 0 0 auto; width: var(--browser-pane-width); min-width: 0; display: flex; flex-direction: column; align-self: stretch; overflow: hidden; background: var(--bg-secondary, #fff); color: var(--text-primary, #2d3748); box-sizing: border-box; }
.browser-pane-inner { display: flex; flex-direction: column; flex: 1; min-height: 0; width: var(--browser-pane-width); padding: 0 var(--preview-wide-padding); border-left: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 55%, transparent); box-sizing: border-box; }
.is-expanded .browser-pane-inner { width: 100%; padding: 0; border: 0; }
.browser-pane-enter-active:not(.is-expanded), .browser-pane-leave-active:not(.is-expanded) { transition: width 280ms cubic-bezier(0.32, 0.72, 0, 1); }
.browser-pane-enter-active:not(.is-expanded) .browser-pane-inner, .browser-pane-leave-active:not(.is-expanded) .browser-pane-inner { transition: opacity 200ms ease, transform 280ms cubic-bezier(0.32, 0.72, 0, 1); }
.browser-pane-enter-from:not(.is-expanded), .browser-pane-leave-to:not(.is-expanded) { width: 0; }
.browser-pane-enter-from:not(.is-expanded) .browser-pane-inner, .browser-pane-leave-to:not(.is-expanded) .browser-pane-inner { opacity: 0; transform: translateX(18px); }
.agent-browser-pane.is-expanded { position: fixed; inset: 0; z-index: 10000; width: 100vw; height: 100dvh; min-width: 0; padding: var(--browser-expanded-top) var(--browser-screen-inset) var(--browser-expanded-bottom); border: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 55%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--bg-secondary, #fff) 60%, transparent); -webkit-backdrop-filter: blur(24px) saturate(140%); backdrop-filter: blur(24px) saturate(140%); color: var(--text-primary, #2d3748); }
/* WebView2 can leave the backdrop sharp. The expanded pane is teleported
   outside #app, so filtering the workspace keeps the browser controls crisp. */
:global(body:has(> .agent-browser-pane.blur-workspace) > #app) {
  filter: blur(16px) saturate(140%);
}
.agent-browser-pane.blur-workspace {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
.browser-pane-head { min-height: 42px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; }
.is-expanded .browser-pane-head { position: absolute; top: 0; left: 0; right: 0; height: 42px; padding: 0 16px; box-sizing: border-box; user-select: none; }
.is-expanded.is-macos .browser-pane-head { padding-left: 96px; }
.is-expanded .browser-pane-title { min-width: 0; max-width: min(65vw, 720px); margin-right: auto; color: var(--text-secondary, #718096); font-size: 12px; pointer-events: none; }
.is-expanded .browser-pane-title > svg { flex-shrink: 0; }
.is-expanded .browser-pane-title > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.is-expanded .browser-pane-head .browser-icon-button { color: var(--text-secondary, #718096); }
.is-expanded .browser-pane-head .browser-icon-button:hover:not(:disabled) { background: var(--bg-tertiary, #eef0f3); color: var(--text-primary, #2d3748); }
.browser-pane-title { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 550; color: var(--text-secondary, #718096); }
.browser-control-dock { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 7px; white-space: nowrap; }
.browser-control-pill { display: flex; align-items: center; gap: 2px; padding: 4px; border: 1px solid #dedede; border-radius: 999px; background: #fff; box-shadow: 0 3px 15px #0004; }
.browser-control-pill button { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 28px; padding: 4px 11px; border: none; border-radius: 999px; font-size: 12px; font-weight: 500; cursor: pointer; }
.browser-view-button { display: flex; align-items: center; gap: 6px; padding: 4px 11px; color: #666; font-size: 12px; font-weight: 500; }
.browser-claim-button { color: #fff; background: #111; }
.browser-control-pill.is-controlling { gap: 8px; padding: 5px; border-color: #e8e8e8; box-shadow: 0 3px 15px #0000001a; }
.browser-control-status { display: inline-flex; align-items: center; gap: 9px; padding: 0 8px 0 10px; color: #111; font-size: 14px; font-weight: 550; line-height: 30px; }
.browser-control-status > svg { flex-shrink: 0; }
.browser-control-pill .browser-stop-control { min-height: 30px; padding: 4px 12px; color: #111; background: #f0f0f0; font-size: 14px; }
.browser-stop-control:hover:not(:disabled) { background: #e5e5e5; }
.browser-control-pill button:disabled { cursor: default; }
.browser-control-pill button:active:not(:disabled) { transform: scale(.97); }
.browser-icon-button { width: 28px; height: 28px; padding: 0; flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; border: none; border-radius: 6px; color: var(--text-secondary, #718096); background: transparent; cursor: pointer; transition: background 140ms ease, transform 140ms cubic-bezier(.23, 1, .32, 1); }
.browser-icon-button:active { transform: scale(.96); }
.browser-icon-button:disabled { opacity: .4; cursor: default; }
button:focus-visible { outline: 2px solid var(--color-primary, #2563eb); outline-offset: 2px; }
.browser-preview { display: flex; width: 100%; flex-shrink: 0; flex-direction: column; gap: 9px; padding: 0; border: none; background: transparent; color: inherit; text-align: left; cursor: pointer; }
/* The native child sits above CSS. Keep the entire stroke outside its 16:9 bounds. */
.browser-preview-frame {
  position: relative;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--text-primary, #1d1d1f) 8%, transparent);
  border-radius: 12px;
  background: var(--bg-secondary, #fff);
  box-shadow: 0 2px 6px rgb(0 0 0 / 3%);
  transition: box-shadow 160ms ease;
}
.browser-preview-screen {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 11px;
  background: var(--bg-tertiary, #f1f2f4);
}
.browser-preview-still { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; pointer-events: none; }
.browser-preview-placeholder { display: flex; flex-direction: column; align-items: center; gap: 12px; color: var(--text-secondary, #718096); font-size: 12px; }
.browser-preview-expand { position: absolute; right: 8px; bottom: 8px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: var(--bg-secondary, #fff); color: var(--text-secondary, #718096); opacity: 0; transition: opacity 140ms ease; }
.browser-preview:focus-visible .browser-preview-expand { opacity: 1; }
.browser-preview-caption { display: flex; align-items: center; gap: 7px; width: 100%; min-width: 0; font-size: 12px; }
.browser-preview-caption > span:last-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.browser-status-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-secondary, #718096); opacity: .4; flex: 0 0 auto; }
.browser-status-dot.is-working { background: var(--color-primary, #2563eb); opacity: 1; }
.browser-preview-hint { margin-left: 13px; color: var(--text-secondary, #718096); font-size: 11px; }
.browser-screen { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }
.browser-screen { border: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 65%, transparent); border-radius: 12px; overflow: hidden; background: var(--bg-secondary, #fff); box-shadow: 0 12px 40px #00000020; }
/* Preserve the expanded host's layout so CEF can render the same viewport in
   the miniature. Fixed positioning keeps this measurement out of the sidebar. */
.agent-browser-pane:not(.is-expanded) .browser-screen { position: fixed; inset: calc(var(--browser-expanded-top) + 1px) calc(var(--browser-screen-inset) + 1px) calc(var(--browser-expanded-bottom) + 1px); visibility: hidden; pointer-events: none; }
.is-expanded .browser-host { border-radius: 11px; }
.is-expanded .browser-toolbar { background: var(--bg-secondary, #fff); }
.is-expanded :deep(.watch-bar) { position: absolute; left: 18px; bottom: 18px; max-width: 30%; color: var(--text-secondary, #718096); }
.is-expanded .browser-error { position: absolute; left: 20px; right: 20px; bottom: 72px; z-index: 1; text-align: center; }
.browser-tabs { min-height: 34px; padding: 2px 8px; display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: thin; background: var(--bg-primary, #f5f5f7); }
.browser-tab { display: flex; align-items: center; flex: 0 1 160px; min-width: 75px; border-radius: 7px; }
.browser-tab.is-selected { background: var(--bg-secondary, #fff); box-shadow: 0 1px 4px #0000000a; }
.browser-tab > button:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 7px 8px; border: none; background: transparent; color: var(--text-primary, #2d3748); text-align: left; font-size: 12px; cursor: pointer; }
.browser-tab-close { width: 23px; height: 24px; margin-inline-end: 4px; padding: 0; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; border: none; border-radius: 5px; background: transparent; color: var(--text-secondary, #718096); cursor: pointer; }
.browser-toolbar { display: flex; align-items: center; gap: 3px; padding: 7px 8px; }
.browser-address { flex: 1; min-width: 0; height: 29px; padding: 0 10px; border: 1px solid color-mix(in srgb, var(--border-primary, #e2e8f0) 65%, transparent); border-radius: 7px; background: var(--bg-primary, #f5f5f7); color: var(--text-primary, #2d3748); font-size: 12px; }
.browser-address:focus { outline: none; border-color: color-mix(in srgb, var(--text-primary, #2d3748) 28%, var(--border-primary, #e2e8f0)); }
.browser-zoom { height: 28px; padding: 0 5px; border: none; border-radius: 5px; background: transparent; color: var(--text-secondary, #718096); font-size: 11px; cursor: pointer; }
.browser-host { flex: 1; min-height: 0; position: relative; overflow: hidden; background: var(--bg-primary, #f5f5f7); }
.browser-opening { position: absolute; inset: 0; display: grid; place-items: center; font-size: 12px; color: var(--text-secondary, #718096); }
.browser-loading { height: 2px; flex-shrink: 0; background: color-mix(in srgb, var(--color-primary, #2563eb) 55%, transparent); }
.browser-error { padding: 8px; margin: 0; color: var(--color-warning, #c2410c); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.browser-dialog { display: grid; gap: 8px; padding: 14px; background: var(--bg-tertiary, #f1f2f4); overflow-wrap: anywhere; }
.browser-dialog p { margin: 0; white-space: pre-wrap; }
.browser-dialog > span { color: var(--text-secondary, #718096); font-size: 12px; }
.browser-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
.browser-dialog-actions button { padding: 5px 14px; border: 0; border-radius: 8px; cursor: pointer; background: var(--bg-secondary, #fff); color: inherit; }
.browser-error button { padding: 0 4px; border: none; background: none; color: inherit; text-decoration: underline; cursor: pointer; }
@media (hover: hover) and (pointer: fine) { .browser-icon-button:hover:not(:disabled), .browser-tab-close:hover { background: var(--bg-tertiary, #eef0f3); } .browser-preview:hover .browser-preview-frame { box-shadow: 0 3px 10px rgb(0 0 0 / 7%); } .browser-preview:hover .browser-preview-expand { opacity: 1; } }
@media (max-width: 1150px) { .agent-browser-pane { --browser-pane-width: var(--preview-medium-width); } .agent-browser-pane:not(.is-expanded) .browser-pane-inner { padding: 0 var(--preview-medium-padding); } }
@media (max-width: 760px) { .agent-browser-pane { --browser-pane-width: var(--preview-compact-width); --browser-screen-inset: var(--browser-compact-inset); } .agent-browser-pane:not(.is-expanded) .browser-pane-inner { padding: 0 var(--preview-compact-padding); } .browser-preview-hint { display: none; } }
:where(html[data-motion="reduced"]) { .browser-icon-button, .browser-preview-frame, .browser-preview-expand, .browser-pane-enter-active:not(.is-expanded), .browser-pane-leave-active:not(.is-expanded), .browser-pane-enter-active .browser-pane-inner, .browser-pane-leave-active .browser-pane-inner { transition: none; } }
</style>
