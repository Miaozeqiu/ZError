<template>
  <div
    class="dialog-panel model-config-panel"
    :class="{ 'model-config-panel--compact': compact }"
    role="dialog" aria-modal="true" :aria-labelledby="`${formId}-title`" @click.stop
  >
    <div class="dialog-header">
      <h3 :id="`${formId}-title`" class="dialog-title">{{ title }}</h3>
      <button class="dialog-close" type="button" aria-label="关闭" title="关闭" @click="$emit('close')">
        <Icon icon="lucide:x" width="18" height="18" aria-hidden="true" />
      </button>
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
import { Icon } from '@iconify/vue/offline'
import '../../../utils/ui/agentIcons'

defineProps<{
  formId: string
  title: string
  compact: boolean
  editing: boolean
  valid: boolean
}>()
defineEmits<{ close: [] }>()
</script>
