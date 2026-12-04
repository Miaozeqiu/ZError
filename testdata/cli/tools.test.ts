import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
const f = vi.hoisted(() => ({ session: undefined as AgentChatSession | undefined, aborts: new Map(), execute: vi.fn(), catalog: vi.fn() }))
vi.mock('../../src/services/cli/catalog', () => ({ cliToolCatalog: f.catalog }))
vi.mock('../../src/services/agent/executeChatTool', () => ({ executeChatTool: f.execute }))
vi.mock('../../src/services/agent/hostToolRunner', () => ({ createHostToolRunner: () => vi.fn() }))
vi.mock('../../src/services/agent/browserControlGate', () => ({ createBrowserControlGate: () => ({ liveContext: async () => '', runTool: async (_call, run) => run(0) }) }))
vi.mock('../../src/services/agent/agentBrowser', () => ({ ensureAgentBrowser: async () => 'tab', bindChatBrowser: vi.fn(), browserIdsForChat: () => ['tab'] }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => '', listAppBrowsers: () => [{ id: 'tab' }] }))
vi.mock('../../src/services/agent/agentApproval', () => ({ agentApprovalState: {} }))
vi.mock('../../src/services/agent/chatToolContextFactory', () => ({ createChatToolContext: async () => ({}) }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async value => value }))
vi.mock('../../src/services/agent/chatStore', () => ({
  chatStoreReady: Promise.resolve(), liveSession: () => f.session, chatAborts: f.aborts,
  flushChatCheckpoint: async () => {},
  patchMessage: (_sid, mid, patch) => Object.assign(f.session!.messages.find(message => message.id === mid)!, patch),
  patchStep: (_sid, mid, id, patch) => Object.assign(f.session!.messages.find(message => message.id === mid)!.steps.find(step => step.id === id)!, patch),
}))
import { startCliTool } from '../../src/services/cli/tools'
import { toolHandlers } from '../../src/services/cli/handlers/tools'

beforeEach(() => {
  vi.clearAllMocks(); f.aborts.clear()
  f.session = { id: 'session', title: '工具测试', messages: [], browserId: 'tab', createdAt: 1, updatedAt: 1 }
  f.catalog.mockResolvedValue([{ type: 'function', function: { name: 'browser_get_page', parameters: { type: 'object' } } }])
})

it.each([
  { ok: true, snapshot: '<div>完整页面回执</div>', url: 'https://example.test' },
  { ok: false, reason: 'verification_required', error: '请先核对页面', operations: [{ id: 'op' }] },
])('CLI 工具回执存入步骤，聊天正文为空，tools.result 保留原协议：$ok', async result => {
  f.execute.mockResolvedValue(JSON.stringify(result))
  const accepted = await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe(result.ok ? 'done' : 'failed'))
  expect(f.session!.messages[0]).toMatchObject({ kind: 'tool', content: '', steps: [{ name: 'browser_get_page', status: result.ok ? 'done' : 'failed' }] })
  const receipt = JSON.parse(f.session!.messages[0].steps[0].result!)
  expect(receipt).toMatchObject(result)
  expect(await toolHandlers['tools.result']({ id: 'session', messageId: accepted.messageId })).toMatchObject({ result })
  expect((await toolHandlers['tools.result']({ id: 'session', messageId: accepted.messageId })).result).toEqual(receipt)
})

it('异常和中断也结束步骤，旧版 tools.result 仍能读取正文回执', async () => {
  f.execute.mockRejectedValue(new Error('页面连接中断'))
  const accepted = await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('failed'))
  expect(f.session!.messages[0].steps[0]).toMatchObject({ status: 'failed', detail: '页面连接中断' })
  f.session!.messages[0].kind = undefined
  f.session!.messages[0].content = '{"ok":true,"legacy":true}'
  expect(await toolHandlers['tools.result']({ id: 'session', messageId: accepted.messageId })).toMatchObject({ result: { ok: true, legacy: true } })
})

it('接受任务后工具被移除时返回明确的未执行回执，不记为结果未知', async () => {
  f.catalog.mockResolvedValueOnce([{ type: 'function', function: { name: 'browser_get_page', parameters: { type: 'object' } } }])
    .mockResolvedValue([])
  await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('failed'))
  const message = f.session!.messages[0]
  expect(JSON.parse(message.steps[0].result!)).toMatchObject({ ok: false, reason: 'invalid', dispatched: false })
  expect(message.run!.operations).toEqual([])
  expect(f.execute).not.toHaveBeenCalled()
})
