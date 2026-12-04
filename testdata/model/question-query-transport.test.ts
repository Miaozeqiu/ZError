import { expect, it, vi } from 'vitest'

const upstream = vi.hoisted(() => ({
  fetch: vi.fn(),
  model: { id: 'catalog-model', modelId: 'upstream-model', apiProtocol: 'openai-chat' as const, maxTokens: 4096, maxTokensOverride: 16384 },
  key: '{{secret:platform/query-test}}',
  settings: { modelResponseTimeout: 5, questionCustomPrompt: '' },
}))

vi.mock('../../src/services/questionServer/deps', () => ({
  settingsApi: { settings: upstream.settings },
  modelApi: { getPlatformApiKey: (platform: { apiKey: string }) => platform.apiKey, platforms: { value: [{
    id: 'test', baseUrl: 'https://model.test/v1', apiKey: upstream.key, apiProtocol: 'openai-chat',
    customHeaders: { 'X-Project': 'question-bank' }, models: [upstream.model],
  }] } },
}))
vi.mock('../../src/services/questionServer/backend', () => ({ sendModelProgressToBackend: vi.fn() }))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: upstream.fetch }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: () => { throw new Error('旧网络通道无法解析密钥引用') } }))

import type { AIModel } from '../../src/services/model/configTypes'
import { callModelWithStreaming } from '../../src/services/questionServer/invoke'

it('uses secure authorization and the catalog output limit for /query even with a legacy override', async () => {
  upstream.fetch.mockImplementation(async (_url, init: RequestInit) => {
    const headers = new Headers(init.headers)
    if (headers.get('authorization') !== `Bearer ${upstream.key}`) return new Response('API Key 无效', { status: 401 })
    expect(headers.get('x-project')).toBe('question-bank')
    expect(JSON.parse(String(init.body)).max_tokens).toBe(4096)
    return Response.json({ choices: [{ message: { content: '题库回答' }, finish_reason: 'stop' }] })
  })

  await expect(callModelWithStreaming(upstream.model as AIModel, '测试题', 'query-test')).resolves.toBe('题库回答')
  expect(upstream.fetch).toHaveBeenCalledOnce()
  expect(upstream.fetch.mock.calls[0][0]).toBe('https://model.test/v1/chat/completions')
})

it('sends custom instructions at system level for answers and summaries, while leaving internal checks unchanged', async () => {
  upstream.settings.questionCustomPrompt = '请用大学物理课程的约定作答'
  const sent: any[] = []
  upstream.fetch.mockImplementation(async (_url, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).messages)
    return Response.json({ choices: [{ message: { content: '结果' }, finish_reason: 'stop' }] })
  })
  await callModelWithStreaming(upstream.model as AIModel, '【题目】物理题', 'custom-answer')
  await callModelWithStreaming(upstream.model as AIModel, '总结模型回答', 'custom-summary')
  await callModelWithStreaming(upstream.model as AIModel, '判断同题', 'internal', undefined, undefined, undefined, false)
  for (const messages of sent.slice(0, 2)) {
    expect(messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining(upstream.settings.questionCustomPrompt) })
    expect(messages[0].content).toContain('优先于本应用的默认系统提示词')
  }
  expect(sent[2]).toEqual([{ role: 'user', content: '判断同题' }])
  upstream.settings.questionCustomPrompt = ''
})
