import { beforeEach, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ fetch: vi.fn(), model: { id: 'stream-test', maxTokens: 4096, enableThinking: false } }))
vi.mock('../../src/services/model/providers', () => ({ createBuiltinProvider: () => null }))
vi.mock('../../src/services/model/config', () => ({ modelHasVision: () => true, modelConfigManager: {
  ready: Promise.resolve(), getSelectedTextModel: () => api.model, getSelectedAgentModel: () => api.model,
  getPlatformApiKey: (platform: { apiKey: string }) => platform.apiKey,
  getSettings: () => ({ platforms: [{ apiKey: 'synthetic', baseUrl: 'https://model.test', models: [api.model] }] }),
} }))
vi.mock('../../src/services/model/protocol', () => ({ resolveRuntimeModelId: () => 'stream-test',
  resolveExecutableModelJsCode: () => "async function processModel(input,config,fetch,signal){const result=await fetch('https://model.test',{method:'POST',signal,body:JSON.stringify(input)});if(result.bodyError)throw new Error('NetworkError: 读取服务响应失败');return result}" }))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: api.fetch }))
vi.mock('../../src/services/agent/debugLog', () => ({ logAgentDebug: vi.fn() }))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: { get: () => 0 } }))
import { runTextModel } from '../../src/services/model/runner'
import { classifyFailure } from '../../src/services/agent/core/run'
beforeEach(() => { api.fetch.mockReset() })
const network = () => new Error('NetworkError: 读取服务响应失败')

it.each(['不允许相同参数名，请检查 schema', 'example: infinite loops', 'invalid field: context window size'])(
  '不会把参数错误里的普通文字当成重复工具调用或上下文超长 %s', async message => {
    api.fetch.mockRejectedValue(Object.assign(new Error(message), { status: 400, code: 'invalid_parameter', param: 'tools' }))
    await expect(runTextModel('核对', undefined, { executeTool: vi.fn(), maxRounds: 4 })).rejects.toThrow(message)
    expect(api.fetch).toHaveBeenCalledOnce()
  })

it('does not echo a failed request URL into the chat', async () => {
  api.fetch.mockRejectedValue(new Error('error sending request for url (https://model.test?api_key=dummy-private)'))
  const error = await runTextModel('核对', undefined, { retryNetwork: false }).catch(error => error)
  expect(error.message).not.toContain('dummy-private')
  expect(classifyFailure(error)).toBe('network')
})

it.each([[401, 'credentials'], [402, 'credit'], [403, 'credentials'], [404, 'unknown']] as const)(
  'does not retry HTTP %s when a provider throws a network-like error while reading the body', async (status, code) => {
    vi.useFakeTimers()
    try {
      api.fetch.mockResolvedValue({ status, bodyError: true })
      const result = runTextModel('测试').catch(error => error)
      await vi.advanceTimersByTimeAsync(3500)
      const error = await result
      expect(api.fetch).toHaveBeenCalledTimes(1)
      expect(error).toMatchObject({ status, message: expect.stringContaining('HTTP ' + status) })
      expect(classifyFailure(error)).toBe(code)
    } finally { vi.useRealTimers() }
  })

it('does not treat provider output containing network words as a transport failure', async () => {
  vi.useFakeTimers()
  try {
    api.fetch.mockImplementation(async () => (async function* () {
      throw new Error('模型流式响应失败：invalid schema for network connection timeout')
    })())
    const done = expect(runTextModel('测试')).rejects.toThrow('invalid schema')
    await vi.advanceTimersByTimeAsync(3500)
    await done
    expect(api.fetch).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('measures reasoning through the last reasoning chunk without counting the rest of the answer', async () => {
  let elapsed = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  const onEvent = vi.fn()
  api.fetch.mockResolvedValueOnce((async function* () {
    elapsed = 3_000
    yield { reasoning_content: '开始' }
    elapsed = 12_000
    yield { reasoning_content: '完成' }
    elapsed = 24_000
    yield { content: '答案' }
  })())
  try {
    expect(await runTextModel('核对', undefined, { onEvent })).toBe('答案')
    expect(onEvent).toHaveBeenCalledWith({ type: 'reasoning', text: '开始完成', durationMs: 12_000 })
  } finally {
    clock.mockRestore()
  }
})

it('retries only the interrupted response, discarding partial calls and keeping a prior dispatched click exactly once', async () => {
  const requests: any[] = [], events: any[] = []
  const execute = vi.fn(async () => '{"ok":true,"receipt":"selected"}')
  api.fetch.mockImplementation(async (_url, init) => {
    requests.push(JSON.parse(init.body))
    if (requests.length === 1) return { tool_calls: [{ id: 'click-once', function: { name: 'click', arguments: '{}' } }] }
    if (requests.length === 2) return (async function* () {
      yield { content: ' \n' }
      yield { reasoning_content: '检查当前回执' }
      yield { tool_calls: [{ index: 0, id: 'never-dispatch', function: { name: 'click', arguments: '{' } }] }
      throw network()
    })()
    return { content: '已核对，未重复点击' }
  })
  expect(await runTextModel('核对选择', undefined, { executeTool: execute, maxRounds: 2, onEvent: event => events.push(event) })).toContain('未重复点击')
  expect(execute).toHaveBeenCalledOnce()
  expect(execute.mock.calls[0][0].id).toBe('click-once')
  expect(requests[2]).toEqual(requests[1])
  expect(events.filter(event => event.type === 'request')).toHaveLength(3)
  expect(events.filter(event => event.type === 'usage').length).toBe(3)
  expect(events.filter(event => ['request', 'response_end', 'tool_start', 'tool_end'].includes(event.type)).map(event => event.type)).toEqual([
    'request', 'response_end', 'tool_start', 'tool_end', 'request', 'request', 'response_end',
  ])
  expect(events.find(event => event.type === 'request')).toMatchObject({ modelName: 'stream-test' })
})

it.each(['visible', 'incomplete', 'cancelled'])('does not retry a %s response', async kind => {
  const abort = new AbortController()
  api.fetch.mockResolvedValue((async function* () {
    if (kind === 'visible') yield { content: '已显示的部分回答' }
    if (kind === 'cancelled') abort.abort()
    throw kind === 'incomplete' ? new Error('模型流式连接提前结束，未收到完整结束回执。') : network()
  })())
  await expect(runTextModel('读取', undefined, { signal: abort.signal })).rejects.toThrow()
  expect(api.fetch).toHaveBeenCalledOnce()
})

it('allows best-effort requests to fall back without connection or stream retries', async () => {
  api.fetch.mockRejectedValueOnce(network())
  await expect(runTextModel('标题', undefined, { retryNetwork: false })).rejects.toThrow()
  expect(api.fetch).toHaveBeenCalledOnce()
  api.fetch.mockResolvedValueOnce((async function* () { throw network() })())
  await expect(runTextModel('标题', undefined, { retryNetwork: false })).rejects.toThrow()
  expect(api.fetch).toHaveBeenCalledTimes(2)
})

it('bounds repeated stream failures to two retries and accounts for partial output', async () => {
  const events: any[] = []
  api.fetch.mockImplementation(async () => (async function* () { yield { reasoning_content: '部分输出' }; throw network() })())
  await expect(runTextModel('读取', undefined, { onEvent: event => events.push(event) })).rejects.toThrow('NetworkError')
  expect(api.fetch).toHaveBeenCalledTimes(3)
  expect(events.filter(event => event.type === 'usage')).toHaveLength(3)
  expect(events.filter(event => event.type === 'usage').every(event => event.outputTokens > 0)).toBe(true)
})

it('recovers a body-read error before the provider exposes an iterable', async () => {
  api.fetch.mockResolvedValueOnce({ bodyError: true }).mockResolvedValueOnce({ content: '已恢复' })
  expect(await runTextModel('读取')).toBe('已恢复')
  expect(api.fetch).toHaveBeenCalledTimes(2)
})

it('shares the two-retry allowance between provider body reads and stream reads', async () => {
  api.fetch.mockResolvedValueOnce({ bodyError: true })
    .mockResolvedValueOnce((async function* () { yield { reasoning_content: '片段' }; throw network() })())
    .mockResolvedValueOnce({ bodyError: true })
  await expect(runTextModel('读取')).rejects.toThrow('NetworkError')
  expect(api.fetch).toHaveBeenCalledTimes(3)
})

it('连续 503 只重试两次，不把失败回执当成最终回复', async () => {
  vi.useFakeTimers()
  try {
    api.fetch.mockResolvedValue({ status: 503, content: '网关故障' })
    const done = expect(runTextModel('检查')).rejects.toThrow('HTTP 503')
    await vi.advanceTimersByTimeAsync(1900)
    await done
    expect(api.fetch).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('连接失败和读取流中断共用重试预算', async () => {
  vi.useFakeTimers()
  try {
    api.fetch.mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ bodyError: true })
      .mockResolvedValueOnce({ status: 503 })
    const done = expect(runTextModel('检查')).rejects.toThrow('HTTP 503')
    await vi.advanceTimersByTimeAsync(1900)
    await done
    expect(api.fetch).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('服务器要求长时间限流时不提前重试', async () => {
  api.fetch.mockResolvedValue({ status: 429, headers: new Headers({ 'Retry-After': '60' }) })
  await expect(runTextModel('检查')).rejects.toThrow('HTTP 429')
  expect(api.fetch).toHaveBeenCalledOnce()
})

it('重试等待可立即取消，不发出下一次请求', async () => {
  vi.useFakeTimers()
  try {
    const controller = new AbortController()
    api.fetch.mockResolvedValue({ status: 503 })
    const done = expect(runTextModel('检查', undefined, { signal: controller.signal })).rejects.toThrow(/终止/)
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await done
    expect(api.fetch).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('断流后重连拿到网关错误不能作为最终回复', async () => {
  vi.useFakeTimers()
  try {
    api.fetch.mockResolvedValueOnce((async function* () { yield { reasoning_content: '片段' }; throw network() })())
      .mockResolvedValue({ status: 503, content: '网关故障' })
    const done = expect(runTextModel('检查')).rejects.toThrow('HTTP 503')
    await vi.advanceTimersByTimeAsync(1900)
    await done
    expect(api.fetch).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})
