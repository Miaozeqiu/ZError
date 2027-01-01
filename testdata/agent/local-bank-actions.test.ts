// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { pendingAgentApproval, resolveAgentApproval } from '../../src/services/agent/agentApproval'
import { describeActivity } from '../../src/services/agent/activity'
import { folderToolHandlers } from '../../src/services/agent/toolHandlers/folder'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import { FOLDER_QUESTION_TOOLS } from '../../src/services/agent/toolDefs/folderQuestionTools'
import { loadAgentTools, modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { createTurnToolPolicy } from '../../src/services/agent/toolPolicy'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const api = vi.hoisted(() => ({
  getQuestionsByIds: vi.fn(), updateQuestion: vi.fn(), controlQuestionServer: vi.fn(), readQuestionServer: vi.fn(), readQuestionServerConfig: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: api }))
vi.mock('../../src/services/questionServer/control', () => api)
beforeEach(() => vi.resetAllMocks())

const run = async (name: string, args: Record<string, unknown>, cliAction?: 'start' | 'stop') => JSON.parse(await folderToolHandlers[name]({
  call: { id: 'call', name, arguments: JSON.stringify(args) }, args,
  ctx: { abort: new AbortController().signal, cliServerCall: cliAction ? { id: 'call', action: cliAction } : undefined } as ChatToolContext,
}))
const visible = (content: string) => modelAgentTools([...PRACTICE_QUIZ_TOOLS, ...FOLDER_QUESTION_TOOLS],
  null, { content }).map(tool => tool.function.name)

it.each([['config', false], ['ocs_json', true]] as const)('配置查询 %s 一次读回状态，兼容旧工具且不触发控制', async (action, json) => {
  api.readQuestionServerConfig.mockResolvedValue({ running: false, configured_port: 7654 })
  const result = await run('question_server', { action })
  expect(result).toMatchObject({ ok: true, running: false, configured_port: 7654, changed: false })
  expect(api.readQuestionServerConfig).toHaveBeenCalledExactlyOnceWith(json)
  expect(describeActivity('question_server', { action }, 'done', result).label).toContain('配置')
  expect(await run('get_question_server_config', { include_json: json })).toEqual(result)
  expect(api.readQuestionServer).not.toHaveBeenCalled()
  expect(api.controlQuestionServer).not.toHaveBeenCalled()
})

it('首轮保留服务与显式加载入口，题号或题量不自动选择写入工具', () => {
  expect(visible('本地一共有 42 题吗？')).not.toContain('update_question')
  expect(visible('启动下题库服务')).toContain('question_server')
  expect(visible('我的 OCS 端口是多少')).toContain('question_server')
  expect(visible('帮我查校园题库服务状态')).toContain('question_server')
  const tools = [...PRACTICE_QUIZ_TOOLS, ...FOLDER_QUESTION_TOOLS]
  const requests = ['把本地第 42 题的答案改成 B', '本地第 42 题，B 才对', '一共有 42 题吗', '¿Cuántas preguntas hay?']
  for (const text of requests) expect(visible(text)).toEqual(visible('你好'))
  expect(JSON.parse(loadAgentTools(tools, ['本地查题', '本地存题'])).loaded)
    .toEqual(expect.arrayContaining(['list_questions', 'search_questions', 'update_question']))
  expect(visible('修改校园题库的题干')).not.toContain('update_question')
  expect(visible('网页作业答案改成 B')).not.toContain('update_question')
})

it('本地题目的推荐跟随文件夹和实际查询回执，消息里的编号不能代替回执', () => {
  const tools = [...PRACTICE_QUIZ_TOOLS, ...FOLDER_QUESTION_TOOLS]
  const shown = (name: string, result: unknown, status = 'done') => modelAgentTools(tools, { messages: [
    { role: 'assistant', status: 'done', steps: [{ kind: 'tool', name, status, result: JSON.stringify(result) }] },
    { role: 'user', content: '就刚才那条，B 才对' },
  ] } as any).map(tool => tool.function.name)
  expect(visible('question_id=42, B please')).not.toContain('update_question')
  expect(visible('本地第 42 题，B 才对')).not.toContain('update_question')
  expect(visible('campus_question_id=42, B please')).not.toContain('update_question')
  expect(visible('本机题库服务的 3000 端口开着吗')).not.toContain('update_question')
  const folder = { kind: 'folder' as const, folderId: 7, fileName: '数学', filePath: 'folder:7' }
  expect(modelAgentTools(tools, null, { content: '这里呢', attachments: [folder] }).map(t => t.function.name))
    .toEqual(expect.arrayContaining(['list_questions', 'search_questions']))
  expect(shown('list_questions', { id: 42, text: '题目' })).toContain('update_question')
  const result = { questions: [{ id: 42 }] }
  expect(shown('search_questions', result)).toContain('update_question')
  expect(shown('list_campus_questions', result)).not.toContain('update_question')
  expect(shown('list_questions', result, 'failed')).not.toContain('update_question')
  expect(shown('list_questions', { questions: [] })).not.toContain('update_question')
})

it.each(['启动下本机的题库服务吧', '给我把题库服务关掉', '给我把题库服务关闭', '现在把题库服务停掉', '我电脑上给搜题软件用的那个小服务还在跑没？', 'can you turn it on?', '那我的呢'])('常用工具无需匹配特定句式 %s', text => {
  expect(visible(text)).toContain('question_server')
})

it('启停操作由实际动作触发确认，拒绝和同意均保留动作与状态', async () => {
  const ctx = { sessionId: 'chat', abort: new AbortController().signal } as ChatToolContext
  const start = () => folderToolHandlers.question_server({ args: { action: 'start' }, ctx, call: { name: 'question_server', id: 'id', arguments: '{"action":"start"}' } })
  api.readQuestionServer.mockResolvedValue({ running: false })
  api.controlQuestionServer.mockResolvedValue({ running: true })
  for (const approved of [false, true]) {
    const output = start()
    await vi.waitFor(() => expect(pendingAgentApproval('chat')?.kind).toBe('question_server'))
    const req = pendingAgentApproval('chat')!
    expect(req.serverAction).toBe('start')
    expect(req.title).toContain('启动')
    expect(api.controlQuestionServer).not.toHaveBeenCalled()
    resolveAgentApproval('chat', req.id, approved)
    const result = JSON.parse(await output)
    expect(result).toMatchObject({ action: 'start', changed: approved, ok: approved })
    if (!approved) {
      expect(result).toMatchObject({ denied: true, running: false })
      expect(describeActivity('question_server', {}, 'failed', result).label).toContain('启动')
    }
  }
  expect(api.controlQuestionServer).toHaveBeenCalledTimes(1)
})

it('确认期间已从主界面启动则只回传现状，不做第二次启动', async () => {
  const ctx = { sessionId: 'chat', abort: new AbortController().signal } as ChatToolContext
  api.readQuestionServer.mockResolvedValueOnce({ running: false }).mockResolvedValueOnce({ running: true, port: 3500 })
  const pending = folderToolHandlers.question_server({ args: { action: 'start' }, ctx,
    call: { id: 'start', name: 'question_server', arguments: '{"action":"start"}' } })
  await vi.waitFor(() => expect(pendingAgentApproval('chat')).toBeDefined())
  resolveAgentApproval('chat', pendingAgentApproval('chat')!.id, true)
  expect(JSON.parse(await pending)).toMatchObject({ running: true, port: 3500, changed: false })
  expect(api.controlQuestionServer).not.toHaveBeenCalled()
})

it('停止任务会撤销待确认的启停请求，子任务或不同调用不能继承授权', async () => {
  const abort = new AbortController()
  const call = { name: 'question_server', id: 'current', arguments: '{"action":"stop"}' }
  const stop = (overrides = {}) => folderToolHandlers.question_server({
    call, args: { action: 'stop' }, ctx: { sessionId: 'chat', abort: abort.signal, ...overrides } as ChatToolContext,
  })
  api.readQuestionServer.mockResolvedValue({ running: true })
  expect(JSON.parse(await stop({ parentSessionId: 'parent' }))).toMatchObject({ denied: true })
  expect(JSON.parse(await stop({ cliServerCall: { id: 'previous', action: 'stop' } }))).toMatchObject({ denied: true })
  const output = stop()
  await vi.waitFor(() => expect(pendingAgentApproval('chat')?.title).toContain('停止'))
  expect(pendingAgentApproval('chat')?.serverAction).toBe('stop')
  abort.abort()
  await expect(output).rejects.toMatchObject({ name: 'AbortError' })
  expect(pendingAgentApproval('chat')).toBeUndefined()
  expect(api.controlQuestionServer).not.toHaveBeenCalled()
})

it('服务状态可直接读取，重复启动不重连，启停失败不能报成功', async () => {
  api.readQuestionServer.mockResolvedValue({ running: true, port: 3000 })
  expect(await run('question_server', { action: 'stop', confirm: true })).toMatchObject({ denied: true })
  expect(await run('question_server', { action: 'stop' }, 'start')).toMatchObject({ denied: true })
  for (const action of ['status', 'start'] as const) {
    expect(await run('question_server', { action })).toMatchObject({ ok: true, running: true, port: 3000, changed: false })
  }
  expect(api.controlQuestionServer).not.toHaveBeenCalled()
  api.controlQuestionServer.mockResolvedValueOnce({ running: true }).mockResolvedValueOnce({ running: false })
  expect(await run('question_server', { action: 'stop' }, 'stop')).toMatchObject({ ok: false })
  expect(await run('question_server', { action: 'stop' }, 'stop')).toMatchObject({ ok: true, changed: true, running: false })
  api.readQuestionServer.mockResolvedValue({ running: false })
  api.controlQuestionServer.mockResolvedValue({ running: true, url: 'http://127.0.0.1:3000' })
  expect(await run('question_server', { action: 'start' }, 'start')).toMatchObject({ ok: true, running: true, changed: true })
})

const row = { id: 42, folder_id: 7, question: '原题', answer: 'A', options: '甲\n乙', question_type: '单选题' }
it('改题只写入指定字段，读回核实，重复请求不再写入', async () => {
  api.getQuestionsByIds.mockResolvedValueOnce([row]).mockResolvedValue([{ ...row, answer: 'B' }])
  const args = { question_id: 42, folder_id: 7, answer: 'B' }
  expect(await run('update_question', args)).toMatchObject({ ok: true, updated: 1, changed: ['answer'] })
  expect(api.updateQuestion).toHaveBeenCalledWith(42, { answer: 'B' })
  expect(api.getQuestionsByIds).toHaveBeenCalledTimes(2)
  expect(await run('update_question', args)).toMatchObject({ ok: true, updated: 0 })
  expect(api.updateQuestion).toHaveBeenCalledTimes(1)
})

it('题干、题型和选项可同时修改，能显式清空选项', async () => {
  const patch = { question: '新题', question_type: '简答题', options: '' }
  api.getQuestionsByIds.mockResolvedValueOnce([row]).mockResolvedValue([{ ...row, ...patch }])
  expect(await run('update_question', { question_id: 42, ...patch })).toMatchObject({ ok: true, updated: 1 })
  expect(api.updateQuestion).toHaveBeenCalledWith(42, patch)
})

it('拒绝空修改、错误目标或文件夹，回读不符时报告失败', async () => {
  api.getQuestionsByIds.mockResolvedValue([row])
  for (const args of [{}, { answer: ' ' }, { question: '' }, { folder_id: 1, answer: 'C' }, { question_id: 11, answer: 'C' }]) {
    expect(await run('update_question', { question_id: 42, ...args })).toHaveProperty('error')
  }
  expect(api.updateQuestion).not.toHaveBeenCalled()
  expect(await run('update_question', { question_id: 42, answer: 'B' })).toMatchObject({ ok: false })
})

it('同一批的改题与查题有序执行，服务启停单独串行', () => {
  const { lockFor } = createTurnToolPolicy().batch(['list_questions', 'update_question', 'question_server'])
  expect(lockFor('update_question')).toBe('question-bank')
  expect(lockFor('list_questions')).toBe('question-bank')
  expect(lockFor('question_server')).toBe('question-server')
})
