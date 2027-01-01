<template>
  <div
    class="dialog-panel model-config-panel"
    :class="{ 'model-config-panel--compact': compact }"
    role="dialog" aria-modal="true" :aria-labelledby="`${formId}-title`" @click.stop
  >
    <div class="dialog-header">
      <h3 :id="`${formId}-title`" class="dialog-title">{{ title }}</h3>
      <DialogCloseButton @click="$emit('close')" />
    </div>
    <slot />
    <div class="model-config-footer">
      <slot name="actions" />
      <div class="account-dialog-footer">
        <button class="account-dialog-cancel" type="button" @click="$emit('close')">取消</button>
        <button class="btn-confirm" type="submit" :form="formId" :disabled="!valid">
          {{ editing ? '保存' : '添加' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import DialogCloseButton from '../../../components/ui/DialogCloseButton.vue'

defineProps<{
  formId: string
  title: string
  compact: boolean
  editing: boolean
  valid: boolean
}>()
defineEmits<{ close: [] }>()
</script>
