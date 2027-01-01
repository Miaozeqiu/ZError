import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestGeneratedImage } from '../../src/services/model/imageGeneration'
import { ZE_IMAGE_ENDPOINT, ZE_IMAGE_SIZES } from '../../src/services/model/builtinPlatforms'

const fake = vi.hoisted(() => ({
  token: { value: 'fixture' }, fetch: vi.fn(), refresh: vi.fn(), login: vi.fn(), clear: vi.fn(),
}))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: fake.fetch }))
vi.mock('../../src/services/app/auth', () => ({
  authToken: fake.token, fetchAuthUser: fake.refresh, openLoginDialog: fake.login, clearAuthSession: fake.clear,
}))

const endpoint = 'https://webapi.zerrorai.com/ai/v1/images/generations'
const model = {
  id: 'ze-default_gpt-image-2.6', modelId: 'gpt-image-2.6', displayName: 'GPT Image 2.6',
  category: 'image', apiProtocol: 'openai-images', endpoint: ZE_IMAGE_ENDPOINT, questionCallsPerImage: 31.25,
} as const
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const queued = () => Response.json({ id: 'job-123', status: 'queued', poll_after_ms: 2000 }, { status: 202 })
const completed = () => Response.json({ id: 'job-123', status: 'completed', data: [{ b64_json: png }], usage: { question_calls: 18.75 } })
const calls = () => fake.fetch.mock.calls.map(([, init]) => init.method)
const start = (signal = new AbortController().signal) => requestGeneratedImage(model, '一只橘猫', signal)
const tick = (ms = 2000) => vi.advanceTimersByTimeAsync(ms)
const stalled = (_url: string, init: RequestInit) => new Promise((_, reject) => {
  init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  fake.token.value = 'fixture'
  fake.refresh.mockResolvedValue({})
  fake.fetch.mockImplementation(completed)
})
afterEach(() => { vi.useRealTimers() })

it.each(ZE_IMAGE_SIZES)('异步提交 %s，遵循轮询间隔，按实际用量返回原图', async size => {
  const onProgress = vi.fn()
  fake.fetch.mockImplementationOnce(queued)
    .mockResolvedValueOnce(Response.json({ id: 'job-123', status: 'queued', poll_after_ms: 3100 }))
    .mockResolvedValueOnce(Response.json({ id: 'job-123', status: 'processing' }))
  const result = requestGeneratedImage(model, '一只橘猫', new AbortController().signal, { size, onProgress })
  await tick(1999)
  expect(calls()).toEqual(['POST'])
  const [url, post] = fake.fetch.mock.calls[0]
  expect(url).toBe(endpoint)
  expect(post.headers.Authorization).toBe('Bearer fixture')
  expect(post.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
  expect(JSON.parse(post.body)).toEqual({ model: model.modelId, prompt: '一只橘猫', size, quality: 'auto', async: true, response_format: 'b64_json', n: 1 })
  await tick(3100)
  expect(calls()).toEqual(['POST', 'GET'])
  await tick(1)
  expect(onProgress.mock.calls).toEqual([['queued'], ['processing']])
  await tick()
  expect(await result).toMatchObject({ questionCalls: 18.75, imageUrl: 'data:image/png;base64,' + png })
  expect(calls()).toEqual(['POST', 'GET', 'GET', 'GET'])
  for (const [url, get] of fake.fetch.mock.calls.slice(1)) {
    expect(url).toBe(endpoint + '/job-123')
    expect(get.headers).toEqual({ Authorization: 'Bearer fixture', Accept: 'application/json' })
    expect(get.body).toBeUndefined()
    expect(get.redirect).toBe('error')
  }
  expect(fake.refresh).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('提交超时、断线后按原参数和原幂等键恢复，再转为 GET', async () => {
  fake.fetch.mockImplementationOnce(stalled).mockRejectedValueOnce(new TypeError('offline')).mockImplementationOnce(queued)
  const result = start()
  await tick(53_000)
  expect(await result).toMatchObject({ extension: 'png' })
  expect(calls()).toEqual(['POST', 'POST', 'POST', 'GET'])
  const [, first] = fake.fetch.mock.calls[0]
  for (const [, retry] of fake.fetch.mock.calls.slice(1, 3)) {
    expect(retry.headers).toEqual(first.headers)
    expect(retry.body).toBe(first.body)
    expect(retry.signal).not.toBe(first.signal)
  }
})

it('网关超时但保留了已受理的任务 ID 时，下一次直接查任务', async () => {
  fake.fetch.mockResolvedValueOnce(Response.json({ id: 'job-123', status: 'queued' }, { status: 504 }))
  const result = start()
  await tick()
  expect(await result).toMatchObject({ extension: 'png' })
  expect(calls()).toEqual(['POST', 'GET'])
})

it('提交重连有上限，不会换幂等键创建新任务', async () => {
  fake.fetch.mockImplementation(() => new Response('gateway unavailable', { status: 504 }))
  const check = expect(start()).rejects.toThrow('待核对')
  await tick(6_000)
  await check
  expect(calls()).toEqual(['POST', 'POST', 'POST'])
  expect(new Set(fake.fetch.mock.calls.map(([, req]) => req.headers['Idempotency-Key'])).size).toBe(1)
})

it('任务已有 ID 后断线、网关错误与限流均只重试 GET', async () => {
  fake.fetch.mockImplementationOnce(queued)
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(new Response('gateway unavailable', { status: 502 }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
  const result = start()
  await tick(16_000)
  expect(await result).toMatchObject({ extension: 'png' })
  expect(calls()).toEqual(['POST', 'GET', 'GET', 'GET', 'GET'])
  expect(fake.fetch.mock.calls.slice(1).every(([url]) => url === endpoint + '/job-123')).toBe(true)
})

it.each([
  ['failed', 200, '已退款'], ['uncertain', 200, '待核对'], ['uncertain', 503, '待核对'],
  ['expired', 410, '已过期'], ['expired', 200, '已过期'], ['unexpected', 200, '无法识别'],
  ['processing', 401, '登录已过期'], ['processing', 404, '未找到'],
] as const)('%s / HTTP %s 立即停止查询，不透传网关响应', async (status, http, message) => {
  fake.fetch.mockImplementationOnce(queued).mockResolvedValueOnce(Response.json({
    id: 'job-123', status, error: 'private', data: [{ b64_json: png }],
  }, { status: http }))
  const check = expect(start()).rejects.toThrow(message)
  await tick(60_000)
  await check
  expect(calls()).toEqual(['POST', 'GET'])
  expect(fake.clear).toHaveBeenCalledTimes(http === 401 ? 1 : 0)
})

it.each(['', '..', '../other', 'https://example.org/path', 'job?token=private'])('不查询无效任务 ID %s', async id => {
  fake.fetch.mockResolvedValueOnce(Response.json({ id, status: 'queued' }, { status: 202 }))
  await expect(start()).rejects.toThrow('有效任务 ID')
  expect(calls()).toEqual(['POST'])
})

it('不会把其他任务结果当成本次图片', async () => {
  fake.fetch.mockImplementationOnce(queued).mockResolvedValueOnce(Response.json({ id: 'other', status: 'completed', data: [{ b64_json: png }] }))
  const check = expect(start()).rejects.toThrow('不匹配')
  await tick()
  await check
  expect(calls()).toEqual(['POST', 'GET'])
})

it.each([1000, 3000])('主动停止会打断等待或查询，且不再重试（%i ms）', async elapsed => {
  fake.fetch.mockImplementationOnce(queued).mockImplementationOnce(stalled)
  const controller = new AbortController()
  const check = expect(start(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await tick(elapsed)
  controller.abort()
  await check
  await tick(60_000)
  expect(calls()).toEqual(elapsed < 2000 ? ['POST'] : ['POST', 'GET'])
  expect(vi.getTimerCount()).toBe(0)
})

it('更换账号后不再携带旧账号凭证查询，也不刷新新账号', async () => {
  fake.fetch.mockImplementationOnce(queued)
  const check = expect(start()).rejects.toThrow('账号已变更')
  await tick(1000)
  fake.token.value = 'switched'
  await tick()
  await check
  expect(calls()).toEqual(['POST'])
  expect(fake.refresh).not.toHaveBeenCalled()
})

it('长期排队会在总期限后结束，未重新提交', async () => {
  fake.fetch.mockImplementation(() => Response.json({ id: 'job-123', status: 'processing', poll_after_ms: 30_000 }))
  const check = expect(start()).rejects.toThrow('超时')
  await tick(15 * 60_000)
  await check
  expect(calls().filter(method => method === 'POST')).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})
