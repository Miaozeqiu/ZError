<template>
  <Teleport to="body">
    <dialog ref="dialog" class="dialog-panel custom-prompt-panel" aria-labelledby="custom-prompt-title"
      @cancel.prevent="close" @click="onBackdropClick">
      <form @submit.prevent="savePrompt">
        <div class="dialog-header">
          <h3 id="custom-prompt-title" class="dialog-title">自定义提示词</h3>
        </div>
        <div class="dialog-body">
          <p id="custom-prompt-description" class="prompt-description">用于题库服务的 AI 答题、图片识题和多模型总结。与系统默认提示词冲突时，优先使用此处的要求。</p>
          <label class="form-label" for="question-custom-prompt">提示词内容</label>
          <textarea id="question-custom-prompt" ref="editor" v-model="draft" class="form-input prompt-editor"
            aria-describedby="custom-prompt-description custom-prompt-hint" :disabled="loading || saving"
            placeholder="例如：按大学物理课程的符号约定解题，计算结果保留三位有效数字。" />
          <p id="custom-prompt-hint" class="prompt-hint">保存后从下一次模型请求起生效，清空并保存即可恢复默认。</p>
          <p v-if="error" role="alert" class="prompt-error">{{ error }}</p>
        </div>
        <div class="prompt-footer">
          <button class="account-dialog-cancel" type="button" :disabled="loading || saving" @click="draft = ''">清空</button>
          <div class="prompt-actions">
            <button class="account-dialog-cancel" type="button" :disabled="saving" @click="close">取消</button>
            <button class="btn-confirm" type="submit" :disabled="loading || saving">{{ saving ? '保存中…' : '保存' }}</button>
          </div>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { settingsManager } from '../../services/app/settings'

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const editor = ref<HTMLTextAreaElement>()
const draft = ref('')
const error = ref('')
const loading = ref(true)
const saving = ref(false)
let disposed = false
const close = () => { if (!saving.value) emit('close') }
const onBackdropClick = (event: MouseEvent) => {
  if (event.target !== dialog.value) return
  const bounds = dialog.value.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close()
}
const savePrompt = async () => {
  if (loading.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const prompt = draft.value.trim()
    await settingsManager.commit(settings => { settings.questionCustomPrompt = prompt })
    emit('close')
  } catch {
    error.value = '保存失败，请重试。'
  } finally { saving.value = false }
}
onMounted(async () => {
  dialog.value?.showModal()
  await settingsManager.ready
  if (disposed) return
  const prompt = settingsManager.get('questionCustomPrompt')
  draft.value = typeof prompt === 'string' ? prompt : ''
  loading.value = false
  await nextTick()
  editor.value?.focus()
})
onBeforeUnmount(() => { disposed = true; dialog.value?.close() })
</script>

<style scoped>
.custom-prompt-panel { padding: 0; margin: auto; color: var(--text-primary); width: min(640px, calc(100vw - 32px)); max-width: 640px; max-height: calc(100dvh - 32px); }
.custom-prompt-panel::backdrop { background: rgb(0 0 0 / 25%); backdrop-filter: blur(6px); }
.custom-prompt-panel form { display: flex; flex-direction: column; max-height: calc(100dvh - 32px); }
.dialog-header { flex: none; }
.dialog-body { min-height: 0; }
.prompt-description, .prompt-hint { margin: 0 0 16px; color: var(--text-secondary); font-size: 13px; line-height: 1.7; }
.prompt-editor { display: block; width: 100%; min-height: 220px; max-height: 45dvh; resize: vertical; box-sizing: border-box; line-height: 1.7; font: inherit; }
.prompt-hint { margin: 12px 0 0; font-size: 12px; }
.prompt-error { margin: 12px 0 0; color: var(--color-error); font-size: 13px; }
.prompt-footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 0 24px 20px; flex: none; }
.prompt-actions { display: flex; gap: 12px; }
button:disabled { opacity: .5; cursor: not-allowed; }
</style>
