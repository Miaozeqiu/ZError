import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  finalModelResponseState: new Map<string, string>(),
  cancelledRequestIds: new Set<string>(),
  requestLogs: { value: [{ id: '1139', modelResponse: '对' }] },
  applyLocalRequestCompletion: vi.fn(),
  clearRequestHeartbeat: vi.fn(),
  updateMultiModelStreamingResponse: vi.fn(),
  call: vi.fn(),
}))
vi.mock('../../src/services/questionServer/runtime', () => ({
  ...state, isRequestCancelled: (id: string) => state.cancelledRequestIds.has(id),
}))
vi.mock('../../src/services/questionServer/serverRefs', () => ({ serverUrl: { value: 'http://localhost:3000' } }))
vi.mock('../../src/services/questionServer/deps', () => ({
  modelApi: {
    selectedTextModels: { value: [{ id: 'mock', displayName: 'mock' }] },
    selectedTextModel: { value: null },
    platforms: { value: [] },
  },
}))
vi.mock('../../src/services/questionServer/invoke', () => ({
  callModelWithStreaming: state.call,
  stripMarkdownCodeBlock: (text: string) => text,
  withModelRetry: (_id: string, _label: string, _enabled: boolean, run: () => Promise<string>) => run(),
}))
import { handleSameQuestionCheckRequest } from '../../src/services/questionServer/sameQuestion'

const payload = JSON.stringify({
  title: '连续性随机变量的分布函数一定连续。', options: '对\n错',
  candidates: [{ id: 42, question: '连续型随机变量的分布函数一定连续吗？' }],
})
const checkId = '1139#same-check'

beforeEach(() => {
  vi.clearAllMocks()
  state.cancelledRequestIds.clear()
  state.finalModelResponseState.clear()
  state.finalModelResponseState.set('1139', 'success')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ is_success: true }))))
})
afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['不同题', '{"same":false}', '{"same":false}'],
  ['命中候选', '{"same":true,"matched_id":42}', '{"same":true,"matched_id":42}'],
  ['无法解析', '未知', '{"same":false}'],
  ['模型调用失败', null, '{"same":false}'],
])('%s 时只回传判重结果，保留正式答案和完成状态', async (_, raw, expected) => {
  if (raw === null) state.call.mockRejectedValueOnce(new Error('timeout'))
  else state.call.mockResolvedValueOnce(raw)
  await handleSameQuestionCheckRequest(checkId, payload)
  expect(fetch).toHaveBeenCalledOnce()
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({
    request_id: checkId, content: expected, is_success: true,
  })
  expect(state.requestLogs.value[0].modelResponse).toBe('对')
  expect(state.applyLocalRequestCompletion).not.toHaveBeenCalled()
  expect([...state.finalModelResponseState]).toEqual([['1139', 'success']])
})

it('取消判重时不把取消当作不同题回传', async () => {
  state.call.mockImplementationOnce(async () => {
    state.cancelledRequestIds.add(checkId)
    throw new Error('cancelled')
  })
  await handleSameQuestionCheckRequest(checkId, payload)
  expect(fetch).not.toHaveBeenCalled()
  expect(state.cancelledRequestIds.has(checkId)).toBe(false)
})
