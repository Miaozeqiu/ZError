// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import ModelResponseHint from '../../src/components/ui/ModelResponseHint.vue'
import ModelTestDialog from '../../src/views/settings/ModelSettings/ModelTestDialog.vue'

let app: App | undefined
let root: HTMLElement
beforeEach(() => { root = document.createElement('div'); document.body.append(root) })
afterEach(() => { app?.unmount(); app = undefined; root.remove() })

it('模型测试中的 402 错误显示余额处理提示，同时保留原始请求信息', async () => {
  const error = '测试失败: HTTP 402: Insufficient Balance (request_id: synthetic-request-id)'
  app = createApp({ render: () => h(ModelTestDialog, {
    visible: true, modelName: '测试模型', testing: false, testResult: null, testError: error,
    metrics: null, streamingResponse: '', streamingReasoning: '',
  }) })
  app.mount(root); await nextTick()
  expect(root.querySelector('.test-error')?.textContent).toBe(error)
  expect(root.querySelector('.model-response-hint')?.textContent).toContain('模型服务余额或额度不足')
  expect(root.querySelector('.model-response-hint')?.textContent).toContain('对应模型服务平台')
  expect(root.querySelector('.model-response-hint')?.textContent).toContain('切换其他可用模型')
})

it.each(['HTTP 402: Payment Required', 'Insufficient Balance', 'insufficient_quota', 'insufficient credits', '账户余额不足', '模型额度不足'])(
  '常见余额错误显示中文说明：%s', message => {
    app = createApp({ render: () => h(ModelResponseHint, { message }) }); app.mount(root)
    expect(root.textContent).toContain('模型服务余额或额度不足')
  },
)

it.each([
  ['HTTP 401: Unauthorized', 'API Key 无效'],
  ['HTTP 404: model not found', '找不到模型接口或指定模型'],
  ['HTTP 500: server error (request_id: synthetic-402-id)', ''],
])('保留已有错误提示，不根据请求 ID 误报余额不足：%s', (message, expected) => {
  app = createApp({ render: () => h(ModelResponseHint, { message }) }); app.mount(root)
  if (expected) expect(root.textContent).toContain(expected)
  else expect(root.querySelector('.model-response-hint')).toBeNull()
})

it.each(['HTTP 402: 题库次数不足', 'HTTP 402: 积分不足'])('额度不足统一显示积分，不展示结算实现：%s', message => {
  app = createApp({ render: () => h(ModelResponseHint, { message }) }); app.mount(root)
  expect(root.textContent).toContain('积分不足')
  expect(root.textContent).not.toMatch(/次数|预占|结算/)
})
