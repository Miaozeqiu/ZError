// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import {
  cancelApprovalsForSession, pendingAgentApproval, requestAgentApproval, resolveAgentApproval,
  type AgentApprovalKind,
} from '../../src/services/agent/agentApproval'
import AgentApprovalBar from '../../src/components/agent/AgentApprovalBar.vue'

const ask = (sessionId: string, title: string, signal?: AbortSignal, kind: AgentApprovalKind = 'write_skill') =>
  requestAgentApproval({ sessionId, title, detail: '目标文件', signal, kind })

afterEach(() => {
  cancelApprovalsForSession('a')
  cancelApprovalsForSession('b')
  vi.useRealTimers()
})

describe('按对话确认 Agent 操作', () => {
  it.each(['write_skill', 'submit'] as const)('%s 只能显式允许，等待不会自动放行', async kind => {
    vi.useFakeTimers()
    const completed = vi.fn()
    const result = ask('a', '确认操作', undefined, kind)
    void result.then(completed)
    const request = pendingAgentApproval('a')!
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(completed).not.toHaveBeenCalled()
    expect(pendingAgentApproval('a')).toBe(request)
    resolveAgentApproval('a', request.id, true)
    await expect(result).resolves.toBe(true)
    expect(pendingAgentApproval('a')).toBeUndefined()
  })

  it('同时请求按会话和操作隔离，错会话或重复点击不能批准另一项', async () => {
    vi.useFakeTimers()
    const first = ask('a', '第一项')
    const second = ask('a', '第二项')
    const other = ask('b', '其他对话')
    const a = pendingAgentApproval('a')!
    const b = pendingAgentApproval('b')!
    expect(a.title).toBe('第一项')
    expect(a.id).not.toBe(b.id)
    resolveAgentApproval('b', a.id, true)
    expect(pendingAgentApproval('b')).toBe(b)
    resolveAgentApproval('a', a.id, false)
    await expect(first).resolves.toBe(false)
    resolveAgentApproval('a', a.id, true)
    const next = pendingAgentApproval('a')!
    expect(next.title).toBe('第二项')
    expect(next.id).not.toBe(a.id)
    resolveAgentApproval('a', next.id, true)
    await expect(second).resolves.toBe(true)
    resolveAgentApproval('b', b.id, false)
    await expect(other).resolves.toBe(false)
  })

  it('中止单项不影响前后请求，停止会话清空剩余请求', async () => {
    const control = new AbortController()
    const first = ask('a', '正在确认')
    const aborted = ask('a', '排队中止', control.signal)
    const last = ask('a', '最后一项')
    const other = ask('b', '其他对话')
    control.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ask('a', '已取消', control.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(pendingAgentApproval('a')?.title).toBe('正在确认')
    cancelApprovalsForSession('a')
    await expect(Promise.all([first, last])).resolves.toEqual([false, false])
    expect(pendingAgentApproval('a')).toBeUndefined()
    expect(pendingAgentApproval('b')?.title).toBe('其他对话')
    cancelApprovalsForSession('b')
    await expect(other).resolves.toBe(false)
  })

  it('切换对话保留各自的确认框，中止当前项自动显示下一项', async () => {
    const active = ref('a')
    const control = new AbortController()
    const first = ask('a', '对话 A', control.signal)
    const second = ask('a', '下一项')
    const other = ask('b', '对话 B')
    const app = createApp(() => {
      const request = pendingAgentApproval(active.value)
      return request ? h(AgentApprovalBar, { key: request.id, request }) : null
    })
    const root = document.createElement('div')
    app.mount(root)
    try {
      expect(root.textContent).toContain('对话 A')
      expect(root.querySelector('.is-allow')?.textContent).toBe('允许')
      active.value = 'b'
      await nextTick()
      expect(root.textContent).toContain('对话 B')
      root.querySelector<HTMLButtonElement>('.is-allow')!.click()
      await expect(other).resolves.toBe(true)
      expect(root.textContent).toBe('')
      active.value = 'a'
      await nextTick()
      expect(root.textContent).toContain('对话 A')
      control.abort()
      await expect(first).rejects.toMatchObject({ name: 'AbortError' })
      expect(root.textContent).toContain('下一项')
      root.querySelector<HTMLButtonElement>('.approval-btn')!.click()
      await expect(second).resolves.toBe(false)
      expect(root.textContent).toBe('')
    } finally { app.unmount() }
  })

  it.each([true, false])('登录协议卡直接提供同意和取消（%s）', async allow => {
    const answer = ask('a', '同意勾选登录协议？', undefined, 'agreement')
    const request = pendingAgentApproval('a')!
    const root = document.createElement('div')
    const app = createApp(() => h(AgentApprovalBar, { request }))
    app.mount(root)
    try {
      const buttons = Array.from(root.querySelectorAll('button'))
      expect(buttons.map(button => button.textContent)).toEqual(['同意并继续', '取消'])
      buttons[allow ? 0 : 1]?.click()
      await expect(answer).resolves.toBe(allow)
    } finally { app.unmount() }
  })
})
