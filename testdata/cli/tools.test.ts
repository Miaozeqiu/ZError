import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
const f = vi.hoisted(() => ({ url: 'https://example.test/edit', revision: 0, document: vi.fn(), session: undefined as AgentChatSession | undefined, aborts: new Map(), execute: vi.fn(), catalog: vi.fn(), checkpoint: vi.fn(async () => {}), installed: vi.fn() }))
vi.mock('../../src/services/agent/websiteRepository', () => ({ installedWebsiteRuntimeTool: f.installed }))
vi.mock('../../src/services/cli/catalog', () => ({ cliToolCatalog: f.catalog }))
vi.mock('../../src/services/agent/executeChatTool', () => ({ executeChatTool: f.execute }))
vi.mock('../../src/services/agent/hostToolRunner', () => ({ createHostToolRunner: () => vi.fn() }))
vi.mock('../../src/services/agent/browserControlGate', () => ({ createBrowserControlGate: () => ({ liveContext: async () => '', runTool: async (_call, run) => run(0) }) }))
vi.mock('../../src/services/agent/agentBrowser', () => ({ ensureAgentBrowser: async () => 'tab', bindChatBrowser: vi.fn(), browserIdsForChat: () => ['tab'], retainCliBrowser: vi.fn() }))
vi.mock('../../src/services/browser/control', () => ({ browserControlRevision: () => f.revision }))
vi.mock('../../src/services/browser/eval', () => ({ evalBrowserViewMain: f.document }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => f.url, listAppBrowsers: () => [{ id: 'tab' }] }))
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
  f.url = 'https://example.test/edit'; f.revision = 0
  f.document.mockReset().mockResolvedValue({ url: f.url, started: 100 })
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

it('凭原对话、消息和步骤读取完整站点只读回执。不能跨标签、猜测步骤或重跑工具', async () => {
  const receipt = { ok: true, observed: true, read_only: true, observation_id: 'step', observed_browser_id: 'tab',
    repository: { sha256: 'a'.repeat(64) } }
  const body = { ...receipt, result: { text: '读页'.repeat(3200) } }
  const step = { id: 'step', kind: 'tool' as const, status: 'done' as const, startedAt: 1, name: 'browser_site_demo__inspect',
    label: '', result: JSON.stringify(body), receipt }
  const user = { id: 'session', messageId: 'message', stepId: 'step' }
  const get = toolHandlers['tools.result']
  f.session!.messages.push({ id: user.messageId, role: 'assistant', status: 'done', content: '模型回复', steps: [step] })
  expect(await get(user)).toMatchObject({ ...user, name: step.name, status: 'done', result: body })
  expect(await get({ id: 'session', messageId: 'message' })).toMatchObject({ result: '模型回复' })
  for (const patch of [{ id: 'elsewhere' }, { messageId: 'other' }, { messageId: undefined }, { stepId: 'other' }, { stepId: '' }]) {
    await expect(get({ ...user, ...patch })).rejects.toThrow()
  }
  const message = f.session!.messages[0]
  for (const patch of [{ read_only: false }, { authentication_only: true }, { observed_browser_id: 'other' },
    { observation_id: 'previous' }, { result: { challenge: true } }, { denied: true }]) {
    message.steps = [{ ...step, receipt: { ...receipt, ...patch } }]
    await expect(get(user)).rejects.toThrow()
  }
  for (const patch of [{ truncated: true }, { sensitive: true }, { repository: {} }, { read_only: false }, { observed: false }]) {
    message.steps = [{ ...step, result: JSON.stringify({ ...body, ...patch }) }]
    await expect(get(user)).rejects.toThrow()
  }
  message.steps = [step, step]
  await expect(get(user)).rejects.toThrow()
  message.steps = [step]
  message.status = 'streaming'
  await expect(get(user)).rejects.toThrow()
  expect(f.execute).not.toHaveBeenCalled()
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

// Each tools.run starts another controller. Only the same live session may
// carry an observation to the next call, without putting its text in run.
async function recoverAcrossCalls(status: string) {
  const names = ['browser_click', 'browser_get_page', 'browser_verify_operation', 'browser_run_status']
  f.catalog.mockResolvedValue(names.map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } })))
  f.execute.mockResolvedValueOnce('{"ok":false,"error":"network","dispatched":true}')
    .mockResolvedValueOnce(JSON.stringify({ ok: true, url: f.url, snapshot: '- status "' + status + '"' }))
  const call = async (name: string, args = {}) => {
    const accepted = await startCliTool({ sessionId: 'session', name, args }, { assertActive: async () => {} })
    await vi.waitFor(() => expect(f.aborts.size).toBe(0))
    const message = f.session!.messages.find(row => row.id === accepted.messageId)!
    expect(JSON.stringify(message.run)).not.toContain(status)
    return JSON.parse(message.steps[0].result!)
  }
  const lost = await call('browser_click')
  const read = await call('browser_get_page')
  expect(read.pendingOperations[0].id).toBe(lost.operation_id)
  expect(read.observation_id).toBeTruthy()
  const check = (evidence: string, outcome: string) => call('browser_verify_operation', {
    operation_id: lost.operation_id, observation_id: read.observation_id, evidence, outcome,
  })
  return { call, check }
}

it.each([
  ['草稿尚未保存', 'not_completed', 'not_completed'],
  ['订单已提交', 'completed', 'verified'],
])('CLI 单独读取后可登记真实回执 %s，中间查询状态不丢证据', async (text, outcome, expected) => {
  const { call, check } = await recoverAcrossCalls(text)
  expect((await call('browser_run_status')).run.operations[0].state).toBe('uncertain')
  expect(await check(text, outcome)).toMatchObject({ ok: true, outcome })
  expect((await call('browser_run_status')).run.operations[0].state).toBe(expected)
  expect(f.document).toHaveBeenCalledTimes(2)
  expect(f.execute).toHaveBeenCalledTimes(2)
})

it.each(['换标签', '换页', '接管', '过期', '重新加载会话', '伪造引文', '相反结论', '读取失败',
  '单页路由变化', '同网址重载', '读取文档失败', '文档标识为空'])(
  'CLI 不能用不匹配的回执解锁重试 %s', async change => {
    const { call, check } = await recoverAcrossCalls('草稿已保存')
    const now = Date.now()
    try {
      if (change === '换标签') f.session!.browserId = 'other'
      if (change === '换页') f.url += '/different'
      if (change === '接管') f.revision++
      if (change === '单页路由变化') f.document.mockResolvedValueOnce({ url: f.url + '#updated', started: 100 })
      if (change === '同网址重载') f.document.mockResolvedValueOnce({ url: f.url, started: 200 })
      if (change === '读取文档失败') f.document.mockRejectedValueOnce(new Error('document lost'))
      if (change === '文档标识为空') f.document.mockResolvedValueOnce({ url: f.url, started: null })
      if (change === '过期') vi.spyOn(Date, 'now').mockReturnValue(now + 120_001)
      if (change === '重新加载会话') f.session = JSON.parse(JSON.stringify(f.session))
      if (change === '读取失败') {
        f.execute.mockResolvedValueOnce('{"ok":false,"error":"network"}')
        await call('browser_get_page')
      }
      const response = await check(change === '伪造引文' ? '草稿尚未保存' : '草稿已保存',
        change === '相反结论' || change === '伪造引文' ? 'not_completed' : 'completed')
      expect(response).toMatchObject({ ok: false, dispatched: false, reason: 'verification_required' })
      expect((await call('browser_click')).dispatched).toBe(false)
      expect(f.execute).toHaveBeenCalledTimes(change === '读取失败' ? 3 : 2)
      expect(f.session!.messages.at(-1)!.run!.operations[0].state).toBe('uncertain')
    } finally {
      vi.restoreAllMocks()
    }
  },
)

// The first durable checkpoint for a primitive action should already include
// the pending operation. Its acknowledgement is still a dispatch barrier.
it.each(['browser_type', 'browser_select_option', 'browser_scroll'])(
  '现有标签的 %s 先落盘待执行记录，再执行、保存回执并确认完成', async name => {
    f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
    const events: string[] = []
    let release!: () => void
    const started = new Promise<void>(resolve => { release = resolve })
    f.checkpoint.mockImplementation(async () => {
      const run = f.session!.messages[0].run!
      events.push(run.status === 'completed' ? 'completed' : run.operations.at(-1)?.state || 'empty')
      if (events.length === 1) await started
    })
    f.execute.mockImplementation(async () => { events.push('execute'); return '{"ok":true,"dispatched":true}' })
    await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
    await vi.waitFor(() => expect(f.checkpoint).toHaveBeenCalledOnce())
    expect(f.execute).not.toHaveBeenCalled()
    release()
    await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('done'))
    expect(events).toEqual(['pending', 'execute', 'dispatched', 'completed'])
    expect(f.session!.messages[0].run!.usage.actionCheckpoints).toBe(2)
    expect(f.document).not.toHaveBeenCalled()
  },
)

it('待执行记录未落盘时不发送网页操作', async () => {
  const name = 'browser_type'
  f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
  f.checkpoint.mockRejectedValueOnce(new Error('disk full'))
  await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('failed'))
  expect(f.execute).not.toHaveBeenCalled()
  expect(f.session!.messages[0].error).toBe('disk full')
  expect(f.session!.messages[0].run!.operations).toEqual([])
})

it('等待操作记录时取消任务，不发送输入', async () => {
  const name = 'browser_type'
  f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
  let resume!: () => void
  f.checkpoint.mockImplementationOnce(() => new Promise<void>(resolve => { resume = resolve }))
  await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.checkpoint).toHaveBeenCalledOnce())
  f.aborts.get('session')!.abort()
  resume()
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('stopped'))
  expect(f.execute).not.toHaveBeenCalled()
})

it.each([2, 3])('第 %i 次写入失败后不报告成功或重放操作', async failure => {
  const name = 'browser_type'
  f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
  f.execute.mockResolvedValue('{"ok":true,"dispatched":true}')
  let count = 0
  f.checkpoint.mockImplementation(async () => { if (++count === failure) throw new Error('not acknowledged') })
  await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('failed'))
  expect(f.execute).toHaveBeenCalledOnce()
  expect(f.session!.messages[0].error).toBe('not acknowledged')
})

it('原标签已关闭时，准备浏览器之前仍需保存初始状态', async () => {
  const name = 'browser_type'
  f.session!.browserId = 'closed-tab'
  f.catalog.mockResolvedValue([{ type: 'function', function: { name, parameters: { type: 'object' } } }])
  f.checkpoint.mockImplementationOnce(async () => {
    expect(f.session!.messages[0].run!.operations).toEqual([])
    throw new Error('initial save')
  })
  await startCliTool({ sessionId: 'session', name, args: {} }, { assertActive: async () => {} })
  await vi.waitFor(() => expect(f.session!.messages[0].status).toBe('failed'))
  expect(f.execute).not.toHaveBeenCalled()
  expect(f.session!.messages[0].error).toBe('initial save')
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
