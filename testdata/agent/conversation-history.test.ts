import { expect, it, vi } from 'vitest'
import { conversationHistory } from '../../src/services/agent/conversationHistory'
import { taskStateContext } from '../../src/services/agent/core/taskContext'
import { newRun } from '../../src/services/agent/core/run'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'

const session = (): AgentChatSession => ({ id: 'current', title: '任务', createdAt: 1, updatedAt: 1, messages: [
  { id: 'goal', role: 'user', content: '所有章节的视频和测验都要处理，最后只保存', status: 'done', steps: [] },
  { id: 'answer', role: 'assistant', content: '处理中', status: 'streaming', steps: [], run: { ...newRun('run'), goalMessageId: 'goal' }, todos: [{ id: 'one', text: '完成测验', status: 'pending' }],
    transcript: [{ role: 'tool', tool_call_id: 'large-result', content: '前'.repeat(20000) + '末尾题干与选项' }] },
] })
it('网页截止时间按用户当前目标提供本机时钟，跨日更新，不从网页或助手自述推断', () => {
  vi.useFakeTimers()
  try {
    const source = session()
    source.messages[1].todos = undefined
    source.messages[1].content = '截止时间待核对'
    source.messages[0].content = '帮我看看网页有哪些要求'
    source.browserId = 'tab'
    expect(taskStateContext(source,'answer')).toBe('')
    source.messages[0].content = '帮我看下这个啥时候截止'
    vi.setSystemTime(new Date(2031, 4, 8, 23, 59))
    expect(taskStateContext(source,'answer')).toMatch(/2031-05-08 23:59 UTC[+-]\d{2}:\d{2}/)
    vi.advanceTimersByTime(60_000)
    expect(taskStateContext(source,'answer')).toContain('2031-05-09 00:00')
    source.browserId = undefined
    expect(taskStateContext(source,'answer')).toBe('')
  } finally { vi.useRealTimers() }
})
it('retrieves a long result tail by reference and pages without changing archived text', () => {
  const source = session()
  const search = conversationHistory(source, 'search', { query: '末尾题干' }) as any
  expect(search.matches[0]).toMatchObject({ message_id: 'answer', tool_call_id: 'large-result' })
  const read = conversationHistory(source, 'read', { tool_call_id: 'large-result', offset: 19998, limit: 12000 }) as any
  expect(read.text).toContain('末尾题干与选项'); expect(read.nextOffset).toBeNull()
  const page = conversationHistory(source, 'read', { tool_call_id: 'large-result', limit: 9999999 }) as any
  expect(page.text).toHaveLength(12000); expect(page.nextOffset).toBe(12000)
  expect(conversationHistory(source, 'read', { message_id: 'other-session-message' }).ok).toBe(false)
})
it('当前目标已在对话中时不重发原文，保留进度，空闲时不注入空状态', () => {
  const source = session()
  const context = taskStateContext(source, 'answer')
  expect(context).not.toContain(source.messages[0].content)
  expect(context).toContain('完成测验')
  source.messages[1].todos = []
  expect(taskStateContext(source, 'answer')).toBe('')
  source.messages[1].run!.recoveredFrom = 'prior-run'
  const resumed = taskStateContext(source, 'answer')
  expect(resumed).toContain('"goalMessageId":"goal"')
  expect(resumed).not.toContain(source.messages[0].content)
})

it('keeps the original task and current plan separate from a contradictory model summary', () => {
  const source = session()
  source.contextSummary = { text: '任务已全部完成', coveredCount: 1, coveredThrough: 'goal', tokens: 10, updatedAt: 2 }
  const context = taskStateContext(source, 'answer')
  expect(context).toContain('所有章节的视频和测验都要处理，最后只保存')
  expect(context).toContain('pending')
  expect(context).not.toContain('任务已全部完成')
})
it('can search legacy tool records with no returned content', () => {
  const source = session()
  source.messages[1].transcript!.push({ role: 'tool', tool_call_id: 'empty' })
  expect(conversationHistory(source, 'search', { query: '章节' }).ok).toBe(true)
})

it('继续时只提供本目标未保存的原批次和网站待办，不重复发送正文，成功后移除提示', () => {
  const source = session()
  const original = source.messages[1]
  original.status = 'stopped'
  const base = { kind:'tool' as const, label:'模拟操作', startedAt:1, status:'done' as const }
  const name = 'browser_site_academy__work'
  original.steps.push(
    { ...base, id:'batch', name:'save_questions', status:'failed', arguments:'{"questions":[{"question":"不应进入提示"}]}',
      receipt:{ result_id:'batch-1', complete:false, folderId:7, total:3, total_saved:1, remaining:2 } },
    { ...base, id:'workflow', name, receipt:{ ok:true, workflow_id:'checkpoint-1', result:{ workflowPending:true } } },
  )
  const next = { ...original, id:'next', steps:[] as typeof original.steps,
    run:{ ...newRun('next-run',2,original.run), goalMessageId:'goal' } }
  source.messages.push(next)
  const before = taskStateContext(source, next.id)
  expect(before).toContain('"result_id":"batch-1"')
  expect(before).toContain('"remaining":2')
  expect(before).toContain('"id":"checkpoint-1"')
  expect(before).not.toContain('不应进入提示')
  next.steps.push(
    { ...base, id:'saved', name:'save_questions', receipt:{result_id:'batch-1',complete:true,remaining:0} },
    { ...base, id:'restored', name:'browser_workflows', receipt:{ok:true,workflow_tool:name,workflow_id:'checkpoint-1',
      workflowPending:false,observation_id:'restored',observed_browser_id:'tab',result:{complete:true}} },
  )
  const after = taskStateContext(source, next.id)
  expect(after).not.toContain('batch-1')
  expect(after).not.toContain('checkpoint-1')
})
