<template>
  <div v-if="visible" class="dialog-overlay" @click="handleOverlayClick">
    <div class="dialog-panel delete-confirm-panel" @click.stop>
      <div class="dialog-header dialog-header--centered">
        <h3 class="dialog-title">确认删除平台</h3>
        <DialogCloseButton @click="$emit('cancel')" />
      </div>

      <div class="dialog-body">
        <div class="confirm-content">
          <div class="warning-icon">⚠️</div>
          <div class="message">
            <p>确定要删除平台 <strong>"{{ platformName }}"</strong> 吗？</p>
            <p class="sub-message">此操作将同时删除该平台下的所有模型配置，且不可撤销</p>
          </div>
        </div>
      </div>
      <footer class="dialog-actions">
        <button type="button" class="account-dialog-cancel" @click="$emit('cancel')">取消</button>
        <button class="btn-danger-confirm" type="button" @click="$emit('confirm')">删除</button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import DialogCloseButton from '../../../components/ui/DialogCloseButton.vue'
interface Props {
  visible: boolean;
  platformName: string;
}

defineProps<Props>();

const emit = defineEmits<{
  'confirm': [];
  'cancel': [];
}>();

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
    
    emit('cancel')
  }, 0)
};
</script>

<style>
@import '../../../styles/dialog.css';
</style>

<style scoped>
.dialog-overlay {
  background: var(--platform-config-overlay-bg);
  z-index: 2000;
}

.delete-confirm-panel {
  max-width: 460px;
  display: flex;
  flex-direction: column;
}

.btn-danger-confirm {
  background: var(--dialog-button-danger-bg);
  border: none;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  color: var(--dialog-button-danger-text);
  padding: 6px 14px;
  border-radius: 999px;
  transition: opacity 0.15s ease;
  flex-shrink: 0;
}

.btn-danger-confirm:hover {
  opacity: 0.85;
}

.confirm-content {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.warning-icon {
  font-size: 22px;
  flex-shrink: 0;
  line-height: 1.4;
}

.message p {
  margin: 0 0 4px 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--platform-config-dialog-title-text);
}

.sub-message {
  font-size: 12px !important;
  color: var(--text-secondary) !important;
  margin: 0 !important;
}
</style>
