import { beforeEach, expect, it, vi } from 'vitest'
import { fileImportToolHandlers } from '../../src/services/agent/toolHandlers/fileImport'
import { folderToolHandlers } from '../../src/services/agent/toolHandlers/folder'
import { FOLDER_QUESTION_TOOLS } from '../../src/services/agent/toolDefs/folderQuestionTools'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import { listedQuestionsOf } from '../../src/services/agent/toolShared'
import { describeActivity } from '../../src/services/agent/activity'
import { failedToolReceipt } from '../../src/services/agent/core/receipt'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
import { runTextModel, type ModelToolCall } from '../../src/services/model/runner'

const api = vi.hoisted(() => ({
  model: { id: 'demo', apiProtocol: 'openai-chat' },
  request: vi.fn(),
  db: {
    getFolders: vi.fn(), getPaginatedQuestions: vi.fn(), getQuestionsByIds: vi.fn(),
    searchQuestionsPage: vi.fn(), createFolder: vi.fn(), addQuestion: vi.fn(), getQuestionsFromFolderAndSubfolders: vi.fn(),
    getPracticeSummaries: vi.fn(), getRecentPracticeMarks: vi.fn(), listQuestionKnowledge: vi.fn(),
  },
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: api.db }))
vi.mock('../../src/services/study/questionKnowledge', () => ({ associateQuestionsToKnowledge: async () => ({ linked: 0, created: 0, skipped: 0, links: [] }) }))
vi.mock('../../src/services/model/config', () => ({
  modelHasVision: () => false,
  modelConfigManager: {
    getSelectedTextModel: () => api.model, getPlatformApiKey: () => 'synthetic',
    getSettings: () => ({ platforms: [{ baseUrl: 'https://test.invalid', models: [api.model] }] }),
  },
}))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: { get: () => 0 } }))
vi.mock('../../src/services/agent/debugLog', () => ({ logAgentDebug: vi.fn() }))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: api.request }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async (value: unknown) => value, isNativeSecureStore: () => false }))

const ctx = { sessionId: 'paging', assistantId: 'assistant', abort: new AbortController().signal,
  attachment: () => null, folders: () => [], studySubjectId: () => undefined } as unknown as ChatToolContext
const handlers = { ...folderToolHandlers, ...fileImportToolHandlers }
const executeTool = (call: ModelToolCall) => handlers[call.name]({ ctx, call, args: JSON.parse(call.arguments) })
const query = async (name: string, args: object) => {
  const text = await executeTool({ id: 'check', name, arguments: JSON.stringify(args) })
  expect(text.length).toBeLessThanOrEqual(12000)
  return JSON.parse(text)
}
const items = Array.from({ length: 43 }, (_, index) => ({
  id: index + 1, folder_id: 2, question: ('数学' + index).padEnd(180, '题'), options: 'A. '.padEnd(220, '项'), answer: 'A'.padEnd(80, '解'),
}))
const page = async ({ page, pageSize }: { page: number; pageSize: number }) =>
  ({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length })

beforeEach(() => {
  vi.resetAllMocks()
  api.db.getFolders.mockResolvedValue([{ id: 2, name: '数学错题' }])
  api.db.searchQuestionsPage.mockImplementation(page)
  api.db.getPaginatedQuestions.mockImplementation(page)
  api.db.getQuestionsFromFolderAndSubfolders.mockResolvedValue(items)
  api.db.getPracticeSummaries.mockResolvedValue([])
  api.db.getRecentPracticeMarks.mockResolvedValue([])
  api.db.listQuestionKnowledge.mockResolvedValue([])
})

it.each([
  ['list_questions', { folder_id: 2 }], ['list_questions', { folder_id: 2, include_subfolders: true }],
  ['search_questions', { keyword: '数学' }],
] as const)('%s 以实际题目数分页，长题不丢失、不重复、不切断 JSON', async (name, args) => {
  const ids: number[] = []
  while (ids.length < items.length) {
    const result = await query(name, { ...args, offset: ids.length, page_size: 20 })
    expect(result.count).toBeGreaterThan(0)
    expect(result.count).toBe(result.questions.length)
    if (!ids.length) expect(result.count).toBeLessThan(20)
    const current = result.questions.map((q: { id: number }) => q.id)
    expect(listedQuestionsOf(ctx.sessionId).map(q => q.id)).toEqual(current)
    ids.push(...current)
    expect(result.total).toBe(items.length)
    expect(result.hasMore).toBe(ids.length < items.length)
    expect(result.next_offset).toBe(ids.length < items.length ? ids.length : null)
  }
  expect(ids).toEqual(items.map(q => q.id))
})

it('支持旧页码，一题的关联信息超限也能前进', async () => {
  api.db.listQuestionKnowledge.mockResolvedValue([{ question_id: 21, node_name: '超长知识点'.repeat(3000) }])
  const result = await query('list_questions', { folder_id: 2, page: 2, page_size: 20 })
  expect(result).toMatchObject({ page: 2, count: 1, offset: 20, next_offset: 21, questions: [{ id: 21, metadataShortened: true }] })
})

it('未找到编号是有效查询结果，不暴露其他目录的题目；真正的数据库异常不能伪装成未找到', async () => {
  api.db.getQuestionsByIds.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 42, question: '其他目录的内容', folder_id: 4 }])
  api.db.getFolders.mockResolvedValueOnce([{ id: 7, name: '指定目录' }])
  for (const args of [{ question_id: 42 }, { question_id: 42, folder_id: 7 }]) {
    const receipt = await query('list_questions', args)
    expect(receipt).toMatchObject({ ok: true, found: false, count: 0, question_id: 42, next_offset: null })
    expect(receipt.text).toBeUndefined()
    expect(failedToolReceipt('list_questions', receipt)).toBe(false)
    expect(describeActivity('list_questions', receipt, 'done', receipt).label).toContain('未找到本地题目 #42')
  }
  api.db.getQuestionsByIds.mockRejectedValueOnce(new Error('数据库异常'))
  await expect(query('list_questions', { question_id: 42 })).rejects.toThrow('数据库异常')
  api.db.getQuestionsByIds.mockResolvedValueOnce([{ id: 999 }])
  await expect(query('list_questions', { question_id: 42 })).rejects.toThrow('编号与查询不一致')
})

it('按 ID 读取单题原文，含转义符的长文本仍能完整拼回', async () => {
  const item = { ...items[0], question: '\n"'.repeat(8000), answer: '结尾' }
  api.db.getQuestionsByIds.mockResolvedValue([item])
  let offset = 0, text = ''
  do {
    const page = await query('list_questions', { question_id: 1, offset })
    text += page.text
    offset = page.next_offset
  } while (offset != null)
  expect(text).toContain(item.question)
  expect(text.endsWith('结尾')).toBe(true)
})

it('同轮建目录和按名称保存时，写入新目录，失效 ID 也不能落入近似目录', async () => {
  const folders = [{ id: 1, name: '理科' }, { id: 2, name: '数学错题' }]
  api.db.getFolders.mockImplementation(async () => [...folders])
  api.db.createFolder.mockImplementation(async (name: string) => { folders.push({ id: 3, name }); return 3 })
  api.db.addQuestion.mockResolvedValue({ id: 9 })
  const save = { folder_name: '数学', questions: [{ question: '1+1', answer: '2' }] }
  const call = (name: string, args: object) => ({ id: name, function: { name, arguments: JSON.stringify(args) } })
  const reply = (message: object) => Response.json({ choices: [{ message }] })
  api.request.mockResolvedValueOnce(reply({ tool_calls: [
    call('create_folder', { name: '数学', parent_name: '理科' }),
    call('save_questions', save),
  ] })).mockResolvedValueOnce(reply({ content: '已核对' }))
  vi.stubGlobal('window', { dispatchEvent: vi.fn() })
  try {
    await runTextModel('在理科下新建数学，保存一道题', undefined, {
      maxRounds: 3, tools: [...FOLDER_QUESTION_TOOLS, ...PRACTICE_QUIZ_TOOLS], validateTools: true, executeTool,
    })
    expect(api.db.addQuestion.mock.calls[0][0].folderId).toBe(3)
    await expect(query('save_questions', { ...save, folder_id: 99 })).rejects.toThrow('找不到目标')
    expect(api.db.addQuestion).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals() }
})
