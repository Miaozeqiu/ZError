import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
const f = vi.hoisted(() => ({ session: undefined as AgentChatSession | undefined, aborts: new Map(), execute: vi.fn(), catalog: vi.fn(), checkpoint: vi.fn(async () => {}), installed: vi.fn() }))
vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: f.installed }))
vi.mock('../../src/services/cli/catalog', () => ({ cliToolCatalog: f.catalog }))
vi.mock('../../src/services/agent/executeChatTool', () => ({ executeChatTool: f.execute }))
vi.mock('../../src/services/agent/hostToolRunner', () => ({ createHostToolRunner: () => vi.fn() }))
vi.mock('../../src/services/agent/browserControlGate', () => ({ createBrowserControlGate: () => ({ liveContext: async () => '', runTool: async (_call, run) => run(0) }) }))
vi.mock('../../src/services/agent/agentBrowser', () => ({ ensureAgentBrowser: async () => 'tab', bindChatBrowser: vi.fn(), browserIdsForChat: () => ['tab'], retainCliBrowser: vi.fn() }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => '', listAppBrowsers: () => [{ id: 'tab' }] }))
vi.mock('../../src/services/agent/chatLogin', () => ({ chatLoginRequests: new Map(), pendingWebsiteVerification: new Set() }))
vi.mock('../../src/services/agent/chatToolContextFactory', () => ({ createChatToolContext: async () => ({}) }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async value => value }))
vi.mock('../../src/services/agent/chatStore', () => ({
  chatStoreReady: Promise.resolve(), liveSession: () => f.session, chatAborts: f.aborts,
  flushChatCheckpoint: f.checkpoint,
  patchMessage: (_sid, mid, patch) => Object.assign(f.session!.messages.find(message => message.id === mid)!, patch),
  patchStep: (_sid, mid, id, patch) => Object.assign(f.session!.messages.find(message => message.id === mid)!.steps.find(step => step.id === id)!, patch),
}))
import { startCliTool } from '../../src/services/cli/tools'
import { toolHandlers } from '../../src/services/cli/handlers/tools'
import { pendingAgentApproval, requestAgentApproval, resolveAgentApproval } from '../../src/services/agent/agentApproval'

beforeEach(() => {
  vi.clearAllMocks(); f.aborts.clear(); f.installed.mockReset(); f.checkpoint.mockReset()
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

it('已打开标签的纯查询只在回执保存后完成，写入失败不会提前报告成功', async () => {
  let release!: () => void
  f.checkpoint.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  f.execute.mockResolvedValue('{"ok":true,"snapshot":"page"}')
  await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.checkpoint).toHaveBeenCalledTimes(1))
  expect(f.execute).toHaveBeenCalledOnce()
  expect(f.session!.messages[0].status).toBe('streaming')
  release()
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('done'))
  expect(f.checkpoint).toHaveBeenCalledOnce()
  f.checkpoint.mockRejectedValueOnce(new Error('disk full'))
  await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[1].status).toBe('failed'))
  expect(f.session!.messages[1].error).toBe('disk full')
})

it.each([
  {commands:['document.list','document.query'], initial:0},
  {commands:['document.query','document.click'], initial:1},
  {commands:['model.generate'], initial:1},
  {commands:[], initial:1},
])('根据安装包声明区分只读与可写工具 $commands', async ({commands, initial}) => {
  const name = 'browser_site_academy__outline'
  f.catalog.mockResolvedValue([{ type: 'function', function: {name,parameters:{type:'object'}} }])
  f.installed.mockReturnValue({ tool:{commands} })
  f.execute.mockImplementation(async () => {
    expect(f.checkpoint).toHaveBeenCalledTimes(initial)
    return '{"ok":true}'
  })
  await startCliTool({sessionId:'session',name,args:{}},{assertActive:async()=>{}})
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('done'))
  expect(f.checkpoint).toHaveBeenCalledTimes(initial+1)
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

it.each([['needs_review', 'blocked'], ['continue', 'incomplete']] as const)(
  '尚有网站检查点时保留工具回执，并把 %s 报告为 %s',
  async (status, outcome) => {
    const name = 'browser_site_academy__lesson_study'
    f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
    const result = { ok: true, workflow_id: 'checkpoint', workflowPending: true, result: { status } }
    f.execute.mockResolvedValue(JSON.stringify(result))
    const accepted = await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
    await vi.waitFor(() => expect(f.session!.messages[0]).toMatchObject({
      status: 'done', taskOutcome: outcome, run: { status: 'blocked' },
    }))
    expect(await toolHandlers['tools.result']({ id: 'session', messageId: accepted.messageId })).toMatchObject({ result })
  },
)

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

it('其他会话的确认不能覆盖 CLI 等待状态，确认后只继续本次任务', async () => {
  f.execute.mockImplementationOnce(async () => {
    const allowed = await requestAgentApproval({ sessionId: 'session', title: '保存本地经验', kind: 'write_skill' })
    return JSON.stringify({ ok: allowed })
  })
  const { agentHandlers } = await import('../../src/services/cli/handlers/agent')
  const accepted = await startCliTool({ sessionId: 'session', name: 'browser_get_page', args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].run?.status).toBe('waiting_user'))
  const other = requestAgentApproval({ sessionId: 'other', title: '另一项', kind: 'write_skill' })
  const status = () => agentHandlers['agent.status']({ id: 'session', messageId: accepted.messageId })
  expect(await status()).toMatchObject({ awaitingApproval: true, status: 'waiting_user' })
  resolveAgentApproval('session', pendingAgentApproval('session')!.id, true)
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('done'))
  expect(await status()).toMatchObject({ awaitingApproval: false, status: 'completed' })
  resolveAgentApproval('other', pendingAgentApproval('other')!.id, false)
  await expect(other).resolves.toBe(false)
})
