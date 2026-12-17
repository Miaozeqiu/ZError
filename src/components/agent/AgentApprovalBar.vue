<template>
  <div class="approval-bar" :class="{ 'is-agreement': agreement }" role="alertdialog" :aria-label="request.title">
    <div class="approval-copy">
      <div class="approval-title">{{ request.title }}</div>
      <p v-if="request.detail" class="approval-detail">{{ request.detail }}</p>
    </div>
    <div class="approval-actions">
      <template v-if="agreement">
        <button type="button" class="approval-btn is-allow" @click="respond(true)">同意并继续</button>
        <button type="button" class="approval-btn" @click="respond(false)">取消</button>
      </template>
      <template v-else>
        <button type="button" class="approval-btn" @click="respond(false)">拒绝</button>
        <button type="button" class="approval-btn is-allow" @click="respond(true)">允许</button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { resolveAgentApproval, type AgentApprovalRequest } from '../../services/agent/agentApproval'

const props = defineProps<{ request: AgentApprovalRequest }>()
const agreement = computed(() => props.request.kind === 'agreement')
const respond = (allow: boolean) => resolveAgentApproval(props.request.sessionId, props.request.id, allow)
</script>

<style scoped>
.approval-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle, rgba(128, 128, 128, 0.28));
  border-radius: 10px;
  background: var(--bg-elevated, var(--bg-secondary, transparent));
}

.approval-copy {
  min-width: 0;
}

.approval-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.approval-detail {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  word-break: break-all;
}

.approval-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.approval-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.approval-btn:hover {
  color: var(--text-primary);
}

.approval-btn.is-allow {
  color: var(--text-primary);
  font-weight: 600;
}

.approval-bar.is-agreement {
  display: grid;
}

.is-agreement .approval-actions {
  display: grid;
  gap: 4px;
}

.is-agreement .approval-btn {
  padding: 8px 10px;
  text-align: left;
}

.is-agreement .approval-btn.is-allow,
.is-agreement .approval-btn:hover,
.is-agreement .approval-btn:focus-visible {
  background: var(--bg-secondary, rgba(128, 128, 128, 0.12));
}
</style>
