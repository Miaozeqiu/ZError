import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseNumberedWord } from '../../src/services/agent/numberedWord'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const { invoke, vault } = vi.hoisted(() => ({ invoke: vi.fn(), vault: new Map<string, unknown>() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../src/services/app/database/env', () => ({ isTauri: () => true }))
vi.mock('../../src/services/security/secureStore', () => ({
  isNativeSecureStore: () => true,
  readSecureDocument: async (key: string) => structuredClone(vault.get(key)),
  writeSecureDocument: async (key: string, data: unknown) => vault.set(key, JSON.parse(JSON.stringify(data))),
}))
vi.mock('../../src/services/agent/importTemplates', () => ({ listImportTemplates: async () => [] }))
vi.mock('../../src/services/app/database', async () => ({
  databaseService: {
    getFolders: async () => [{ id: 7, name: '目标' }],
    addDocumentQuestions: (await import('../../src/services/app/database/questions')).addDocumentQuestions,
  },
}))
vi.mock('../../src/services/study/questionKnowledge', () => ({
  associateQuestionsToKnowledge: async () => ({ linked: 0, created: 0, skipped: 0, links: [] }),
}))

const block = (n: number) => n + '、相同题干\nA、甲\nB、乙\n答案：B'
const tools = async () => {
  vi.resetModules()
  const { fileImportToolHandlers } = await import('../../src/services/agent/toolHandlers/fileImport')
  const ctx = {
    sessionId: 'word', assistantId: 'message', importGoalId: 'goal', abort: new AbortController().signal,
    checkpointImport: vi.fn(), folders: () => [], studySubjectId: () => undefined,
    attachment: () => ({ kind: 'file', fileName: 'fixture.doc', filePath: 'fixture.doc', fileId: 'doc' }),
  } as unknown as ChatToolContext
  return async (name: string, args: Record<string, unknown> = {}) =>
    JSON.parse(await fileImportToolHandlers[name]!({ args, ctx, call: { name, arguments: JSON.stringify(args) } as any }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  invoke.mockReset()
  vault.clear()
})

describe('连续编号的 Word 题目', () => {
  it('处理题内换行、独立图片、判断与空答案，不把解析当答案', () => {
    expect(parseNumberedWord([
      '导出样例',
      '1、看图\nA、\nhttps://example.org/a\nB、文字\n答案：\n解析：仅供阅读',
      '2、换行\n题干\nA:甲\nB:乙\n答案：A\n；',
      '3、陈述\nA.正确\nB.错误\n答案：错误',
      '4、另一陈述\n答案：正确',
      '5、多选\nA、甲\nB、乙\nC、丙\n答案：AC',
    ])).toEqual([
      { question: '看图', options: 'A. https://example.org/a\nB. 文字', answer: '', question_type: '' },
      { question: '换行\n题干', options: 'A. 甲\nB. 乙', answer: 'A', question_type: '单选' },
      { question: '陈述', options: 'A. 正确\nB. 错误', answer: '错误', question_type: '判断' },
      { question: '另一陈述', options: '', answer: '正确', question_type: '判断' },
      { question: '多选', options: 'A. 甲\nB. 乙\nC. 丙', answer: 'AC', question_type: '多选' },
    ])
  })

  it.each([
    block(3), block(2).replace('B、', 'C、'), block(2).replace('乙', ''),
    block(2).replace('甲', '[图片未提取]'), block(2).replace('答案：B', '答案：C'),
    block(2) + '\n答案：A', block(2) + '\n解析：内容\n3、残缺的题干',
    '2、题干\n答案：不确定', '2、题干\nA、甲', '无编号的尾段',
  ])('遇到不完整或不明确的题目时不提供整份快捷导入 %#', invalid => {
    expect(parseNumberedWord([block(1), invalid])).toBeUndefined()
  })

  it('反复查看不占用新名额，暂存已满时仍可读取文档，普通脚本仍受 5000 道限制', async () => {
    const journal = await import('../../src/services/agent/questionImport')
    const questions = parseNumberedWord([block(1)])!
    const preview = journal.stageNumberedWord('limits', 'task', 'original', questions)
    expect(preview).toBeDefined()
    for (let i = 1; i < 8; i++) journal.stageQuestionImport('limits', questions)
    expect(journal.stageNumberedWord('limits', 'task', 'original', questions)).toEqual(preview)
    expect(journal.stageNumberedWord('limits', 'task', 'other', questions)).toBeUndefined()
    expect(() => journal.stageQuestionImport('limits', Array(5001).fill(questions[0]))).toThrow('5000')
    await journal.clearQuestionImportResults('limits')
  })

  it('跨 5000 行分段，第二段已提交但回执丢失时，重启后仍按原行号续传', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    vi.stubGlobal('CustomEvent', class {})
    const source = ['文档标题', ...Array.from({ length: 5021 }, (_, i) => block(i + 1))]
    const receipts = new Map<string, number>()
    const ranges: number[][] = []
    let interrupted = false
    invoke.mockImplementation(async (command, args) => {
      if (command === 'read_agent_document') {
        if (args.action === 'stat_local_file') return { size: 340000 }
        expect(args.action).toBe('read_doc_range')
        ranges.push([args.start, args.end])
        return source.slice(args.start, args.end + 1)
      }
      expect(command).toBe('add_document_questions')
      expect(args.folderId).toBe(7)
      expect(args.questions.length).toBeLessThanOrEqual(100)
      const ids = args.questions.map(({ importRow: { batch, position } }: any) => {
        if (position >= 5000) throw new Error('越界')
        const key = batch + '/' + position
        if (!receipts.has(key)) receipts.set(key, receipts.size + 1)
        return receipts.get(key)
      })
      if (receipts.size > 5000 && !interrupted) {
        interrupted = true
        throw new Error('模拟已提交后丢失回执')
      }
      return ids
    })
    const first = await tools()
    const info = await first('get_file_info', { for_import: true })
    expect(info).toMatchObject({ file_id: 'doc', for_import: true, total: 5022, truncated: false, ready_import: { count: 5021, total_saved: 0 } })
    const { result_id } = info.ready_import
    expect((await first('get_file_info')).ready_import.result_id).toBe(result_id)
    expect(ranges).toEqual([[0, 1999], [2000, 20000]])
    expect(receipts.size).toBe(0)
    expect(await first('save_questions', { result_id, folder_id: 7 }))
      .toMatchObject({ complete: false, total_saved: 5000, remaining: 21, error: '模拟已提交后丢失回执' })
    expect(receipts.size).toBe(5021)
    const resumed = await tools()
    expect((await resumed('get_file_info')).ready_import).toMatchObject({ result_id, total_saved: 5000 })
    expect(await resumed('save_questions', { result_id })).toMatchObject({ file_id: 'doc', saved: 21, total_saved: 5021, complete: true })
    expect(await resumed('save_questions', { result_id })).toMatchObject({ saved: 0, total_saved: 5021 })
    expect(receipts.size).toBe(5021)
  })
})
