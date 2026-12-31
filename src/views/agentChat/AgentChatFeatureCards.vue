<template>
  <div class="feature-panel">
    <div class="feature-kicker">
      <img class="feature-mascot" :src="mascotUrl" alt="" width="44" height="44" />
      我可以帮你
    </div>
    <div class="feature-grid">
      <button v-for="item in shortcuts" :key="item.kind" class="feature-card" type="button" @click="item.run">
        <AgentFeaturePreview :kind="item.kind" />
        <span class="feature-title">{{ item.title }}</span>
        <span class="feature-desc">{{ item.description }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import AgentFeaturePreview from './AgentFeaturePreview.vue'
import mascotUrl from '../../assets/agent-welcome-mascot.png'

const emit = defineEmits<{
  course: []
  import: []
  organize: []
  explain: []
  quiz: []
  graph: []
}>()

const shortcuts = [
  { kind: 'course', title: '完成网课', description: '输入平台和课程名称', run: () => emit('course') },
  { kind: 'import', title: '导入文件', description: '识别题目并写入题库', run: () => emit('import') },
  { kind: 'organize', title: '整理文件夹', description: '归类、移动和重命名', run: () => emit('organize') },
  { kind: 'explain', title: '讲解题目', description: '粘贴或描述一道题', run: () => emit('explain') },
  { kind: 'quiz', title: '出题练习', description: '从题库出题，记录掌握情况', run: () => emit('quiz') },
  { kind: 'graph', title: '知识图谱', description: '梳理知识点之间的联系', run: () => emit('graph') },
] as const

</script>

<style scoped>
.feature-panel {
  container-type: inline-size;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 18px;
  min-height: max-content;
  box-sizing: border-box;
}

.feature-kicker {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary);
}

.feature-mascot {
  flex: none;
  border-radius: 50%;
}


.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px 18px;
}

.feature-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 0;
  border: none;
  border-radius: 15px;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1.4;
  text-align: center;
  cursor: pointer;
}

.feature-card:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 4px;
}

.feature-title {
  margin-top: 10px;
  font-size: 14px;
  font-weight: 550;
  color: var(--text-primary);
}

.feature-desc {
  margin-top: 3px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 400;
}

@media (max-height: 660px) {
  .feature-panel {
    --chat-max-width: 96vh;
    gap: 10px;
  }

  .feature-grid { gap: 10px 14px; }
  .feature-title { margin-top: 6px; }
  .feature-mascot { width: 36px; height: 36px; }
}

@container (max-width: 484px) {
  .feature-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .feature-card {
    display: grid;
    grid-template-columns: min(36%, 96px) 1fr;
    column-gap: 12px;
    text-align: left;
  }

  .feature-card .feature-preview { grid-row: 1 / 3; border-radius: 9px; }
  .feature-title { align-self: end; margin-top: 0; }
  .feature-desc { align-self: start; }
}

</style>
