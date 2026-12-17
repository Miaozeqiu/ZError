<template>
  <section class="settings-group" aria-labelledby="agent-import-heading">
    <h2 id="agent-import-heading" class="settings-group-heading">题库导入设置</h2>
    <div class="setting-item">
      <div class="setting-info">
        <label class="setting-title" for="agent-import-template-mode">保存导入算法模板</label>
        <p class="setting-description">成功导入后，保留解析算法以便下次复用。</p>
      </div>
      <SettingsSelect id="agent-import-template-mode" class="setting-control import-mode-select" label="导入模板保存方式"
        :model-value="importTemplateSettings.saveMode" :options="modes" @update:model-value="changeMode" />
    </div>
    <div class="setting-item">
      <div class="setting-info">
        <span class="setting-title">导入算法</span>
        <p class="setting-description">预览和编辑已保存的题库导入模板。</p>
      </div>
      <button type="button" class="setting-control settings-action template-manage" @click="emit('manage')">
        <span>{{ importTemplateSettings.templates.length }} 个模板</span>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
    </div>
    <p v-if="error" class="import-error" role="alert">{{ error }}</p>
  </section>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import SettingsSelect from '../../components/ui/SettingsSelect.vue'
import { importTemplateSettings, setImportTemplateSaveMode } from '../../services/agent/importTemplates'
import type { ImportTemplateSaveMode } from '../../services/agent/importTemplateTypes'
const emit = defineEmits<{ manage: [] }>()
const modes = [{ value: 'ask', label: '每次询问' }, { value: 'auto', label: '自动保存' }, { value: 'never', label: '不保存' }]
const error = ref('')
async function changeMode(value: string) {
  error.value = ''
  try { await setImportTemplateSaveMode(value as ImportTemplateSaveMode) }
  catch { error.value = '未能保存模板设置，请重试。' }
}
</script>
<style scoped>
.import-mode-select { inline-size: 112px; }
.import-error { margin: 0 0 12px; color: #c2410c; font-size: 12px; }
</style>
