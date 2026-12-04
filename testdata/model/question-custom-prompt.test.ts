import { expect, it, vi } from 'vitest'
import { applyQuestionCustomPrompt } from '../../src/services/questionServer/customPrompt'
import { executeVisionModelWithAutoUpscale } from '../../src/services/questionServer/visionImage'
it('retains the original request when blank and combines default and custom rules in one system message', () => {
  const messages = [{ role: 'system', content: '默认规则' }, { role: 'user', content: '题目' }]
  expect(applyQuestionCustomPrompt(messages, '  ')).toBe(messages)
  const custom = applyQuestionCustomPrompt(messages, '采用自定义规则')
  expect(custom.filter(item => item.role === 'system')).toHaveLength(1)
  expect(custom[0].content).toContain('默认规则（低优先级）')
  expect(custom[0].content).toContain('自定义提示词（高优先级）')
  expect(messages[0].content).toBe('默认规则')
  expect(custom[1]).toEqual(messages[1])
})
it('preserves custom system instructions and all other messages when retrying an undersized image', async () => {
  vi.stubGlobal('Image', class {
    naturalWidth = 10; naturalHeight = 10
    onload = () => {}
    set src(_value: string) { queueMicrotask(() => this.onload()) }
  })
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage: vi.fn(), fillRect: vi.fn() }), toDataURL: () => 'data:image/png;base64,LARGER' }) })
  try {
    const input = { messages: [{ role: 'system', content: '自定义要求' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,SMALL' } }] }, { role: 'assistant', content: '已有消息' }] }
    const model = vi.fn().mockRejectedValueOnce(new Error('height(16) or width(16)')).mockResolvedValueOnce('完成')
    await expect(executeVisionModelWithAutoUpscale(model, input, {})).resolves.toBe('完成')
    const retried = model.mock.calls[1][0]
    expect(retried.messages[0]).toEqual(input.messages[0]); expect(retried.messages[2]).toEqual(input.messages[2])
    expect(retried.messages[1].content[0].image_url.url).toContain('LARGER')
    expect(input.messages[1].content[0].image_url.url).toContain('SMALL')
  } finally { vi.unstubAllGlobals() }
})
