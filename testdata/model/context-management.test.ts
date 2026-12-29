import { describe, expect, it, vi } from 'vitest'
import { estimateImageTokens } from '../../src/services/model/imageBudget'
import { agentOutputLimit, calibratedTokens, reportedInputTokens, resolveContextBudget, estimateContextTokens, IMAGE_CONTEXT_TOKENS } from '../../src/services/model/contextBudget'
import { splitSummaryText, summarizeRecord, summaryChunkTokens } from '../../src/services/model/contextSummary'
import { compactExecutionContext } from '../../src/services/model/contextCompaction'
import { compactAgentRequestMessages } from '../../src/services/model/agentRequestContext'
import { clipTranscript } from '../../src/services/agent/modelHistory'
import { projectToolResult } from '../../src/services/model/toolResultProjection'

describe('context projections and loss-aware compaction', () => {
  it('scales the output allowance by task within the configured maximum and window', () => {
    expect(['打开题库', '继续', '详细分析对比', '撰写一万字'].map(text => agentOutputLimit(text))).toEqual([8192, 8192, 16384, 32768])
    expect(agentOutputLimit('打开题库', true)).toBe(16384)
    expect(agentOutputLimit('继续', true)).toBe(16384)
    expect(agentOutputLimit('打开题库并分析错题')).toBe(8192)
    expect(agentOutputLimit('write 10,000 words')).toBe(32768)
    expect(resolveContextBudget({ maxTokens: 1024 }, agentOutputLimit('深入分析')).outputReserve).toBe(1024)
    expect(resolveContextBudget({ contextWindow: 8192 }, 8192).outputReserve).toBe(4096)
    const budgets = [64, 128, 256, 512].map(k => resolveContextBudget({ contextWindow: k * 1024 }, 8192))
    expect(budgets[0].inputLimit).toBe(55377)
    expect(budgets[0].compactAt).toBeGreaterThan(33600)
    expect(budgets[1].compactAt).toBeGreaterThan(budgets[0].compactAt)
    expect(budgets[2].compactAt).toBeGreaterThan(budgets[1].compactAt)
    expect(budgets[3].target).toBe(96 * 1024)
    expect(budgets[3].compactAt).toBe(budgets[2].compactAt)
  })
  it('uses reported totals once and limits calibration to recent same-model underestimation', () => {
    expect(reportedInputTokens({ input_tokens: 42, cache_read_input_tokens: 55, cache_creation_input_tokens: 3 })).toBe(100)
    expect(reportedInputTokens({ prompt_tokens: 100, cache_read_input_tokens: 55 })).toBe(100)
    expect(reportedInputTokens({ completion_tokens: 21 })).toBeUndefined()
    expect(reportedInputTokens({ input_tokens: -2 })).toBeUndefined()
    const sample = { live: 0, actual: 4200, estimated: 2000, modelId: 'a' }
    expect(calibratedTokens(2000, 'a', sample)).toBe(2500)
    expect(calibratedTokens(2000, 'b', sample)).toBe(2000)
    expect(calibratedTokens(2000, 'a', { ...sample, actual: 500 })).toBe(2000)
  })
  it('inspects bounded image headers without decoding pixels and falls back for malformed or remote images', () => {
    const small = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    expect(estimateImageTokens(small)).toBe(384)
    expect(estimateImageTokens({ url: small, detail: 'low' })).toBe(256)
    expect(estimateImageTokens('data:image/png;base64,!')).toBe(IMAGE_CONTEXT_TOKENS)
    expect(estimateImageTokens('https://example.test/image.png')).toBe(IMAGE_CONTEXT_TOKENS)
    expect(estimateContextTokens([{ type: 'image_url', image_url: { url: small } }])).toBeLessThan(420)
  })
  it('uses the configured window and reserves space for output; unknown windows use the same conservative fallback', () => {
    const budget = resolveContextBudget({ contextWindow: 8192, maxTokens: 2048 })
    expect(budget.inputLimit + budget.outputReserve + budget.safety).toBe(8192)
    expect(budget.estimatedWindow).toBe(false)
    expect(resolveContextBudget().contextWindow).toBe(65536)
    expect(resolveContextBudget({ contextWindow: NaN }).estimatedWindow).toBe(true)
    const image = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + 'x'.repeat(100000) } }
    expect(estimateContextTokens([image])).toBeGreaterThanOrEqual(IMAGE_CONTEXT_TOKENS)
    expect(estimateContextTokens([image])).toBeLessThan(IMAGE_CONTEXT_TOKENS + 30)
  })
  it('keeps long argument JSON intact and projects results as valid JSON with a read-back reference and receipt IDs', () => {
    const args = JSON.stringify({ script: 'x'.repeat(12000) })
    const result = JSON.stringify({ ok: false, resultUncertain: true, operation_id: 'op-1', observation_id: 'page-1', result: '尾'.repeat(40000) })
    const projected = clipTranscript([
      { role: 'assistant', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'browser_eval', arguments: args } }] },
      { role: 'tool', tool_call_id: 'call-1', content: result },
    ])
    expect(JSON.parse(projected[0].tool_calls![0].function.arguments)).toEqual(JSON.parse(args))
    expect(JSON.parse(String(projected[1].content))).toMatchObject({ operation_id: 'op-1', observation_id: 'page-1', history_ref: 'call-1', truncated: true })
  })
  it('does not drop user text to pretend that a soft projection threshold is a hard limit', () => {
    const text = '测'.repeat(30000)
    expect(compactAgentRequestMessages([{ role: 'user', content: text }])[0].content).toBe(text)
  })
  it('bounds nested error bodies without cutting operation IDs or producing broken JSON', () => {
    const projected = projectToolResult(JSON.stringify({ error: { html: '错'.repeat(30000) }, operation_id: 'exact-id', resultUncertain: true }), 1000, 'call')
    expect(projected.length).toBeLessThan(2500)
    expect(JSON.parse(projected)).toMatchObject({ operation_id: 'exact-id', resultUncertain: true, history_ref: 'call' })
  })
  it('omits old tool images after redaction clones, without stripping original user attachments', () => {
    const image = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,test' } }]
    const source = [{ role: 'user', content: image }, { role: 'user', __agentToolImage: true, content: image }, { role: 'user', __agentToolImage: true, content: image }]
    const projected = compactAgentRequestMessages(JSON.parse(JSON.stringify(source)))
    expect(projected[0].content).toEqual(image)
    expect(typeof projected[1].content).toBe('string')
    expect(projected[2].content).toEqual(image)
  })
  it('keeps conservative chunks for small windows and bounds large archive passes', () => {
    expect(summaryChunkTokens(6400)).toBe(2880)
    expect(summaryChunkTokens(48000)).toBe(21600)
    expect(summaryChunkTokens(200000)).toBe(24576)
  })
  it('feeds the entire original text to bounded summary requests, including message tails and early records', async () => {
    const text = '首条约定'.repeat(1000) + '🙂'.repeat(200) + '末尾不能提交'
    const chunks = splitSummaryText(text, 1000)
    expect(chunks.join('')).toBe(text)
    const prompts: string[] = []
    const summary = await summarizeRecord({ text, previous: '之前约定', chunkTokens: 1000,
      summarize: async prompt => { prompts.push(prompt); return '合并后的摘要' } })
    expect(prompts[0]).toContain('之前约定')
    expect(prompts.at(-1)).toContain('末尾不能提交')
    expect(summary).toBe('合并后的摘要')
  })
  it('does not split signed assistant/tool batches or summarise private reasoning', async () => {
    const messages = [
      { role: 'system', content: '规则' }, { role: 'user', content: '只保存，不提交' },
      { role: 'assistant', content: '', thinking_blocks: [{ type: 'thinking', thinking: 'private thought', signature: 'opaque' }], tool_calls: [{ id: 'a', function: { name: 'one', arguments: '{}' } }, { id: 'b', function: { name: 'two', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'a', content: '第一条'.repeat(100) }, { role: 'tool', tool_call_id: 'b', content: '第二条'.repeat(100) },
      { role: 'assistant', content: '', thinking_blocks: [{ type: 'thinking', signature: 'keep-exact' }], tool_calls: [{ id: 'c', function: { name: 'three', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c', content: '最新回执' },
    ]
    const summarize = vi.fn(async () => '已完成 a、b，当前等待 c 的页面核对')
    const next = await compactExecutionContext({ messages, keepTokens: 100, summarize })
    expect(summarize).toHaveBeenCalledOnce()
    expect(summarize.mock.calls[0][0]).not.toContain('private thought')
    expect(summarize.mock.calls[0][0]).toContain('第一条')
    expect(next).toContain(messages[1])
    expect(next.slice(-2)).toEqual(messages.slice(-2))
    expect(next.some(item => item.tool_call_id === 'a')).toBe(false)
    expect(messages).toHaveLength(7)
  })
  it('cancels summarisation between chunks and never manufactures an empty successful summary', async () => {
    const abort = new AbortController()
    const summarize = vi.fn(async () => { abort.abort(); return '部分摘要' })
    await expect(summarizeRecord({ text: '长'.repeat(1500), chunkTokens: 256, signal: abort.signal, summarize })).rejects.toMatchObject({ name: 'AbortError' })
    expect(summarize).toHaveBeenCalledOnce()
    await expect(summarizeRecord({ text: '资料', chunkTokens: 1000, summarize: async () => '' })).rejects.toThrow('原记录保持不变')
  })
  it('rejects excessive archive work before issuing any paid summarisation requests', async () => {
    const summarize = vi.fn()
    await expect(summarizeRecord({ text: '长'.repeat(10000), chunkTokens: 256, summarize })).rejects.toThrow('待归档资料过大')
    expect(summarize).not.toHaveBeenCalled()
  })
})
