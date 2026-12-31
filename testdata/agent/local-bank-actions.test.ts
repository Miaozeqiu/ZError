// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { folderToolHandlers } from '../../src/services/agent/toolHandlers/folder'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import { FOLDER_QUESTION_TOOLS } from '../../src/services/agent/toolDefs/folderQuestionTools'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { createTurnToolPolicy } from '../../src/services/agent/toolPolicy'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const api = vi.hoisted(() => ({
  getQuestionsByIds: vi.fn(), updateQuestion: vi.fn(), controlQuestionServer: vi.fn(), readQuestionServer: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: api }))
vi.mock('../../src/services/questionServer/control', () => api)
beforeEach(() => vi.resetAllMocks())

const run = async (name: string, args: Record<string, unknown>, questionServerAction?: 'start' | 'stop') => JSON.parse(await folderToolHandlers[name]({
  call: { id: 'call', name, arguments: JSON.stringify(args) }, args,
  ctx: { abort: new AbortController().signal, questionServerAction } as ChatToolContext,
}))
const visible = (content: string) => modelAgentTools([...PRACTICE_QUIZ_TOOLS, ...FOLDER_QUESTION_TOOLS],
  null, { content }).map(tool => tool.function.name)

it('首轮区分本机服务、本地改题、校园题库和网页作业', () => {
  expect(visible('启动下题库服务')).toContain('question_server')
  expect(visible('我的 OCS 端口是多少')).toContain('question_server')
  expect(visible('帮我查校园题库服务状态')).not.toContain('question_server')
  expect(visible('把本地第 42 题的答案改成 B')).toEqual(expect.arrayContaining(['list_questions', 'search_questions', 'update_question']))
  expect(visible('修改校园题库的题干')).not.toContain('update_question')
  expect(visible('网页作业答案改成 B')).not.toContain('update_question')
})

it('服务状态可直接读取，重复启动不重连，启停失败不能报成功', async () => {
  api.readQuestionServer.mockResolvedValue({ running: true, port: 3000 })
  expect(await run('question_server', { action: 'start' })).toMatchObject({ denied: true })
  expect(await run('question_server', { action: 'stop' }, 'start')).toMatchObject({ denied: true })
  for (const action of ['status', 'start'] as const) {
    expect(await run('question_server', { action }, action === 'start' ? 'start' : undefined)).toMatchObject({ ok: true, running: true, port: 3000, changed: false })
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
