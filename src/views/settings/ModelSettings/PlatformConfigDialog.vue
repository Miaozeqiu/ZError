<template>
  <Transition name="dialog-fade" :duration="180">
    <div v-if="show" class="dialog-overlay dialog-overlay--vue" @click="handleOverlayClick">
      <ConfigDialogPanel
        :form-id="formId"
        :title="isEditing ? '编辑平台' : '添加平台'"
        compact
        :editing="isEditing"
        :valid="isFormValid"
        @close="$emit('close')"
      >
        <div class="dialog-body" @scroll="closeMenus">
          <form :id="formId" class="platform-fields" novalidate @submit.prevent="handleSubmit">
            <div class="form-group platform-name-row">
              <div>
                <label class="form-label" :for="`${formId}-icon`">平台图标</label>
                <button
                  :id="`${formId}-icon`"
                  ref="iconPreviewRef" type="button" class="platform-icon-trigger"
                  aria-label="选择平台图标" title="选择平台图标" :aria-expanded="showIconPicker"
                  @click="toggleIconPicker"
                >
                  <img v-if="formData.icon && !iconLoadError && isImageIcon(formData.icon)"
                    :src="getIconUrl(formData.icon)" alt="" @error="handleIconLoadError">
                  <span v-else-if="formData.icon && !isImageIcon(formData.icon)">{{ formData.icon }}</span>
                  <span v-else-if="getInitials(formData.name)" class="platform-initials">{{ getInitials(formData.name) }}</span>
                  <Icon v-else icon="lucide:globe" width="18" height="18" />
                  <Icon icon="lucide:chevron-down" width="14" height="14" class="protocol-select-arrow" />
                </button>
              </div>
              <div>
                <label class="form-label" :for="`${formId}-name`">平台名称</label>
                <input
                  :id="`${formId}-name`"
                  v-model="formData.name"
                  type="text"
                  class="form-input"
                  placeholder="例如：自定义平台"
                  required
                >
              </div>
            </div>

            <!-- 图标选择器内容 -->
            <Teleport to="body">
              <div v-if="showIconPicker" ref="iconPickerRef" class="icon-picker-content settings-popup" :style="pickerStyle">
                <div v-if="iconError" class="icon-error">
                  {{ iconError }}
                </div>
                <div class="icon-picker">
                  <div class="icon-category">
                    <h5>预设图标</h5>
                    <div class="icon-grid">
                      <div
                        v-for="icon in availableIcons"
                        :key="icon"
                        class="icon-option"
                        :class="{ active: formData.icon === icon }"
                        @click="selectIcon(icon)"
                      >
                        <img
                          :src="iconUrls[icon] || getIconUrl(icon)"
                          :alt="icon"
                          @error="handleIconError(icon)"
                          class="icon-option-image"
                        />
                      </div>
                    </div>
                  </div>
                  <div class="icon-category">
                    <h5>Emoji图标</h5>
                    <div class="icon-grid">
                      <div
                        v-for="emoji in emojiOptions"
                        :key="emoji"
                        class="icon-option emoji-option"
                        :class="{ active: formData.icon === emoji }"
                        @click="selectIcon(emoji)"
                      >
                        {{ emoji }}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Teleport>

            <div v-if="!isZEPlatform(platform)" class="form-group">
              <label class="form-label" :for="`${formId}-url`">API 基础 URL</label>
              <div class="base-url-row">
                <input
                  :id="`${formId}-url`"
                  v-model="formData.baseUrl"
                  type="url"
                  class="form-input"
                  placeholder="例如：https://api.openai.com/v1"
                  required
                >
                <div class="protocol-select-wrap">
                  <button
                    ref="protocolTriggerRef"
                    type="button"
                    class="protocol-select-trigger"
                    :class="{ open: showProtocolDropdown }"
                    aria-haspopup="listbox"
                    :aria-expanded="showProtocolDropdown"
                    @click="toggleProtocolDropdown"
                  >
                    <span class="protocol-select-path">{{ currentProtocolPath }}</span>
                    <Icon icon="lucide:chevron-down" width="14" height="14" class="protocol-select-arrow" />
                  </button>
                  <Teleport to="body">
                    <Transition name="dropdown-pop">
                      <div
                        v-if="showProtocolDropdown"
                        ref="protocolDropdownRef"
                        class="protocol-dropdown settings-popup"
                        :style="protocolDropdownStyle"
                        role="listbox"
                        aria-label="API 协议"
                      >
                        <button
                          v-for="opt in protocolOptions"
                          :key="opt.value"
                          type="button"
                          class="protocol-dropdown-item"
                          :class="{ active: formData.apiProtocol === opt.value }"
                          role="option"
                          :aria-selected="formData.apiProtocol === opt.value"
                          @click="selectProtocol(opt.value)"
                        >
                          <span class="protocol-dropdown-path">{{ opt.endpoint }}</span>
                          <span class="protocol-dropdown-meta">{{ opt.label }}</span>
                        </button>
                      </div>
                    </Transition>
                  </Teleport>
                </div>
              </div>
            </div>

            <div v-if="!isZEPlatform(platform)" class="form-group">
              <label class="form-label" :for="`${formId}-api-key`">API Key</label>
              <SecureSecretInput
                :id="`${formId}-api-key`"
                v-model="formData.apiKey"
                kind="api"
                label="API Key"
                placeholder="输入您的API密钥"
              />
            </div>
          </form>
        </div>
      </ConfigDialogPanel>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import ConfigDialogPanel from './ConfigDialogPanel.vue'
import { ref, watch, computed, nextTick, onMounted, onUnmounted, useId } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { fetchRemoteModelsCatalog, modelConfigManager, type AIPlatform, type ApiProtocol } from '../../../services/model/config'
import SecureSecretInput from '../../../components/ui/SecureSecretInput.vue'
import { getPlatformIconDisplayUrl, isImageIconValue, resolvePlatformIconUrl } from '../../../services/app/iconCache'
import { useExclusiveMenu } from '../../../composables/useExclusiveMenu'
import { isZEPlatform } from '../../../services/model/builtinPlatforms'

interface Props {
  show: boolean
  platform?: AIPlatform | null
}

interface Emits {
  (e: 'close'): void
  (e: 'save', platform: Omit<AIPlatform, 'id' | 'isBuiltIn'>): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
let initialApiKey = ''

const formId = useId()
const isEditing = computed(() => !!props.platform)

const protocolOptions: { value: ApiProtocol; label: string; endpoint: string }[] = [
  { value: 'openai-chat', label: 'Chat', endpoint: '/chat/completions' },
  { value: 'openai-response', label: 'Responses', endpoint: '/responses' },
  { value: 'anthropic', label: 'Messages', endpoint: '/v1/messages' },
  { value: 'custom', label: '自定义', endpoint: '自定义' },
]

const currentProtocolPath = computed(() => {
  return protocolOptions.find((opt) => opt.value === formData.value.apiProtocol)?.endpoint || '/chat/completions'
})

const showProtocolDropdown = ref(false)
const protocolTriggerRef = ref<HTMLElement | null>(null)
const protocolDropdownRef = ref<HTMLElement | null>(null)
const protocolDropdownStyle = ref<Record<string, string>>({})
useExclusiveMenu('platform-config-protocol', showProtocolDropdown)

const updateProtocolDropdownPosition = () => {
  if (!protocolTriggerRef.value) return
  const triggerRect = protocolTriggerRef.value.getBoundingClientRect()
  const dropdownWidth = Math.max(triggerRect.width, 220)
  const estimatedHeight = protocolDropdownRef.value?.getBoundingClientRect().height || 200
  const spaceBelow = window.innerHeight - triggerRect.bottom
  const showAbove = spaceBelow < estimatedHeight + 12 && triggerRect.top > estimatedHeight + 12

  protocolDropdownStyle.value = {
    position: 'fixed',
    left: `${Math.max(8, Math.min(triggerRect.right - dropdownWidth, window.innerWidth - dropdownWidth - 8))}px`,
    top: showAbove ? `${Math.max(8, triggerRect.top - estimatedHeight - 6)}px` : `${triggerRect.bottom + 6}px`,
    width: `${dropdownWidth}px`,
    zIndex: '2400',
  }
}

const closeProtocolDropdown = () => {
  showProtocolDropdown.value = false
}

const toggleProtocolDropdown = async () => {
  showProtocolDropdown.value = !showProtocolDropdown.value
  if (showProtocolDropdown.value) {
    await nextTick()
    updateProtocolDropdownPosition()
  }
}

const selectProtocol = (protocol: ApiProtocol) => {
  formData.value.apiProtocol = protocol
  closeProtocolDropdown()
}

const formData = ref({
  name: '',
  baseUrl: '',
  apiKey: '',
  icon: '',
  apiProtocol: 'openai-chat' as ApiProtocol,
})

const isFormValid = computed(() => Boolean(formData.value.name.trim() && formData.value.baseUrl.trim()))

// 图标相关状态
const iconLoadError = ref(false)
const iconError = ref('')
const showIconPicker = ref(false)
const iconPreviewRef = ref<HTMLElement | null>(null)
const iconPickerRef = ref<HTMLElement | null>(null)

const pickerStyle = ref<Record<string, string>>({})

const updatePickerPosition = () => {
  if (!iconPreviewRef.value) return
  const previewRect = iconPreviewRef.value.getBoundingClientRect()
  const pickerWidth = iconPickerRef.value?.offsetWidth ?? 0
  const top = previewRect.bottom + 8
  pickerStyle.value = {
    top: `${top}px`,
    left: `${Math.max(8, Math.min(previewRect.left, window.innerWidth - pickerWidth - 8))}px`,
    maxHeight: `min(50vh, ${window.innerHeight - top - 8}px)`,
  }
}

const toggleIconPicker = async () => {
  showIconPicker.value = !showIconPicker.value
  if (showIconPicker.value) {
    await nextTick()
    updatePickerPosition()
  }
}

// 可用图标列表
const availableIcons = ref<string[]>([])
const iconUrls = ref<Record<string, string>>({})
const resolvedIconUrls = ref<Record<string, string>>({})
const emojiOptions = ['🤖', '🧠', '🔍', '⚡', '🚀', '💡', '🎯', '🔥', '⭐', '💎', '🌟', '🎨']

const primeIconUrlCache = async (icon?: string) => {
  if (!icon || !isImageIconValue(icon)) return

  resolvedIconUrls.value[icon] = getPlatformIconDisplayUrl(icon)

  try {
    resolvedIconUrls.value[icon] = await resolvePlatformIconUrl(icon)
    if (formData.value.icon === icon) {
      iconLoadError.value = false
    }
  } catch (error) {
    console.warn('缓存平台图标失败，回退到原始地址:', icon, error)
  }
}

// 获取可用图标列表
const loadAvailableIcons = async () => {
  iconError.value = ''

  try {
    const catalog = await fetchRemoteModelsCatalog()
    availableIcons.value = catalog.providersList
  } catch (error: any) {
    console.warn('加载 providers_list 失败:', error)
    availableIcons.value = []
    iconError.value = error?.message || '图标列表加载失败'
  }

  for (const icon of availableIcons.value) {
    iconUrls.value[icon] = getPlatformIconDisplayUrl(icon)
  }
}

const resetForm = () => {
  formData.value = {
    name: '',
    baseUrl: '',
    apiKey: '',
    icon: '',
    apiProtocol: 'openai-chat',
  }
  iconLoadError.value = false
  iconError.value = ''
}

// 图标相关方法
const isImageIcon = (icon: string) => isImageIconValue(icon)

const getIconUrl = (icon: string) => {
  if (!icon) return ''
  return resolvedIconUrls.value[icon] || getPlatformIconDisplayUrl(icon) || icon
}

watch(() => formData.value.icon, (icon) => {
  if (icon) {
    void primeIconUrlCache(icon)
    iconLoadError.value = false
  }
})

const getInitials = (name: string) => {
  return name
    .split(' ')
    .map(word => word.charAt(0).toUpperCase())
    .join('')
    .substring(0, 2)
}

const selectIcon = (icon: string) => {
  formData.value.icon = icon
  iconLoadError.value = false
  showIconPicker.value = false
}

const handleIconLoadError = () => {
  console.error('❌ [DEBUG] Icon load error for:', formData.value.icon)
  iconLoadError.value = true
}

const handleIconError = (icon: string) => {
  console.warn(`图标加载失败: ${icon}`)
}

// 监听平台数据变化，初始化表单
watch(() => props.platform, (platform) => {
  initialApiKey = platform ? modelConfigManager.getPlatformApiKey(platform) || '' : ''
  if (platform) {
    formData.value = {
      name: platform.name,
      baseUrl: platform.baseUrl,
      apiKey: initialApiKey,
      icon: platform.icon || '',
      apiProtocol: platform.apiProtocol || 'openai-chat',
    }
  } else {
    resetForm()
  }
}, { immediate: true })

const closeMenus = () => {
  showIconPicker.value = false
  closeProtocolDropdown()
}

const handleOutsideClick = (event: MouseEvent) => {
  if (!showIconPicker.value && !showProtocolDropdown.value) return
  const target = event.target as Node
  if (!iconPreviewRef.value?.contains(target) && !iconPickerRef.value?.contains(target)) {
    showIconPicker.value = false
  }
  if (!protocolTriggerRef.value?.contains(target) && !protocolDropdownRef.value?.contains(target)) {
    closeProtocolDropdown()
  }
}

watch(() => props.show, (show) => {
  if (show) loadAvailableIcons()
  else closeMenus()
})

onMounted(() => {
  document.addEventListener('click', handleOutsideClick, true)
  window.addEventListener('resize', closeMenus)
})

onUnmounted(() => {
  document.removeEventListener('click', handleOutsideClick, true)
  window.removeEventListener('resize', closeMenus)
})

const handleSubmit = () => {
  if (!isFormValid.value) return
  const platformData: any = {
    name: formData.value.name,
    displayName: formData.value.name,
    baseUrl: formData.value.baseUrl,
    apiProtocol: formData.value.apiProtocol,
    icon: formData.value.icon || undefined,
    enabled: props.platform?.enabled ?? true
  }
  if (!isEditing.value || formData.value.apiKey !== initialApiKey) {
    platformData.apiKey = formData.value.apiKey
  }
  
  // 只有在创建新平台时才提供空的模型数组
  // 编辑现有平台时不传递 models 字段，避免覆盖现有模型
  if (!isEditing.value) {
    platformData.models = []
  }
  
  emit('save', platformData)
}

const handleOverlayClick = (event: MouseEvent) => {
  // 检查点击是否来自输入框或其相关操作
  const target = event.target as HTMLElement
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || 
      target.closest('input') || target.closest('textarea') || target.closest('select')) {
    return
  }
  
  // 使用 setTimeout 延迟检查文本选择状态，避免时序问题
  setTimeout(() => {
    const selection = window.getSelection()
    if (selection && selection.toString().length > 0) {
      return
    }
    
    // 检查是否有任何输入框处于焦点状态
    const activeElement = document.activeElement
    if (activeElement && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA' || activeElement.tagName === 'SELECT')) {
      return
    }
    
    emit('close')
  }, 0)
}

</script>

<style>
@import '../../../styles/dialog.css';
</style>

<style scoped>
.platform-fields {
  max-width: 520px;
  margin: 0 auto;
  padding: 0 4px 8px 0;
}

.platform-name-row {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 12px;
}

.platform-name-row > div {
  display: flex;
  flex-direction: column;
}

.base-url-row {
  display: flex;
  gap: 8px;
}

.base-url-row .form-input {
  flex: 1;
  min-width: 0;
}

.platform-icon-trigger {
  min-width: 64px;
  flex: 1;
  padding: 0 8px;
  color: var(--text-secondary);
  font-size: 20px;
}

.platform-icon-trigger img {
  width: 22px;
  height: 22px;
  object-fit: contain;
  border-radius: 5px;
}

.platform-initials {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.protocol-select-wrap {
  min-width: 180px;
}

.protocol-select-trigger {
  width: 100%;
  height: 100%;
  padding: 0 12px;
  color: var(--text-primary);
  font: inherit;
  line-height: normal;
}

@media (max-width: 540px) {
  .base-url-row {
    flex-direction: column;
  }

  .base-url-row .form-input {
    flex: none;
  }

  .protocol-select-wrap {
    min-width: 0;
  }
}

.platform-icon-trigger,
.protocol-select-trigger {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 39px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--form-input-bg, #F7F7F7);
  cursor: pointer;
  transition: border-color 0.2s ease, background-color 0.2s ease, transform 0.12s ease;
}

.platform-icon-trigger:hover,
.platform-icon-trigger[aria-expanded="true"],
.protocol-select-trigger:hover,
.protocol-select-trigger.open {
  background: var(--form-input-hover-bg, #f0f0f0);
  border-color: var(--form-input-hover-border, transparent);
}

.platform-icon-trigger:focus-visible,
.protocol-select-trigger:focus {
  outline: none;
  border-color: var(--form-input-focus-border, #3182ce);
}

.protocol-select-trigger:active {
  transform: scale(0.97);
}

.protocol-select-path,
.protocol-dropdown-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  letter-spacing: -0.01em;
}

.protocol-select-arrow {
  flex-shrink: 0;
  color: var(--text-secondary, #718096);
  transition: transform 0.16s ease;
}

.platform-icon-trigger[aria-expanded="true"] .protocol-select-arrow,
.protocol-select-trigger.open .protocol-select-arrow {
  transform: rotate(180deg);
}

.protocol-dropdown {
  box-sizing: border-box;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--context-menu-bg, rgba(255, 255, 255, 0.4));
  backdrop-filter: blur(40px) saturate(180%);
  -webkit-backdrop-filter: blur(40px) saturate(180%);
  border: 1px solid var(--context-menu-border, rgba(255, 255, 255, 0.55));
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.22), 0 4px 12px rgba(0, 0, 0, 0.12), inset 0 0.5px 0 rgba(255, 255, 255, 0.5);
  font-size: 14px;
}

.protocol-dropdown-item {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--context-menu-item-text, #2d3748);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  transition: background-color 0.2s ease;
}

.protocol-dropdown-item:hover,
.protocol-dropdown-item.active {
  background-color: var(--context-menu-item-hover-bg, rgba(0, 0, 0, 0.06));
}

.protocol-dropdown-meta {
  color: var(--text-secondary, #718096);
  font-size: 11px;
  flex-shrink: 0;
}

.dropdown-pop-enter-active,
.dropdown-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
  transform-origin: top center;
}

.dropdown-pop-enter-from,
.dropdown-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.96);
}

@media (prefers-reduced-transparency: reduce) {
  .protocol-dropdown {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    background: #ffffff;
  }
}

</style>
