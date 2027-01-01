<template>
  <section class="settings-group" aria-labelledby="agent-permissions-heading">
    <h2 id="agent-permissions-heading" class="settings-group-heading">行为与权限</h2>
    <div class="setting-item">
      <div class="setting-info">
        <label class="setting-title" for="agent-permission-mode">网页操作</label>
        <p class="setting-description">严格模式会限制在作业页直接点击和填写。</p>
      </div>
      <div class="setting-control permission-select">
        <SettingsSelect id="agent-permission-mode" label="网页操作" :model-value="agentPolicyState.permissionMode" :options="[{ value: 'explore', label: '常规' }, { value: 'strict', label: '严格' }]" @update:model-value="setAgentPolicy({ permissionMode: $event as PermissionMode })" />
      </div>
    </div>
    <div class="setting-item">
      <div class="setting-info">
        <label class="setting-title" for="agent-skill-permission">修改 Skill</label>
        <p class="setting-description">决定 Agent 能否保存和修改技能文件。</p>
      </div>
      <div class="setting-control permission-select">
        <SettingsSelect id="agent-skill-permission" label="修改 Skill" :model-value="agentPolicyState.writeSkills" :options="[{ value: 'ask', label: '先确认' }, { value: 'allow', label: '允许' }, { value: 'deny', label: '禁止' }]" @update:model-value="setAgentPolicy({ writeSkills: $event as ConfirmPolicy })" />
      </div>
    </div>
    <div class="setting-item">
      <div class="setting-info">
        <label class="setting-title" for="agent-submit-permission">提交作业</label>
        <p class="setting-description">决定提交前是否需要你的确认。</p>
      </div>
      <div class="setting-control permission-select">
        <SettingsSelect id="agent-submit-permission" label="提交作业" :model-value="agentPolicyState.submit" :options="[{ value: 'ask', label: '先确认' }, { value: 'allow', label: '允许' }]" @update:model-value="setAgentPolicy({ submit: $event as SubmitPolicy })" />
      </div>
    </div>
    <template v-for="permission in serverPermissions" :key="permission.key">
      <div v-if="agentPolicyState[permission.key]" class="setting-item">
        <div class="setting-info">
          <span class="setting-title">{{ permission.label }}</span>
          <p class="setting-description">已在本机的所有对话中允许此操作。</p>
        </div>
        <div class="setting-control">
          <button type="button" class="server-revoke" :aria-label="'撤销' + permission.label + '授权'"
            @click="setAgentPolicy({ [permission.key]: false })">撤销授权</button>
        </div>
      </div>
    </template>
    <div class="setting-item">
      <div class="setting-info">
        <span id="agent-campus-upload-label" class="setting-title">上传到校园题库</span>
        <p id="agent-campus-upload-help" class="setting-description">允许 Agent 按你的要求向指定试卷上传题目。新建试卷还需开启修改权限。</p>
      </div>
      <div class="setting-control">
        <Toggle role="switch" aria-labelledby="agent-campus-upload-label" aria-describedby="agent-campus-upload-help"
          :model-value="agentPolicyState.campusUpload" @update:model-value="setAgentPolicy({ campusUpload: $event })" />
      </div>
    </div>
    <div class="setting-item">
      <div class="setting-info">
        <span id="agent-campus-edit-label" class="setting-title">校验并修改校园题库</span>
        <p id="agent-campus-edit-help" class="setting-description">允许 Agent 核对后更正已有题目，并创建或管理课程与试卷。查看和查重始终可用。</p>
      </div>
      <div class="setting-control">
        <Toggle role="switch" aria-labelledby="agent-campus-edit-label" aria-describedby="agent-campus-edit-help"
          :model-value="agentPolicyState.campusEdit" @update:model-value="setAgentPolicy({ campusEdit: $event })" />
      </div>
    </div>
  </section>

  <AgentImportSettings @manage="emit('manage-import-templates')" />

  <section class="settings-group" aria-labelledby="agent-rules-heading">
    <h2 id="agent-rules-heading" class="settings-group-heading">附加提示词</h2>
    <div class="setting-item prompt-editor">
      <p id="agent-rules-description" class="setting-description">追加到内置系统提示词，对所有任务生效。</p>
      <textarea
        id="agent-rule-text"
        ref="promptInput"
        class="form-input profile-overlay"
        aria-labelledby="agent-rules-heading"
        aria-describedby="agent-rules-description"
        rows="2"
        :value="activeProfile.systemOverlay"
        placeholder="例如：回答简洁；执行任务前先检查现有状态。"
        @input="resizePrompt"
        @change="savePrompt(($event.target as HTMLTextAreaElement).value)"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import AgentImportSettings from './AgentImportSettings.vue'
import SettingsSelect from '../../components/ui/SettingsSelect.vue'
import Toggle from '../../components/ui/Toggle.vue'
import {
  agentPolicyState, setAgentPolicy, type PermissionMode, type ConfirmPolicy, type SubmitPolicy,
} from '../../services/agent/agentPolicy'
import { getActiveAgentProfile, saveAgentProfile } from '../../services/agent/agentProfiles'

const emit = defineEmits<{ 'manage-import-templates': [] }>()

const activeProfile = computed(() => getActiveAgentProfile())
const serverPermissions = [
  { key: 'alwaysStartQuestionServer', label: '启动本机题库服务' },
  { key: 'alwaysStopQuestionServer', label: '停止本机题库服务' },
] as const
const promptInput = ref<HTMLTextAreaElement | null>(null)
let promptResizeObserver: ResizeObserver | undefined

const resizePrompt = () => {
  const input = promptInput.value
  if (!input) return

  input.style.height = 'auto'
  const borderHeight = input.offsetHeight - input.clientHeight
  input.style.height = `${Math.max(input.offsetHeight, input.scrollHeight + borderHeight)}px`
}

watch(() => activeProfile.value.systemOverlay, resizePrompt, { flush: 'post' })
onMounted(() => {
  resizePrompt()
  if (!promptInput.value || typeof ResizeObserver === 'undefined') return
  let width = promptInput.value.clientWidth
  promptResizeObserver = new ResizeObserver(() => {
    const nextWidth = promptInput.value?.clientWidth
    if (nextWidth === undefined || nextWidth === width) return
    width = nextWidth
    resizePrompt()
  })
  promptResizeObserver.observe(promptInput.value)
})
onUnmounted(() => promptResizeObserver?.disconnect())

const savePrompt = (systemOverlay: string) => {
  saveAgentProfile({ ...activeProfile.value, systemOverlay })
}
</script>

<style scoped>
.permission-select { inline-size: 112px; }
.server-revoke { border: 0; border-radius: 999px; padding: 6px 14px; font-size: 13px; cursor: pointer; color: var(--text-primary); background: color-mix(in srgb, currentColor 6%, transparent); }
.server-revoke:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.prompt-editor > * { grid-column: 1 / -1; }
.prompt-editor .setting-description { margin: 0; }
.profile-overlay { resize: none; overflow: hidden; overflow-wrap: anywhere; line-height: 1.65; }
</style>
