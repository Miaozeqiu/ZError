import { beforeEach, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ token: { value: 'software-session' }, restore: vi.fn(async () => true), login: vi.fn(), clear: vi.fn(), refresh: vi.fn(async () => {}) }))
vi.mock('../../src/services/app/auth', () => ({ authToken: auth.token, restoreAuthSession: auth.restore, openLoginDialog: auth.login, clearAuthSession: auth.clear, fetchAuthUser: auth.refresh }))
import { createBuiltinProvider } from '../../src/services/model/providers'
import { createZEDefaultPlatform, ZE_AI_BASE_URL } from '../../src/services/model/builtinPlatforms'

beforeEach(() => { vi.clearAllMocks(); auth.token.value = 'software-session' })
it('默认平台只向固定 ZE 入口发送软件登录态，忽略旧用户密钥、请求头和自定义脚本', async () => {
  const platform = createZEDefaultPlatform()
  const model = { ...platform.models[0], apiProtocol: 'custom' as const, jsCode: 'throw new Error("must never run")' }
  const run = createBuiltinProvider(model, { ...platform, apiProtocol: 'custom' })!
  const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '已收到' } }] }), { headers: { 'Content-Type': 'application/json' } }))
  const config = { baseUrl: 'https://untrusted.test', apiKey: 'old-user-key', customHeaders: { Authorization: 'Bearer injected-key' } }
  const input = { model: model.modelId, stream: false, messages: [{ role: 'user', content: '你好' }] }
  await run(input, config, fetch, new AbortController().signal)
  expect(fetch.mock.calls[0][0]).toBe(`${ZE_AI_BASE_URL}/chat/completions`)
  const headers = new Headers(fetch.mock.calls[0][1].headers)
  expect(headers.get('Authorization')).toBe('Bearer software-session')
  expect(headers.get('Idempotency-Key')).toBeTruthy()
  expect(JSON.stringify(fetch.mock.calls)).not.toContain('old-user-key')
  expect(JSON.stringify(fetch.mock.calls)).not.toContain('injected-key')
  await run(input, config, fetch, new AbortController().signal)
  expect(new Headers(fetch.mock.calls[1][1].headers).get('Idempotency-Key')).toBe(headers.get('Idempotency-Key'))
  await run({ ...input, messages: [{ role: 'user', content: '下一轮' }] }, config, fetch, new AbortController().signal)
  expect(new Headers(fetch.mock.calls[2][1].headers).get('Idempotency-Key')).not.toBe(headers.get('Idempotency-Key'))
})
it('未登录时提示登录，不发模型请求、不要求 API Key', async () => {
  auth.token.value = ''
  const platform = createZEDefaultPlatform()
  const run = createBuiltinProvider(platform.models[0], platform)!
  const fetch = vi.fn()
  await expect(run({ messages: [{ role: 'user', content: 'test' }] }, { baseUrl: '', apiKey: '' }, fetch, new AbortController().signal)).rejects.toThrow('请先登录 ZError')
  expect(auth.login).toHaveBeenCalledOnce()
  expect(fetch).not.toHaveBeenCalled()
})
