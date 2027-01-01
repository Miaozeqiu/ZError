<template>
  <div class="approval-bar" role="alertdialog" :aria-label="request.title" :aria-describedby="request.detail ? detailId : undefined">
    <span class="approval-icon" aria-hidden="true">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
        <path fill-rule="evenodd" d="M11.2 1.9a2 2 0 0 1 1.6 0l7 3.1A2 2 0 0 1 21 6.8V11c0 5.1-3.6 9.1-8.2 11.1a2 2 0 0 1-1.6 0C6.6 20.1 3 16.1 3 11V6.8A2 2 0 0 1 4.2 5ZM11 7.5a1 1 0 0 1 2 0V12a1 1 0 0 1-2 0ZM12 17a1.25 1.25 0 1 0 0-2.5A1.25 1.25 0 0 0 12 17Z"/>
      </svg>
    </span>
    <div class="approval-copy">
      <div class="approval-title">{{ request.title }}</div>
      <p v-if="request.detail" :id="detailId" class="approval-detail">{{ request.detail }}</p>
    </div>
    <div class="approval-actions">
      <button v-if="request.kind === 'question_server' && request.serverAction" type="button"
        class="approval-btn remember-action" @click="respond('always')">总是允许此操作</button>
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
import { computed, useId } from 'vue'
import { resolveAgentApproval, type AgentApprovalRequest } from '../../services/agent/agentApproval'

const props = defineProps<{ request: AgentApprovalRequest }>()
const detailId = useId()
const agreement = computed(() => props.request.kind === 'agreement')
const respond = (decision: boolean | 'always') => resolveAgentApproval(props.request.sessionId, props.request.id, decision)
</script>

<style scoped>
.approval-bar {
  container-type: inline-size;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px 12px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 9%, transparent);
  border-radius: 16px;
  background: var(--bg-secondary);
  box-shadow: 0 2px 8px rgb(0 0 0 / 5%);
  color: var(--text-primary);
}

.approval-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 11px;
  color: #e69816;
  background: color-mix(in srgb, currentColor 13%, transparent);
}

.approval-copy {
  min-width: 0;
  overflow-wrap: anywhere;
  max-height: min(25vh, 160px);
  overflow-y: auto;
  scrollbar-width: thin;
}

.approval-title {
  font-size: 14px;
  line-height: 1.45;
  font-weight: 550;
}

.approval-detail {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.55;
  font-weight: 400;
  color: color-mix(in srgb, var(--text-secondary) 70%, var(--text-primary));
  white-space: pre-wrap;
}

.approval-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.approval-btn {
  border: 0;
  border-radius: 999px;
  min-height: 32px;
  padding: 6px 15px;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
}

.approval-btn.remember-action {
  padding-inline: 8px;
  background: transparent;
  color: color-mix(in srgb, var(--text-secondary) 70%, var(--text-primary));
}

.approval-btn.remember-action:hover {
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
  color: var(--text-primary);
}

.approval-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}

.approval-btn.is-allow {
  background: var(--text-primary);
  color: var(--bg-secondary);
}

.approval-btn.is-allow:hover {
  background: color-mix(in srgb, var(--text-primary) 85%, var(--bg-secondary));
}

.approval-btn:focus-visible {
  outline: 2px solid var(--text-secondary);
  outline-offset: 2px;
}

@container (max-width: 560px) {
  .approval-icon { align-self: start; }
  .approval-copy { grid-column: 2 / -1; }
  .approval-actions { grid-column: 1 / -1; }
}
</style>
