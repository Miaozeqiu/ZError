import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ModelSettings } from '../../src/services/model/configTypes'
import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from '../../src/services/agent/chatTypes'
import { createZEDefaultPlatform, ZE_IMAGE_ENDPOINT } from '../../src/services/model/builtinPlatforms'
import { generateImage } from '../../src/services/agent/toolHandlers/image'
import { imageGenerationTool } from '../../src/services/agent/toolDefs/imageTools'
import { createChatToolContext } from '../../src/services/agent/chatToolContextFactory'
import { createChatPersistence } from '../../src/services/agent/chatPersistence'
import { buildModelHistory } from '../../src/services/agent/modelHistory'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { pendingAgentApproval } from '../../src/services/agent/agentApproval'
import { describeActivity } from '../../src/services/agent/activity'

const fake = vi.hoisted(() => ({
  token: { value: 'test-session' }, login: vi.fn(), restore: vi.fn(), refresh: vi.fn(), clear: vi.fn(), http: vi.fn(), write: vi.fn(),
  settings: {} as ModelSettings, session: {} as AgentChatSession, patchStep: vi.fn(),
}))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: fake.http }))
vi.mock('../../src/services/app/auth', () => ({ authToken: fake.token, restoreAuthSession: fake.restore, isLoggedIn: { value: true },
  openLoginDialog: fake.login, clearAuthSession: fake.clear, fetchAuthUser: fake.refresh }))
vi.mock('../../src/services/model/configManager', () => ({ modelConfigManager: { ready: Promise.resolve(), getSettings: () => fake.settings } }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async (t: string) => t, writeSecureDocument: fake.write }))
vi.mock('../../src/services/agent/chatStudy', () => ({ scheduleStudyProgressEval: vi.fn() }))
vi.mock('../../src/services/agent/chatStore', () => ({
  liveSession: () => fake.session,
  patchStep: fake.patchStep,
  patchMessage: (_session: string, id: string, patch: Partial<AgentChatMessage>) => {
    Object.assign(fake.session.messages.find(message => message.id === id)!, patch)
  },
}))

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const model = (modelId: string, displayName: string) => ({
  id: 'ze-default_' + modelId, modelId, displayName, apiProtocol: 'openai-images' as const, category: 'image' as const,
  endpoint: ZE_IMAGE_ENDPOINT, questionCallsPerImage: 31.25,
})
const first = model('image-a', 'Artist A')
const second = model('image-b', 'Studio B')
const prompt = '为读书会画一张水彩海报'
const response = () => Response.json({ id: 'task-1', status: 'completed', usage: { question_calls: 12.5 }, data: [{ b64_json: png, revised_prompt: 'private' }] })
const assistant = () => fake.session.messages[0]
const callImage = async (args: Record<string, unknown>, signal = new AbortController().signal, id = 'call') => {
  const call = { id, name: 'generate_image', arguments: JSON.stringify(args) }
  const ctx = await createChatToolContext({ sessionId: 's', assistantId: 'a', call, abort: signal, role: 'parent' })
  return JSON.parse(await generateImage({ call, args, ctx }))
}
beforeEach(() => {
  vi.resetAllMocks()
  fake.token.value = 'test-session'
  fake.refresh.mockResolvedValue({})
  fake.http.mockImplementation(response)
  fake.settings = { platforms: [{ ...createZEDefaultPlatform(), isRemote: true, imageModels: [{ ...first }, { ...second }],
    baseUrl: 'https://wrong.test', apiKey: 'wrong', customHeaders: { 'x-unsafe': 'wrong' } }], selectedImageModel: second.id } as ModelSettings
  fake.session = { id: 's', messages: [{ id: 'a', role: 'assistant', status: 'streaming', content: '', steps: [] }] } as AgentChatSession
})
afterEach(() => { vi.unstubAllGlobals(); expect(pendingAgentApproval('s')).toBeUndefined() })

it('首轮即可看到可用型号、默认选择和费用，未启用的平台不注册', () => {
  const tools = modelAgentTools(imageGenerationTool(fake.settings))
  expect(tools[0].function.name).toBe('generate_image')
  const schema = JSON.stringify(tools)
  for (const text of ['默认 image-b', 'Artist A', '31.25', '直接调用', '无需询问或确认']) expect(schema).toContain(text)
  expect(schema).not.toContain('wrong')
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt }) })).toBeUndefined()
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt, model: null }) })).toBeUndefined()
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt, size: '1024x1536' }) })).toBeUndefined()
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt, size: '512x512' }) })).toBeTruthy()
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt, model: 2 }) })).toBeTruthy()
  expect(validateToolCall(tools, { name: 'generate_image', arguments: JSON.stringify({ prompt, endpoint: 'unsafe' }) })).toBeTruthy()
  fake.settings.platforms[0].enabled = false
  expect(imageGenerationTool(fake.settings)).toEqual([])
})

it.each([[undefined, second], [null, second], ['IMAGE-A', first], [first.id, first], ['artist a', first]] as const)(
  '无需弹窗直接生图，选择 %s 只影响本次调用，原图只进入助手加密附件', async (requested, expected) => {
    const receipt = await callImage({ prompt, model: requested })
    expect(receipt).toMatchObject({ ok: true, displayed: true, model: expected.modelId, question_calls: 12.5 })
    expect(fake.settings.selectedImageModel).toBe(second.id)
    expect(fake.http).toHaveBeenCalledTimes(1)
    const [url, options] = fake.http.mock.calls[0]
    expect(url).toBe('https://webapi.zerrorai.com/ai/v1/images/generations')
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: {
      Authorization: 'Bearer test-session', 'Idempotency-Key': expect.any(String),
    } })
    expect(JSON.stringify(options)).not.toContain('wrong')
    expect(JSON.parse(options.body)).toEqual({ model: expected.modelId, prompt, n: 1, async: true,
      response_format: 'b64_json', quality: 'auto', size: 'auto' })
    expect(fake.refresh).toHaveBeenCalledOnce()
    const attachment: AgentChatAttachment = assistant().attachments![0]
    expect(attachment).toMatchObject({ kind: 'image', imageUrl: 'data:image/png;base64,' + png,
      generatedBy: { modelId: expected.modelId, toolCallId: 'call', questionCalls: 12.5 } })
    expect(JSON.stringify(receipt)).not.toContain(png)
    expect(JSON.stringify(buildModelHistory(fake.session.messages))).not.toContain(png)
    const persistence = createChatPersistence()
    await persistence.save([fake.session])
    const [, stored, , images] = fake.write.mock.calls[0]
    const saved = stored[0].messages[0].attachments[0]
    expect(images[saved.imageRef.id]).toBe(attachment.imageUrl)
    expect(JSON.stringify(stored)).not.toContain(png)
    expect(saved.generatedBy.displayName).toBe(expected.displayName)
  })

it('一次 Agent 调用经历排队和生成，完成后才写入附件', async () => {
  vi.useFakeTimers()
  try {
    fake.http.mockResolvedValueOnce(Response.json({ id: 'task-1', status: 'queued' }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ id: 'task-1', status: 'processing' }))
    const task = callImage({ prompt, size: '1024x1536' })
    await vi.waitFor(() => expect(fake.patchStep).toHaveBeenCalledWith('s', 'a', 'call', { label: '图片排队中' }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.patchStep).toHaveBeenLastCalledWith('s', 'a', 'call', { label: '正在生成图片' })
    expect(assistant().attachments).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await task).toMatchObject({ ok: true, question_calls: 12.5 })
    expect(assistant().attachments).toHaveLength(1)
    expect(fake.http.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET'])
    expect(JSON.parse(fake.http.mock.calls[0][1].body).size).toBe('1024x1536')
  } finally {
    vi.useRealTimers()
  }
})

it('型号不匹配、提示词不合规或平台停用时不发请求', async () => {
  for (const args of [{ prompt, model: 'missing' }, { prompt, model: '' }, { prompt, size: '512x512' }, { prompt: ' ' }, { prompt: '{{secret:slot}}' }]) {
    expect(await callImage(args)).toMatchObject({ ok: false, dispatched: false })
  }
  fake.settings.platforms[0].enabled = false
  expect(await callImage({ prompt })).toMatchObject({ ok: false, dispatched: false })
  expect(fake.http).not.toHaveBeenCalled()
})

it('登录过期时仅要求登录，不发起生图请求', async () => {
  fake.token.value = ''
  expect(await callImage({ prompt })).toMatchObject({ dispatched: false })
  expect(fake.login).toHaveBeenCalledOnce()
  expect(fake.http).not.toHaveBeenCalled()
})

it.each([401, 402, 429, 410, 200])('异常结果 %s 不自动重试或透传服务端数据', async status => {
  fake.http.mockResolvedValue(Response.json({ error: 'private', data: [{ b64_json: btoa('<svg/>') }] }, { status }))
  const receipt = await callImage({ prompt })
  expect(receipt.ok).toBe(false)
  expect(receipt.error).not.toContain('private')
  expect(assistant().attachments).toBeUndefined()
  expect(fake.http).toHaveBeenCalledOnce()
  expect(fake.clear).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
})

it('图片地址单独匿名下载，回执不含签名链接', async () => {
  fake.http.mockResolvedValue(Response.json({ id: 'task-1', status: 'completed', data: [{ url: 'https://images.example.test/art?token=private' }] }))
  const download = vi.fn().mockResolvedValue(new Response(Buffer.from(png, 'base64')))
  vi.stubGlobal('fetch', download)
  const receipt = await callImage({ prompt })
  expect(receipt.ok).toBe(true)
  expect(JSON.stringify(receipt)).not.toContain('private')
  const options = download.mock.calls[0][1]
  expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(options.headers).toBeUndefined()
})

it('同一回合并行或跨轮重发，省略型号、目录 ID、模型名和显示名只计费一次', async () => {
  const { signal } = new AbortController()
  let complete!: (value: Response) => void
  fake.http.mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve }))
  const initial = callImage({ prompt }, signal)
  await vi.waitFor(() => expect(fake.http).toHaveBeenCalledOnce())
  const parallel = callImage({ prompt: ' ' + prompt, model: second.displayName }, signal, 'parallel')
  await vi.waitFor(() => expect(fake.restore).toHaveBeenCalledTimes(2))
  complete(response())
  const result = await initial
  expect(result).toMatchObject({ ok: true, model: second.modelId })
  expect(await parallel).toEqual(result)
  for (const model of [null, second.id, 'IMAGE-B', 'studio b']) {
    expect(await callImage({ prompt, model }, signal, 'repeat-' + model)).toEqual(result)
  }
  expect(fake.http).toHaveBeenCalledOnce()
  expect(assistant().attachments).toHaveLength(1)
  await callImage({ prompt, model: first.modelId }, signal, 'other-model')
  await callImage({ prompt: prompt + '，横版' }, signal, 'other-prompt')
  await callImage({ prompt, size: '1536x1024' }, signal, 'other-size')
  await callImage({ prompt }, new AbortController().signal, 'new-turn')
  expect(fake.http).toHaveBeenCalledTimes(5)
  expect(assistant().attachments).toHaveLength(5)
  expect(new Set(fake.http.mock.calls.map(([, request]) => request.headers['Idempotency-Key'])).size).toBe(5)
})

it('计费结果不确定时，同轮换用型号别名也不会重试', async () => {
  fake.http.mockResolvedValue(Response.json({ id: 'task-1', status: 'uncertain' }))
  const { signal } = new AbortController()
  const failed = await callImage({ prompt }, signal)
  expect(failed).toMatchObject({ ok: false, status: 'uncertain' })
  expect(describeActivity('generate_image', {}, 'failed', failed).label).toBe('生图结果待核对')
  expect(failed.error).toContain('不要自动重试')
  expect(await callImage({ prompt, model: second.displayName }, signal, 'retry')).toEqual(failed)
  expect(fake.http).toHaveBeenCalledOnce()
  expect(assistant().attachments).toBeUndefined()
})

it('子任务不能通过主对话附件回调触发生图', async () => {
  const args = { prompt }
  const call = { id: 'child', name: 'generate_image', arguments: JSON.stringify(args) }
  const ctx = await createChatToolContext({ sessionId: 's', assistantId: 'a', call,
    abort: new AbortController().signal, role: 'parent', parentSessionId: 's', jobId: 'job' })
  expect(JSON.parse(await generateImage({ call, args, ctx }))).toMatchObject({ ok: false, dispatched: false })
  expect(fake.http).not.toHaveBeenCalled()
})

it('数据地址就地解码，不下载不安全的链接或超出限制的结果', async () => {
  const download = vi.fn()
  vi.stubGlobal('fetch', download)
  fake.http.mockResolvedValueOnce(Response.json({ id: 'task-1', status: 'completed', data: [{ url: 'http://localhost:1420/image' }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: png }] }, { headers: { 'Content-Length': '99000000' } }))
    .mockResolvedValueOnce(Response.json({ id: 'task-1', status: 'completed', data: [{ url: 'data:image/png;base64,' + png }] }))
  for (const ok of [false, false, true]) {
    expect((await callImage({ prompt })).ok).toBe(ok)
  }
  expect(download).not.toHaveBeenCalled()
  expect(assistant().attachments).toHaveLength(1)
})

it('中断请求不写回原图', async () => {
  const controller = new AbortController()
  fake.http.mockImplementation(async () => { controller.abort(); return response() })
  const task = callImage({ prompt }, controller.signal)
  await expect(task).rejects.toMatchObject({ name: 'AbortError' })
  expect(assistant().attachments).toBeUndefined()
})
