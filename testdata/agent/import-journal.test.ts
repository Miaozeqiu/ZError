import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const vault = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../src/services/security/secureStore', () => ({
  isNativeSecureStore: () => true,
  readSecureDocument: async (key: string) => structuredClone(vault.get(key)),
  writeSecureDocument: async (key: string, data: unknown) => vault.set(key, JSON.parse(JSON.stringify(data))),
}))

const reload = async () => {
  vi.resetModules()
  const journal = await import('../../src/services/agent/questionImport')
  await journal.restoreImportJournal()
  return journal
}
beforeEach(() => { vault.clear() })
afterEach(() => { vi.useRealTimers() })

it('重启后按原任务恢复未完成批次、已写题号与原文依据，完成时移除题目副本', async () => {
  const journal = await reload()
  const questions = journal.validateImportQuestions([
    { question: '原题一', answer: 'A' }, { question: '原题二', answer: '' }, { question: '新题三', answer: '' },
  ])
  const key = await journal.directImportKey('goal', questions, 7)
  expect(key).toMatch(/^[a-f0-9]{64}$/)
  const item = journal.stageQuestionBatch('chat', questions, '原题二')
  Object.assign(item, { folderId: 7, directKey: key, startedAt: Date.now(), running: true })
  item.questionIds.push(91)
  await journal.saveImportJournal()

  const next = await reload()
  const row = next.questionImportResult('chat', item.id)
  expect(row.running).toBe(false)
  expect(row.questionIds).toEqual([91])
  expect(row.batchOriginals?.has(row.questions[1]!)).toBe(true)
  expect(row.batchOriginals?.has(row.questions[2]!)).toBe(false)
  expect(next.existingQuestionBatch('chat', key)).toBe(row)
  expect(next.existingQuestionBatch('other', key)).toBeUndefined()
  expect(next.existingQuestionBatch('chat', await next.directImportKey('new', questions, 7))).toBeUndefined()
  expect(() => next.questionImportResult('other', item.id)).toThrow('当前对话')
  row.questionIds.push(92, 93)
  next.compactQuestionImport(row)
  await next.saveImportJournal()
  expect(JSON.stringify(vault.get('agent_imports'))).not.toContain('原题')
  const done = await reload()
  expect(done.existingQuestionBatch('chat', key)).toMatchObject({ completed: true, total: 3, questions: [] })
  await done.clearQuestionImportResults('chat')
  expect((await reload()).existingQuestionBatch('chat', key)).toBeUndefined()
})

it('仅预览的题目不落盘，写入后最多恢复七天，清理当前会话不影响其他会话', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const journal = await reload()
  const data = [{ question: '题目', answer: 'A' }]
  const preview = journal.stageQuestionImport('chat', data)
  const active = journal.stageQuestionBatch('other', journal.validateImportQuestions(data), '')
  active.folderId = 0
  active.startedAt = Date.now()
  await journal.saveImportJournal()
  await journal.clearQuestionImportResults('chat')
  vi.setSystemTime(Date.now() + 6 * 86400000)
  const next = await reload()
  expect(() => next.questionImportResult('chat', preview.result_id)).toThrow()
  expect(next.questionImportResult('other', active.id).folderId).toBe(0)
  await next.saveImportJournal()
  vi.setSystemTime(Date.now() + 2 * 86400000)
  const expired = await reload()
  expect(() => expired.questionImportResult('other', active.id)).toThrow('过期')
  await expired.saveImportJournal()
  expect(vault.get('agent_imports')).toEqual([])
})
