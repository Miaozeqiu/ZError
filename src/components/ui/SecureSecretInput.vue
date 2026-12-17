<template>
  <div class="secure-secret-field">
    <div class="secure-secret-row">
      <input
        :id="id" ref="input" class="form-input" :class="[inputClass, { 'is-saved-hidden': masked }]"
        :value="displayValue" :type="visible || kind === 'account' ? 'text' : 'password'"
        :placeholder="placeholder" :readonly="busy && masked"
        :aria-label="label" :autocomplete="autocomplete" :required="required && !saved"
        spellcheck="false" @focus="onFocus" @blur="onBlur" @input="onInput" @keydown="onKeydown" @beforeinput="onBeforeInput" @paste="onPaste" @compositionstart="composing = true" @compositionend="onCompositionEnd"
      />
      <div class="secret-actions">
        <button type="button" :disabled="busy || (!saved && !modelValue)" :aria-label="visible ? `隐藏${label}` : `查看${label}`" :title="visible ? `隐藏${label}` : `查看${label}`" :aria-pressed="visible" @mousedown.prevent @click="toggleVisible">
          <Icon :icon="visible ? 'lucide:eye-off' : 'lucide:eye'" width="16" height="16" />
        </button>
        <button type="button" :disabled="busy || (!saved && !modelValue)" :aria-label="`复制${label}`" :title="copied ? '已复制' : `复制${label}`" @mousedown.prevent @click="copy">
          <Icon :icon="copied ? 'lucide:check' : 'lucide:copy'" width="16" height="16" />
        </button>
      </div>
    </div>
    <p v-if="error" class="secret-feedback" role="status">{{ error }}</p>
    <span v-if="copied" class="sr-only" role="status">已复制</span>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'
import { isSecretReference } from '../../services/security/secureStore'

const props = withDefaults(defineProps<{
  modelValue: string; id?: string; label?: string; placeholder?: string; inputClass?: string
  kind?: 'account' | 'password' | 'api'; autocomplete?: string; required?: boolean
}>(), { label: '密码', placeholder: '', kind: 'password', autocomplete: 'off' })
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const input = ref<HTMLInputElement | null>(null)
const saved = computed(() => isSecretReference(props.modelValue))
const savedLength = ref<number>()
const savedMask = computed(() => '•'.repeat(savedLength.value ?? 8))
const revealed = ref(''), visible = ref(false), busy = ref(false), copied = ref(false), error = ref('')
const editing = ref(false), dirty = ref(false), draft = ref('')
let generation = 0, hideTimer: ReturnType<typeof setTimeout> | undefined, copyTimer: ReturnType<typeof setTimeout> | undefined
const masked = computed(() => saved.value && !(editing.value && dirty.value) && !revealed.value)
const displayValue = computed(() => editing.value && dirty.value ? draft.value : saved.value ? revealed.value || savedMask.value : props.modelValue)
let composing = false
type SelectionRange = [number, number, ('forward' | 'backward' | 'none')?]
const selection = (): SelectionRange => [input.value?.selectionStart ?? 0, input.value?.selectionEnd ?? 0, input.value?.selectionDirection || 'none']
const restoreSelection = async (range: SelectionRange) => {
  const current = generation
  await nextTick()
  if (current === generation && editing.value && document.activeElement === input.value) input.value?.setSelectionRange(...range)
}
const hide = () => {
  const value = revealed.value, range = selection()
  clearTimeout(hideTimer); revealed.value = ''; visible.value = false
  if (value && saved.value && !dirty.value) {
    void restoreSelection([Array.from(value.slice(0, range[0])).length, Array.from(value.slice(0, range[1])).length, range[2]])
  }
}
const reset = () => { generation++; hide(); copied.value = false; error.value = ''; clearTimeout(copyTimer) }
const onFocus = () => { editing.value = true }
const onBlur = () => { if (!busy.value) generation++; hide(); editing.value = false; dirty.value = false; draft.value = ''; composing = false }
const updateDraft = (value: string, range?: SelectionRange) => {
  const showing = visible.value
  reset(); visible.value = showing; editing.value = true; dirty.value = true; draft.value = value
  if (input.value && input.value.value !== value) input.value.value = value
  if (range) input.value?.setSelectionRange(...range)
  emit('update:modelValue', draft.value)
  if (range) void restoreSelection(range)
}
// 掩码是可定位、可选择的真实输入值；只有局部修改旧凭据时才读取经系统验证的原值。
const editMasked = async (start: number, end: number, text: string) => {
  const length = displayValue.value.length
  if (!masked.value || start < 0 || end < start || end > length || (start === end && !text)) return
  if (start === 0 && end === length) { updateDraft(text, [text.length, text.length]); return }
  if (busy.value) return
  const current = ++generation, reference = props.modelValue
  busy.value = true; error.value = ''
  try {
    const result = await invoke<{ value?: string }>('secure_secret_action', { reference, action: 'reveal' })
    if (current !== generation || reference !== props.modelValue || typeof result.value !== 'string') return
    const chars = Array.from(result.value)
    if (chars.length !== length) {
      savedLength.value = chars.length
      error.value = '凭据已更新，请重新选择要修改的位置'
      return
    }
    const left = chars.slice(0, start).join(''), right = chars.slice(end).join('')
    const value = left + text + right, caret = left.length + text.length
    updateDraft(value, [caret, caret])
    input.value?.focus()
  } catch (reason) {
    if (current === generation) {
      const message = reason instanceof Error ? reason.message : String(reason)
      error.value = message.startsWith('已取消系统验证') ? '' : message
    }
  } finally { busy.value = false }
}
const onInput = (event: Event) => {
  if (composing || (event as InputEvent).isComposing) return
  const element = event.target as HTMLInputElement, value = element.value
  if (!masked.value) { updateDraft(value, selection()); return }
  // 不支持可取消 beforeinput 的内核在这里计算修改范围，禁止把掩码写成凭据。
  const previous = displayValue.value
  let start = 0, suffix = 0
  while (start < previous.length && start < value.length && previous[start] === value[start]) start++
  while (suffix < previous.length - start && suffix < value.length - start && previous[previous.length - suffix - 1] === value[value.length - suffix - 1]) suffix++
  element.value = previous
  void editMasked(start, previous.length - suffix, value.slice(start, value.length - suffix))
}
const onCompositionEnd = (event: CompositionEvent) => { composing = false; onInput(event) }
const deleteMasked = (direction: 'backward' | 'forward') => {
  let [start, end] = selection()
  if (start === end) {
    if (direction === 'backward') start = Math.max(0, start - 1)
    else end = Math.min(displayValue.value.length, end + 1)
  }
  void editMasked(start, end, '')
}
const onKeydown = (event: KeyboardEvent) => {
  if (!masked.value || event.isComposing || composing || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'Backspace' || event.key === 'Delete') {
    event.preventDefault()
    deleteMasked(event.key === 'Backspace' ? 'backward' : 'forward')
  }
}
const onBeforeInput = (event: InputEvent) => {
  if (!masked.value || !event.cancelable || event.isComposing || composing) return
  const [start, end] = selection()
  if (event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward') {
    event.preventDefault(); deleteMasked(event.inputType === 'deleteContentBackward' ? 'backward' : 'forward')
  } else if (event.inputType === 'deleteByCut') {
    event.preventDefault(); void editMasked(start, end, '')
  } else if (event.inputType.startsWith('insert') && event.data !== null) {
    event.preventDefault(); void editMasked(start, end, event.data)
  }
}
const onPaste = (event: ClipboardEvent) => {
  if (!masked.value || !event.clipboardData) return
  event.preventDefault()
  const [start, end] = selection()
  void editMasked(start, end, event.clipboardData.getData('text/plain'))
}
const action = async (type: 'reveal' | 'copy') => {
  if (busy.value) return
  const current = ++generation, reference = props.modelValue, range = selection()
  error.value = ''; busy.value = true
  try {
    const result = await invoke<{ value?: string; copied?: boolean }>('secure_secret_action', { reference, action: type })
    if (current !== generation || reference !== props.modelValue) return
    if (type === 'reveal' && typeof result.value === 'string') {
      const chars = Array.from(result.value)
      savedLength.value = chars.length
      revealed.value = result.value; visible.value = true
      input.value?.focus()
      void restoreSelection([chars.slice(0, range[0]).join('').length, chars.slice(0, range[1]).join('').length, range[2]])
      hideTimer = setTimeout(hide, 30_000)
    } else if (type === 'copy' && result.copied) markCopied()
  } catch (reason) {
    if (current === generation) {
      const message = reason instanceof Error ? reason.message : String(reason)
      error.value = message.startsWith('已取消系统验证') ? '' : message
    }
  } finally { busy.value = false }
}
const markCopied = () => { copied.value = true; clearTimeout(copyTimer); copyTimer = setTimeout(() => { copied.value = false }, 2000) }
const toggleVisible = async () => {
  if (visible.value) { reset(); return }
  if (saved.value) await action('reveal')
  else visible.value = true // A new value typed by the user is already available to them.
}
const copy = async () => {
  if (saved.value) return action('copy') // Verification and clipboard write both stay native.
  try { await writeText(props.modelValue); markCopied() } catch { error.value = '无法写入剪贴板' }
}
watch([() => props.kind, () => saved.value ? props.modelValue : null], async ([kind, reference], _, onCleanup) => {
  savedLength.value = undefined
  if (!reference || kind === 'account') return

  let current = true
  onCleanup(() => { current = false })
  try {
    const command = kind === 'api' ? 'secure_api_key_length' : 'secure_site_password_length'
    const length = await invoke<number>(command, { reference })
    if (current && Number.isSafeInteger(length) && length >= 0) {
      const range = selection()
      savedLength.value = length
      void restoreSelection(range)
    }
  } catch {
    // 安全存储暂不可用时仅显示通用掩码，不读取原值。
  }
}, { immediate: true })
watch(() => props.modelValue, value => {
  if (editing.value && dirty.value && (value === draft.value || isSecretReference(value))) return
  reset(); if (!editing.value) { dirty.value = false; draft.value = '' }
})
const onWindowBlur = () => { hide(); if (!busy.value) generation++ }
const onVisibility = () => { if (document.visibilityState === 'hidden') onWindowBlur() }
onMounted(() => { window.addEventListener('blur', onWindowBlur); document.addEventListener('visibilitychange', onVisibility) })
onBeforeUnmount(() => { reset(); draft.value = ''; window.removeEventListener('blur', onWindowBlur); document.removeEventListener('visibilitychange', onVisibility) })
defineExpose({ focus: () => input.value?.focus() })
</script>
<style scoped>
.secure-secret-field { min-width: 0; width: 100%; }
.secure-secret-row { position: relative; width: 100%; }
.secure-secret-row .form-input { width: 100%; box-sizing: border-box; padding-right: 70px; }
.secret-actions { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; gap: 4px; }
.secret-actions button { display: inline-flex; align-items: center; justify-content: center; padding: 4px; border: none; border-radius: 4px; background: transparent; color: var(--text-secondary, #718096); cursor: pointer; line-height: 1; }
.secret-actions button:hover:not(:disabled) { color: var(--text-primary, #2d3748); background: var(--hover-bg, #00000006); }
.secret-actions button:disabled { opacity: .45; cursor: default; }
.secret-feedback { margin: 6px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
