import { describe, expect, it } from 'vitest'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'
import { newRun } from '../../src/services/agent/core/run'
import { childOutcome } from '../../src/services/agent/subagent/receipt'
import { registerChildAbort, abortChildrenOf } from '../../src/services/agent/subagent/owner'

const completed = { taskOutcome: 'completed' as const, aborted: false }
const finish = (status: string) => ({
  id: status, status: 'done' as const, name: 'browser_finish', kind: 'tool' as const, label: '', startedAt: 1,
  result: JSON.stringify({ ok: true, finished: status !== 'watching', status, summary: status + ' 回执' }),
})
function child(): AgentChatMessage {
  return {
    id: 'child', role: 'assistant', content: '自称已完成', status: 'done', steps: [finish('done')],
    run: { ...newRun('run'), status: 'completed' },
  }
}

describe('子任务回执与父任务状态', () => {
  it('只采纳最新且未失效的成功回执', () => {
    const message = child()
    expect(childOutcome(message, completed)).toMatchObject({ ok: true, summary: 'done 回执' })
    message.steps.push(finish('blocked'))
    expect(childOutcome(message, completed)).toMatchObject({ ok: false, summary: 'blocked 回执' })
    message.steps.push(finish('watching'))
    expect(childOutcome(message, completed).ok).toBe(false)
    message.steps = [finish('done'), { ...finish('new'), name: 'browser_click' }]
    expect(childOutcome(message, completed).ok).toBe(false)
    message.steps = [finish('done'), { ...finish('new'), result: 'invalid' }]
    expect(childOutcome(message, completed).ok).toBe(false)
    message.steps = []
    expect(childOutcome(message, completed)).toMatchObject({ ok: false })
  })

  it('中止、受阻、未保存、未决操作和未完成清单均不能使父任务成功', () => {
    expect(childOutcome(undefined, completed).ok).toBe(false)
    for (const result of [{ aborted: true }, { failed: '超时' }, { taskOutcome: 'incomplete' as const },
      { taskOutcome: 'blocked' as const }, { taskOutcome: undefined }]) {
      expect(childOutcome(child(), { ...completed, ...result }).ok).toBe(false)
    }
    const item = child()
    item.run!.status = 'interrupted'
    expect(childOutcome(item, completed).ok).toBe(false)
    item.run!.status = 'completed'
    item.todos = [{ text: '核对页面', id: 'pending', status: 'pending' }]
    expect(childOutcome(item, completed).ok).toBe(false)
    item.todos = []
    item.run!.operations.push({ tool: 'browser_click', id: 'op', state: 'uncertain', browserId: 'b', sequence: 1, at: 1 })
    expect(childOutcome(item, completed).ok).toBe(false)
  })

  it('已完成的子任务释放取消监听，停止父任务只影响仍在执行的同组任务', () => {
    const past = new AbortController(), current = new AbortController(), other = new AbortController()
    const release = registerChildAbort('p', past)
    release()
    registerChildAbort('p', current)
    const releaseOther = registerChildAbort('o', other)
    release()
    abortChildrenOf('p')
    expect([past, current, other].map(c => c.signal.aborted)).toEqual([false, true, false])
    releaseOther()
  })
})
