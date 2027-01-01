<template>
  <div v-if="visible" class="dialog-overlay" @click="handleOverlayClick">
    <div class="dialog-panel delete-confirm-panel" @click.stop>
      <div class="dialog-header dialog-header--centered">
        <h3 class="dialog-title">确认批量删除</h3>
        <DialogCloseButton @click="$emit('cancel')" />
      </div>

      <div class="dialog-body">
        <div class="confirm-content">
          <div class="warning-icon">⚠️</div>
          <div class="message">
            <p>确定要删除选中的 <strong>{{ count }}</strong> 个题目吗？</p>
            <p class="sub-message">此操作不可撤销</p>
          </div>
        </div>
      </div>
      <footer class="dialog-actions">
        <button type="button" class="account-dialog-cancel" @click="$emit('cancel')">取消</button>
        <button class="btn-danger-confirm" type="button" :disabled="loading" @click="$emit('confirm')">
          {{ loading ? '删除中...' : '删除' }}
        </button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import DialogCloseButton from '../../components/ui/DialogCloseButton.vue'
interface Props {
  visible: boolean;
  count: number;
  loading?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false
});

const emit = defineEmits<{
  'confirm': [];
  'cancel': [];
}>();

const handleOverlayClick = () => {
  if (props.loading) return;

  setTimeout(() => {
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;
    const activeElement = document.activeElement;
    if (activeElement && activeElement.tagName === 'INPUT') return;
    emit('cancel');
  }, 0);
};
</script>

<style>
@import '../../styles/dialog.css';
</style>

<style scoped>
.delete-confirm-panel {
  max-width: 420px;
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

.btn-danger-confirm:hover:not(:disabled) {
  opacity: 0.85;
}

.btn-danger-confirm:disabled {
  opacity: 0.6;
  cursor: not-allowed;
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
