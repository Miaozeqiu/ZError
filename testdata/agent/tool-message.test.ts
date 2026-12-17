import { expect, it, vi } from 'vitest'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'
import { newRun, traceRun } from '../../src/services/agent/core/run'
import { normalizeToolMessage } from '../../src/services/agent/toolMessage'
import { assistantTurnToHistory, buildModelHistory, messageHistoryText } from '../../src/services/agent/modelHistory'
import { estimateContextTokens } from '../../src/services/model/contextBudget'
vi.mock('../../src/services/agent/chat', () => ({ isFileAttachment: () => false, isImageAttachment: () => false }))
import { assistantTimeline, threadTurns } from '../../src/views/agentChat/threadDisplay'

const legacy = (): AgentChatMessage => {
  const id = 'b72d8bcc-995f-45d2-8a5b-da18f8212de7'
  const run = newRun(id)
  traceRun(run, 'state', { code: 'running' })
  traceRun(run, 'tool', { tool: 'browser_get_page' })
  return { id, role: 'assistant', content: JSON.stringify({ ok: true, snapshot: '<div>page</div>', url: 'https://example.test/?a="x"' }), status: 'done', steps: [], run }
}

it('旧 CLI 页面回执显示为工具状态，完整原文保留且以工具角色回放', () => {
  const message = legacy()
  const original = structuredClone(message)
  const blocks = assistantTimeline(message)
  expect(blocks).toHaveLength(1)
  expect(blocks[0]).toMatchObject({ type: 'step', step: { name: 'browser_get_page', status: 'done', result: message.content } })
  const history = assistantTurnToHistory(message)
  expect(history).toMatchObject([{ role: 'assistant', tool_calls: [{ function: { name: 'browser_get_page' } }] }, { role: 'tool', content: message.content }])
  expect(JSON.parse(history[0].tool_calls![0].function.arguments)).toMatchObject({ arguments_unavailable: true })
  expect(message).toEqual(original)
})

it('被恢复检查阻止时显示实际错误，不借用前一次成功调用的名称', () => {
  const message = legacy()
  traceRun(message.run!, 'state', { code: 'running' })
  message.status = 'failed'
  message.content = JSON.stringify({ ok: false, reason: 'verification_required', error: '请先核对当前页面' })
  expect(normalizeToolMessage(message).steps[0]).toMatchObject({ name: 'external_tool', status: 'failed', detail: '请先核对当前页面' })
  expect(assistantTimeline(message).some(block => block.type === 'text')).toBe(false)
})

it('普通助手 JSON、用户内容和已有步骤的消息不被误判为外部工具回执', () => {
  for (const change of [
    { role: 'user' as const }, { id: 'assistant-123' }, { run: undefined },
    { run: { ...legacy().run!, usage: { ...legacy().run!.usage, requests: 1 } } },
    { steps: [{ id: 'step', name: 'browser_get_page', label: '已读取', status: 'done' as const, startedAt: 1 }] },
  ]) {
    const message = { ...legacy(), ...change }
    expect(normalizeToolMessage(message)).toBe(message)
  }
  expect(assistantTimeline({ ...legacy(), run: undefined })).toMatchObject([{ type: 'text' }])
})

it('新工具消息只呈现活动，不把网页 HTML 交给 Markdown 渲染', () => {
  const old = legacy()
  const message: AgentChatMessage = { ...old, run: undefined, kind: 'tool', content: '', steps: [{
    id: 'tool', kind: 'tool', name: 'browser_get_page', label: '读取了当前网页', status: 'done', startedAt: 1,
    arguments: '{}', result: old.content,
  }] }
  expect(assistantTimeline(message)).toMatchObject([{ type: 'step' }])
  expect(assistantTurnToHistory(message).at(-1)).toMatchObject({ role: 'tool', content: old.content })
})

it('连续命令行读题只投影简短回执，原始题目仍存于本地记录', () => {
  const payload = '一段题目材料和选项'.repeat(120)
  const rows: AgentChatMessage[] = Array.from({ length: 25 }, (_, i) => ({
    ...legacy(), id: `course-${i}`, kind: 'tool', content: '', status: 'done',
    steps: [{
      id: `step-${i}`, kind: 'tool', name: 'browser_site_example__lesson_exercise', label: '读取题目', status: 'done', startedAt: 1,
      arguments: JSON.stringify({ material: payload }),
      result: JSON.stringify({ ok: true, result: { title: '专项阅读', progress: '已完成', material: payload } }),
    }],
  }))
  const projected = buildModelHistory(rows)
  const replay = rows.flatMap(row => assistantTurnToHistory(row))
  expect(projected).toHaveLength(1)
  expect(projected[0].content).toContain('25 次操作')
  expect(projected[0].content).toContain('专项阅读 · 已完成')
  expect(projected[0].content).not.toContain(payload)
  expect(messageHistoryText(rows[0])).not.toContain(payload)
  expect(rows[0].steps[0].result).toContain(payload)
  expect(estimateContextTokens(projected)).toBeLessThan(estimateContextTokens(replay) / 20)
})

it('时间线保留两个文件的独立查询结果，折叠组统计正确', () => {
  const message: AgentChatMessage = {
    ...legacy(), content: '', run: undefined,
    steps: [
      { id: 'a', name: 'get_file_info', label: 'a.csv', startedAt: 1, status: 'done' },
      { id: 'b', name: 'get_file_info', label: 'b.csv', startedAt: 2, status: 'failed' },
    ],
  }
  expect(threadTurns([message])[0].timeline).toMatchObject([
    { type: 'step', step: { id: 'a', status: 'done' }, groupHead: { entries: [{ step: { id: 'a' } }, { step: { id: 'b' } }], failed: 1 } },
    { type: 'step', step: { id: 'b', status: 'failed' } },
  ])
})
