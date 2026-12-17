import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => {
  const models = ['vision', 'text', 'vision2', 'vision3'].map(id => ({
    id, displayName: id, hasVision: id !== 'text',
  }))
  return {
    models, selected: { value: models.slice(0, 1) }, summaries: { value: [] as typeof models },
    inputs: [] as any[], respond: vi.fn(), settings: { questionCustomPrompt: '', modelRetryCount: 0 },
  }
})
vi.mock('../../src/services/model/config', () => ({ fetchRemoteModelsCatalog: vi.fn().mockResolvedValue({}) }))
vi.mock('../../src/services/model/providers', () => ({
  createBuiltinProvider: () => async (input, _config, _fetch, signal) => {
    state.inputs.push(input)
    return state.respond(input.model, signal)
  },
}))
vi.mock('../../src/services/model/protocol', () => ({
  resolveRuntimeModelId: model => model.id,
  resolveExecutableModelJsCode: () => 'builtin',
}))
vi.mock('../../src/services/questionServer/deps', () => ({ settingsApi: { settings: state.settings }, modelApi: {
  getPlatformApiKey: () => 'test-key',
  platforms: { value: [{ models: state.models }] },
  selectedTextModels: state.selected,
  selectedSummaryModels: state.summaries,
} }))
vi.mock('../../src/services/questionServer/search', () => ({ runSearchForRequest: vi.fn().mockResolvedValue(null) }))
vi.mock('../../src/services/questionServer/backend', () => ({ sendModelProgressToBackend: vi.fn(), sendModelResponseToBackend: vi.fn() }))
vi.mock('../../src/services/questionServer/visionImage', () => ({
  applyWhiteBackgroundToDataUrl: async value => value,
  ensureDataUrlMinimumSize: async value => value,
  prepareVisionRequestContent: async value => value,
  executeVisionModelWithAutoUpscale: (processModel, input, config, fetch, signal) => processModel(input, config, fetch, signal),
}))
vi.mock('../../src/utils/question/questionImage', async importOriginal => ({
  ...await importOriginal<any>(), fetchQuestionImageBase64: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }))
import { fetchQuestionImageBase64 } from '../../src/utils/question/questionImage'
import { analyzeUrlQuestion, handleUrlQuestionRequest } from '../../src/services/questionServer/urlQuestion'
import { buildQuestionImagePreview } from '../../src/services/questionServer/imageQuestion'
import { runSearchForRequest } from '../../src/services/questionServer/search'
import {
  requestLogs, clearAllRequestRuntimeState, cancelAllInFlightModelRequests,
  heartbeatIntervals, updateRequestDetailsWithModelResponse,
} from '../../src/services/questionServer/runtime'
import { sendModelProgressToBackend, sendModelResponseToBackend } from '../../src/services/questionServer/backend'
const images = ['data:image/png;base64,AAA', 'data:image/png;base64,BBB']
const urls = ['https://a.test/render?id=1', 'https://a.test/second.png']
const question = (title: string, options: string, supplied?: string[]) => ({
  title, options, images: supplied, questionType: 'single', imageUrl: null, analyzing: false,
  analysisResult: null, analysisError: '', streamingResponse: '', streamingReasoning: '', reasoningContent: '',
})
beforeEach(() => {
  vi.clearAllMocks(); state.inputs.length = 0; state.settings.questionCustomPrompt = ''
  state.selected.value = [state.models[0]]
  state.summaries.value = []
  state.respond.mockReset().mockReturnValue('ANSWER: 2')
  vi.stubGlobal('window', { clearInterval, setInterval })
  clearAllRequestRuntimeState(); requestLogs.value = []
  vi.mocked(fetchQuestionImageBase64).mockImplementation(async url => images[urls.indexOf(url)])
})
afterEach(() => { clearAllRequestRuntimeState(); vi.unstubAllGlobals() })
it('OCS-on and OCS-off produce the same multimodal input, and local answers are restored before callback', async () => {
  requestLogs.value = [{ id: 'local', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: question('选出正确图形', `A. ${urls[0]}\n说明一\nB. ${urls[1]}\n说明二`) }]
  const preview = buildQuestionImagePreview(requestLogs.value[0].urlQuestion!)
  await analyzeUrlQuestion('local'); await preview
  expect(fetchQuestionImageBase64).toHaveBeenCalledTimes(2)
  const localAnswer = JSON.parse(vi.mocked(sendModelResponseToBackend).mock.calls[0][1])
  expect(localAnswer.answer).toBe(`${urls[1]}\n说明二`)
  requestLogs.value.push({ id: 'ocs', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: question('选出正确图形', 'A. [图片1]\n说明一\nB. [图片2]\n说明二', images) })
  await analyzeUrlQuestion('ocs')
  expect(state.inputs).toHaveLength(2)
  expect(state.inputs[0]).toEqual(state.inputs[1])
  expect(fetchQuestionImageBase64).toHaveBeenCalledTimes(2)
  expect(JSON.parse(vi.mocked(sendModelResponseToBackend).mock.calls[1][1]).answer).toBe('[图片2]\n说明二')
})
it('failed local image download never calls the model and is reported as failure', async () => {
  vi.mocked(fetchQuestionImageBase64).mockRejectedValue(new Error('denied'))
  requestLogs.value = [{ id: 'failed', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: question(urls[0], 'A. 一个选项\nB. 另一个选项') }]
  await analyzeUrlQuestion('failed')
  expect(state.inputs).toHaveLength(0)
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('failed', expect.stringContaining('图片下载或转换失败'), false)
})

it('uses question metadata even when the model event arrives before its request log', async () => {
  await handleUrlQuestionRequest('late', '题干\n__OPTIONS__:A. [图片1]\nB. [图片2]', images)
  requestLogs.value.push({ id: 'late', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    requestBody: JSON.stringify({ type: 'multiple', title: '原题', options: '原选项', has_images: true }) })
  await vi.waitFor(() => expect(sendModelResponseToBackend).toHaveBeenCalled(), { timeout: 1500, interval: 10 })
  expect(requestLogs.value[0].urlQuestion?.questionType).toBe('multiple')
  expect(JSON.stringify(state.inputs[0])).toContain('多选题')
  expect(fetchQuestionImageBase64).not.toHaveBeenCalled()
})

it('keeps the backend active while legacy images are still downloading', async () => {
  let finish: (image: string) => void
  vi.mocked(fetchQuestionImageBase64).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  requestLogs.value = [{ id: 'slow', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: question(urls[0], 'A. 第一项\nB. 第二项') }]
  const task = analyzeUrlQuestion('slow')
  expect(sendModelProgressToBackend).toHaveBeenCalledWith('slow', expect.stringContaining('准备图片'))
  expect(state.inputs).toHaveLength(0)
  finish!(images[0]); await task
  expect(state.inputs).toHaveLength(1)
})

it('passes saved custom instructions to vision models without losing image content', async () => {
  state.settings.questionCustomPrompt = '按大学物理课程作答'
  requestLogs.value = [{ id: 'custom', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: question('图片题', 'A. [图片1]\nB. [图片2]', images) }]
  await analyzeUrlQuestion('custom')
  expect(state.inputs[0].messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining(state.settings.questionCustomPrompt) })
  expect(state.inputs[0].messages[1].content.filter(part => part.type === 'image_url')).toHaveLength(2)
})

const startImageQuestion = (local = false) => {
  requestLogs.value = [{ id: 'multi', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: local
      ? question('选出正确图形', `A. ${urls[0]}\nB. ${urls[1]}`)
      : question('选出正确图形', 'A. [图片1]\nB. [图片2]', images) }]
  return analyzeUrlQuestion('multi')
}

it('runs all selected vision models in parallel and summarizes only their answers with a text model', async () => {
  const [first, text, second] = state.models
  state.selected.value = [first, text, second]
  state.summaries.value = [text]
  vi.mocked(runSearchForRequest).mockResolvedValueOnce({ context: '共享资料' } as any)
  let finish!: (answer: string) => void
  state.respond.mockImplementation(id => {
    if (id === first.id) return new Promise(resolve => { finish = resolve })
    if (id === second.id) return '第二个分析\nANSWER: 2'
    return { content: '综合分析\nANSWER: B', reasoning_content: '总结思考' }
  })
  const task = startImageQuestion(true)
  await vi.waitFor(() => expect(state.inputs.map(i => i.model)).toEqual([first.id, second.id]))
  finish('第一个分析\nANSWER: 1')
  await task

  expect(fetchQuestionImageBase64).toHaveBeenCalledTimes(2)
  expect(runSearchForRequest).toHaveBeenCalledOnce()
  expect(state.inputs).toHaveLength(3)
  for (const input of state.inputs.slice(0, 2)) {
    const parts = input.messages[0].content
    expect(parts.filter(part => part.type === 'image_url').map(part => part.image_url.url)).toEqual(images)
    expect(parts[0].text).toBe('共享资料')
  }
  const summary = state.inputs[2].messages[0].content
  expect(typeof summary).toBe('string')
  for (const part of ['第一个分析', '第二个分析', '共享资料', '2. [图片2]', '单选题']) expect(summary).toContain(part)
  expect(summary).not.toContain('base64')
  expect(requestLogs.value[0].multiModelResponses?.map(entry => entry.modelId)).toEqual(['vision', 'vision2', 'summary:text'])
  expect(sendModelResponseToBackend).toHaveBeenCalledOnce()
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', JSON.stringify({ answer: urls[1] }), true, '总结思考')
  expect(sendModelProgressToBackend).toHaveBeenCalledWith('multi', 'summary-finished', expect.any(Array))
})

it('includes the original images for a vision summary, excludes failed calls and separates same-model streams', async () => {
  const [first, , second] = state.models
  state.selected.value = [first, second]
  state.summaries.value = [first]
  state.respond.mockImplementationOnce(async function* () {
    yield { reasoning_content: '分析思考', content: '候选分析' }
    yield { content: '\nANSWER: 2' }
  }).mockRejectedValueOnce(new Error('timeout')).mockReturnValueOnce('总结\nANSWER: 1')
  await startImageQuestion()
  const parts = state.inputs[2].messages[0].content
  expect(parts.filter(part => part.type === 'image_url')).toHaveLength(2)
  expect(parts.at(-1).text).toContain('候选分析')
  expect(parts.at(-1).text).not.toContain('超时')
  expect(requestLogs.value[0].multiModelResponses).toMatchObject([
    { modelId: 'vision', reasoningContent: '分析思考', response: '候选分析\nANSWER: 2', isLoading: false },
    { modelId: 'vision2', response: expect.stringContaining('超时'), isLoading: false },
    { modelId: 'summary:vision', response: '总结\nANSWER: 1', isLoading: false },
  ])
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', JSON.stringify({ answer: '[图片1]' }), true, '')
})

it.each(['disabled', 'failed', 'missing answer'])('votes by resolved option when summary is %s', async status => {
  state.selected.value = state.models
  if (status !== 'disabled') state.summaries.value = [state.models[1]]
  state.respond.mockReturnValueOnce('ANSWER: 1').mockReturnValueOnce('分析二\nANSWER: B').mockReturnValueOnce('分析三\nANSWER: 2')
  if (status === 'failed') state.respond.mockRejectedValueOnce(new Error('summary failed'))
  else state.respond.mockReturnValueOnce('没有给出答案')
  await startImageQuestion()
  expect(sendModelResponseToBackend).toHaveBeenCalledOnce()
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', JSON.stringify({ answer: '[图片2]' }), true, '')
  expect(heartbeatIntervals.size).toBe(0)
})

it('skips summary and leaves the request retryable on total failure', async () => {
  state.selected.value = state.models
  state.summaries.value = [state.models[1]]
  state.respond.mockRejectedValue(new Error('服务暂不可用'))
  await startImageQuestion()
  expect(state.inputs).toHaveLength(3)
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', expect.stringContaining('服务暂不可用'), false)
  expect(requestLogs.value[0].urlQuestion?.analyzing).toBe(false)
  state.respond.mockReturnValue('ANSWER: 1')
  await analyzeUrlQuestion('multi')
  expect(requestLogs.value[0].multiModelResponses).toHaveLength(4)
  expect(requestLogs.value[0].urlQuestion?.analysisError).toBe('')
})

it('does not send images to text-only answer models or call the summary alone', async () => {
  state.selected.value = [state.models[1]]
  state.summaries.value = [state.models[0]]
  await startImageQuestion()
  expect(state.inputs).toHaveLength(0)
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', expect.stringContaining('支持视觉'), false)
})

it('cancels all pending image calls without starting the summary or sending a final answer', async () => {
  state.selected.value = state.models
  state.summaries.value = [state.models[1]]
  state.respond.mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  }))
  const task = startImageQuestion()
  await vi.waitFor(() => expect(state.inputs).toHaveLength(3))
  cancelAllInFlightModelRequests()
  await task
  expect(state.inputs).toHaveLength(3)
  expect(sendModelResponseToBackend).not.toHaveBeenCalled()
  expect(heartbeatIntervals.size).toBe(0)
})

it('keeps the full analysis after the backend echoes the extracted answer', async () => {
  const response = '详细解题过程\nANSWER: 2'
  state.respond.mockReturnValue(response)
  await startImageQuestion()
  updateRequestDetailsWithModelResponse('multi', JSON.stringify({ answer: '[图片2]' }))
  expect(requestLogs.value[0].multiModelResponses?.[0].response).toBe(response)
})

it('counts the same set of multiple-choice options in different orders as one answer', async () => {
  state.selected.value = state.models
  state.respond.mockReturnValueOnce('ANSWER: 1').mockReturnValueOnce('ANSWER: B A').mockReturnValueOnce('ANSWER: 1 2')
  requestLogs.value = [{ id: 'multi', timestamp: 0, method: 'POST', path: '/query', ip: '', userAgent: '',
    urlQuestion: { ...question('多选', 'A. [图片1]\nB. [图片2]', images), questionType: 'multiple' } }]
  await analyzeUrlQuestion('multi')
  expect(sendModelResponseToBackend).toHaveBeenCalledWith('multi', JSON.stringify({ answer: '[图片2]###[图片1]' }), true, '')
})
