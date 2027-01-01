<template>
  <div v-if="visible" class="agent-thinking" role="status" :aria-label="label">
    <span v-for="(letter, i) in label" :key="i" aria-hidden="true">{{ letter }}</span>
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, ref } from 'vue'

const label = '正在思考'
const visible = ref(false)
// 快速响应不插入占位行，避免工具轮换时推着整个对话上下跳。
const timer = window.setTimeout(() => { visible.value = true }, 180)
onUnmounted(() => window.clearTimeout(timer))
</script>

<style scoped>
.agent-thinking {
  display: inline-flex;
  align-self: flex-start;
  color: var(--assistant-meta-color);
  font-size: 14px;
  line-height: 22px;
  -webkit-user-select: none;
  user-select: none;
}

/* 只改变四个字的亮度，长对话和工具内容不参与重绘。 */
@media (forced-colors: none) {
  :where(html[data-motion="on"]) {
    .agent-thinking {
      color: var(--text-primary);
      transition: opacity 140ms var(--disclosure-feedback);
    }
    @starting-style {
      .agent-thinking { opacity: 0; }
    }
    .agent-thinking span {
      opacity: 0.62;
      animation: thinking-highlight 1.4s linear infinite;
    }
    .agent-thinking span:nth-child(2) { animation-delay: 140ms; }
    .agent-thinking span:nth-child(3) { animation-delay: 280ms; }
    .agent-thinking span:nth-child(4) { animation-delay: 420ms; }
  }
}

@keyframes thinking-highlight {
  0%, 60%, 100% { opacity: 0.62; }
  30% { opacity: 1; }
}
</style>
