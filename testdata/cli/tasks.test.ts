import { describe, expect, it, vi } from 'vitest'
import type { AgentChatMessage, AgentChatSession } from '../../src/services/agent/chatTypes'
import { taskSnapshot } from '../../src/services/cli/tasks'
import { pendingAgentApproval, requestAgentApproval, resolveAgentApproval } from '../../src/services/agent/agentApproval'
const state = vi.hoisted(() => ({ current: undefined as AgentChatSession | undefined, stop: vi.fn() }))
vi.mock('../../src/services/agent/chatStore', () => ({ chatStoreReady: Promise.resolve(), liveSession: () => state.current, stopChat: state.stop }))
import { agentHandlers } from '../../src/services/cli/handlers/agent'
const context = { assertActive: async () => {} }
const message = (id: string, status: AgentChatMessage['status']): AgentChatMessage => ({ id, status, role: 'assistant', content: id, steps: [] })
const session = (...messages: AgentChatMessage[]): AgentChatSession => ({ id: 'session', title: 'task', messages, createdAt: 1, updatedAt: 1, todos: [] })
describe('task identity across consecutive messages', () => {
  it.each([
    [true, false, 'declared'], [false, true, 'target'], [true, true, 'both'],
  ] as const)('reports declared=%s and target=%s only on the running task, without making the click confirmable', async (declared, target, trigger) => {
    state.current = session(message('a', 'done'), message('b', 'streaming'))
    const wait = requestAgentApproval({ sessionId: 'session', kind: 'submit', title: 'private target',
      detail: 'private page', submissionEvidence: { declared, target } })
    const approvalId = pendingAgentApproval('session')!.id
    try {
      const status = await agentHandlers['agent.status']({ id: 'session', messageId: 'b' })
      expect(status).toMatchObject({ awaitingApproval: true, approvalKind: 'submit', submissionTrigger: trigger })
      expect(status).not.toHaveProperty('submission')
      expect(JSON.stringify(status)).not.toContain('private')
      const past = await agentHandlers['agent.status']({ id: 'session', messageId: 'a' })
      expect(past).not.toHaveProperty('submissionTrigger')
      expect(past).not.toHaveProperty('approvalKind')
      await expect(agentHandlers['agent.confirm_submission']({ id: 'session', messageId: 'b', approvalId, confirm: true }, context))
        .rejects.toThrow('没有匹配')
    } finally { resolveAgentApproval('session', approvalId, false) }
    await expect(wait).resolves.toBe(false)
  })

  it('confirms only one matching website submission on the running message', async () => {
    state.current = session(message('a', 'done'), message('b', 'streaming'))
    const request = { sessionId: 'session', kind: 'submit' as const, title: '提交练习' }
    const wait = requestAgentApproval({ ...request, websiteSubmission: true })
    const confirm = agentHandlers['agent.confirm_submission']
    const input = { id: 'session', messageId: 'b', approvalId: pendingAgentApproval('session')!.id, confirm: true } as const
    await expect(confirm({ ...input, messageId: 'a' }, context)).rejects.toThrow('没有匹配')
    await expect(confirm({ ...input, approvalId: 'stale' }, context)).rejects.toThrow('没有匹配')
    await expect(confirm(input, context)).resolves.toMatchObject({ confirmed: true })
    await expect(wait).resolves.toBe(true)
    await expect(confirm(input, context)).rejects.toThrow('没有匹配')
    const terms = requestAgentApproval({ ...request, title: '同意协议' })
    const approvalId = pendingAgentApproval('session')!.id
    await expect(confirm({ ...input, approvalId }, context)).rejects.toThrow('没有匹配')
    resolveAgentApproval('session', approvalId, false)
    await expect(terms).resolves.toBe(false)
  })
  it('returns completed A while B is running in the same conversation', () => {
    const current = session(message('a', 'done'), message('b', 'streaming'))
    expect(taskSnapshot(current, 'a', true)).toMatchObject({ messageId: 'a', busy: false, status: 'done', messages: [{ id: 'a' }] })
    expect(taskSnapshot(current, 'b')).toMatchObject({ messageId: 'b', busy: true })
  })
  it('does not let a later success mask an earlier failure or stop', () => {
    for (const status of ['failed', 'stopped'] as const) expect(taskSnapshot(session(message('a', status), message('b', 'done')), 'a')).toMatchObject({ status, busy: false })
  })
  it('does not fall back when the requested message has been removed', () => {
    expect(() => taskSnapshot(session(message('b', 'done')), 'a')).toThrow('指定的任务消息不存在')
  })
  it('does not stop B when a stop for completed A arrives late', async () => {
    state.stop.mockClear(); state.current = session(message('a', 'done'), message('b', 'streaming'))
    await agentHandlers['agent.stop']({ id: 'session', messageId: 'a' }, context)
    expect(state.stop).not.toHaveBeenCalled()
    await agentHandlers['agent.stop']({ id: 'session', messageId: 'b' }, context)
    expect(state.stop).toHaveBeenCalledWith('session')
  })
  it('treats blocked/incomplete outcomes as distinct terminal results', () => {
    const a = message('a', 'done'); a.taskOutcome = 'blocked'
    expect(taskSnapshot(session(a), 'a').status).toBe('blocked')
    a.taskOutcome = 'incomplete'
    expect(taskSnapshot(session(a), 'a').status).toBe('incomplete')
  })
})
