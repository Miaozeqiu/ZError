<template>
  <div class="study-body">
    <div v-if="failed" class="load-error" role="alert">
      <span>课程内容暂时无法显示</span>
      <button type="button" @click="failed = false">重新加载</button>
    </div>
    <slot v-else />
  </div>
</template>

<script setup lang="ts">
import { onErrorCaptured, ref } from 'vue'

const failed = ref(false)

onErrorCaptured((error, _instance, info) => {
  // In production Vue passes error-reference URLs for setup (0) and render (1).
  if (info !== 'setup function' && info !== 'render function' && !/#runtime-[01]$/.test(info)) return
  console.error('[Study] 课程内容渲染失败', error)
  failed.value = true
  return false
})
</script>

<style scoped>
.study-body {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.load-error {
  margin: auto;
  display: grid;
  justify-items: center;
  gap: 14px;
  color: var(--text-secondary);
  font-size: 14px;
}

button {
  padding: 7px 14px;
  border: none;
  border-radius: 7px;
  background: var(--nav-item-bg-active);
  color: var(--text-primary);
  cursor: pointer;
}

button:hover { background: var(--hover-bg); }
</style>
