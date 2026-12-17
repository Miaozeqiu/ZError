<template>
  <Teleport to="body">
    <dialog ref="dialog" class="dialog-panel voice-download-panel" :aria-labelledby="titleId" @cancel.prevent="emit('background')">
      <div class="dialog-header">
        <h3 :id="titleId" class="dialog-title">语音模型</h3>
      </div>
      <div class="dialog-body">
        <div class="voice-download-status">
          <span role="status">{{ installing ? '正在安装' : '正在下载' }}</span>
          <span>{{ percent }}%</span>
        </div>
        <div class="voice-download-track" role="progressbar" aria-label="语音模型下载进度" :aria-valuenow="percent">
          <div class="voice-download-fill" :style="{ width: `${percent}%` }" />
        </div>
        <p class="voice-download-detail">{{ downloaded }} / {{ total }} MiB</p>
      </div>
      <div class="voice-download-footer">
        <button class="account-dialog-cancel" type="button" @click="emit('background')">后台下载</button>
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'

const props = defineProps<{ progress: { received: number; total: number } }>()
const emit = defineEmits<{ background: [] }>()
const dialog = ref<HTMLDialogElement>()
const titleId = useId()

const percent = computed(() => Math.min(100, Math.floor(props.progress.received * 100 / props.progress.total)))
const installing = computed(() => percent.value === 100)
const formatMiB = (bytes: number) => (bytes / 1024 ** 2).toFixed(1)
const downloaded = computed(() => formatMiB(props.progress.received))
const total = computed(() => formatMiB(props.progress.total))

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
.voice-download-panel {
  width: min(400px, calc(100vw - 32px));
  margin: auto;
  padding: 0;
  color: var(--text-primary);
}

.voice-download-panel::backdrop {
  background: rgb(0 0 0 / 25%);
  backdrop-filter: blur(6px);
}

.voice-download-status,
.voice-download-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.voice-download-status,
.voice-download-detail {
  font-size: 13px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.voice-download-track {
  margin-top: 10px;
  height: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
  overflow: hidden;
}

.voice-download-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--color-primary);
}

.voice-download-detail {
  margin: 8px 0 0;
}

.voice-download-footer {
  justify-content: flex-end;
  padding: 0 24px 20px;
}
</style>
