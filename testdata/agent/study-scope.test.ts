import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudySubject } from '../../src/services/app/database'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
import { studyToolHandlers } from '../../src/services/agent/toolHandlers/study'

const db = vi.hoisted(() => ({
  listStudySubjects: vi.fn(), getStudyGraph: vi.fn(), createStudySubject: vi.fn(),
  setStudyGraph: vi.fn(), patchStudyGraph: vi.fn(), renameStudySubject: vi.fn(),
  splitStudySubject: vi.fn(), mergeStudySubjects: vi.fn(), listRecentWrongQuestions: vi.fn(),
  listNodeQuestions: vi.fn(),
}))
const associate = vi.hoisted(() => vi.fn())
vi.mock('../../src/services/app/database', () => ({ databaseService: db }))
vi.mock('../../src/services/study/questionKnowledge', () => ({ associateQuestionsToKnowledge: associate }))
vi.mock('../../src/services/study/graphStream', () => ({ emitStudyGraphStream: vi.fn() }))
vi.mock('../../src/services/study/timelineSummary', () => ({ finalizeStudySessionSummary: vi.fn() }))
vi.mock('../../src/services/agent/agentApproval', () => ({ requestAgentApproval: vi.fn() }))

const subject = (id: number, name: string): StudySubject =>
  ({ id, name, description: '按附件中的两部分组织', node_count: 0, progress: 0 })
const first = subject(7, '远航设计')
const second = subject(11, '远航设计进阶')
const graph = (subject: StudySubject, names: string[] = []) => ({
  subject, edges: [],
  nodes: names.map((name, i) => ({
    id: 101 + i, name, subject_id: subject.id, node_key: 'key' + i,
    summary: '', mastery: 0, sort_order: i, parent_id: null,
  })),
})
const attach = vi.fn(), schedule = vi.fn(), dispatch = vi.fn()
const run = async (name: string, args: Record<string, unknown>, attached?: number) => {
  const ctx = {
    sessionId: 's', studySubjectId: () => attached, setStudySubject: attach,
    scheduleEval: schedule, markDrawingGraph: vi.fn(),
  } as unknown as ChatToolContext
  return JSON.parse(await studyToolHandlers[name]({ args, ctx, call: { id: 't', name, arguments: JSON.stringify(args) } }))
}

beforeEach(() => {
  vi.stubGlobal('window', { dispatchEvent: dispatch })
  db.listStudySubjects.mockResolvedValue([first])
  db.getStudyGraph.mockResolvedValue(graph(first))
  db.patchStudyGraph.mockResolvedValue(graph(first, ['原理']))
  db.setStudyGraph.mockResolvedValue(graph(first, ['原理']))
  db.listRecentWrongQuestions.mockResolvedValue([])
  db.listNodeQuestions.mockResolvedValue([])
  associate.mockResolvedValue({ links: [], linked: 0 })
})
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

describe('知识图谱遵循用户指定的对象和材料', () => {
  it('不同科目名下的空图返回相同指引，同时保留各自的原始说明', async () => {
    const messages = new Set<string>()
    for (const name of ['大学英语', '劳动经济学', '会计', '远航设计']) {
      const row = subject(7, name)
      db.listStudySubjects.mockResolvedValue([row])
      db.getStudyGraph.mockResolvedValue(graph(row))
      const result = await run('get_knowledge_graph', { subject_name: name })
      expect(result.subject).toEqual(row)
      expect(result.nodes).toEqual([])
      expect(result.message).not.toMatch(/必须画|章=题型|8–12|3–8/)
      messages.add(result.message)
    }
    expect(messages.size).toBe(1)
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
  })

  it('单节点修改和术语型目录均不触发额外扩写', async () => {
    for (const names of [['原理'], ['方程', '定理', '分解', '生产函数']]) {
      db.patchStudyGraph.mockResolvedValue(graph(first, names))
      const result = await run('patch_knowledge_graph', { subject_id: first.id, add: names.map(name => ({ name })) })
      expect(result.node_count).toBe(names.length)
      expect(result.message).not.toMatch(/不要停|散落|补节|2–4|8–12/)
    }
  })

  it('未指定科目才沿用挂载目标或唯一科目，显式匹配优先', async () => {
    await run('patch_knowledge_graph', { add: [{ name: '原理' }] })
    db.listStudySubjects.mockResolvedValue([first, second])
    db.getStudyGraph.mockResolvedValue(graph(second))
    expect((await run('get_knowledge_graph', {}, second.id)).subject.id).toBe(second.id)
    await run('patch_knowledge_graph', { add: [{ name: '概念' }] }, second.id)
    await run('patch_knowledge_graph', { subject_name: first.name, add: [{ name: '实践' }] }, second.id)
    expect(db.patchStudyGraph.mock.calls.map(([id]) => id)).toEqual([first.id, second.id, first.id])
  })

  it.each([
    { subject_id: 999 }, { subject_id: 999, subject_name: first.name }, { subject_id: 0 },
    { subject_id: first.id, subject_name: second.name }, { subject_name: '远航' }, { subject_name: '星图' },
  ])('写入目标缺失、只匹配到简称或 ID 和名称冲突时不写入 — %j', async args => {
    const add = [{ name: '原理' }]
    expect((await run('patch_knowledge_graph', { ...args, add }, first.id)).error).toBeTruthy()
    expect((await run('set_knowledge_graph', { ...args, nodes: add, replace: true }, first.id)).error).toBeTruthy()
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
    expect(db.setStudyGraph).not.toHaveBeenCalled()
    expect(db.createStudySubject).not.toHaveBeenCalled()
  })

  it('明确指定不存在的科目或挂载已失效时不把读取失败解释成空图', async () => {
    for (const [args, attached] of [[{ subject_id: 999 }, first.id], [{}, 999]] as const) {
      const result = await run('get_knowledge_graph', args, attached)
      expect(result.found).toBe(false)
      expect(result.message).not.toMatch(/图谱是空的|patch_knowledge_graph/)
    }
    expect(db.getStudyGraph).not.toHaveBeenCalled()
  })

  it('错误的科目筛选不会变成跨科查询、关联、挂载或评估', async () => {
    db.listStudySubjects.mockResolvedValue([first, second])
    const args = { subject_name: '星图', question_id: 3, node_id: 101 }
    for (const tool of ['link_questions_to_knowledge', 'list_recent_wrong_questions', 'list_knowledge_questions',
      'attach_study_subject', 'evaluate_study_progress', 'focus_knowledge_graph']) {
      expect((await run(tool, args, first.id)).error, tool).toBeTruthy()
    }
    expect(associate).not.toHaveBeenCalled()
    expect(db.listRecentWrongQuestions).not.toHaveBeenCalled()
    expect(db.listNodeQuestions).not.toHaveBeenCalled()
    expect(attach).not.toHaveBeenCalled()
    expect(schedule).not.toHaveBeenCalled()
    expect(db.getStudyGraph).not.toHaveBeenCalled()
  })

  it('合并时所有来源与目标都必须匹配，不部分合并', async () => {
    db.listStudySubjects.mockResolvedValue([first, second])
    db.mergeStudySubjects.mockResolvedValue(first)
    expect((await run('merge_subjects', { target_id: first.id, source_ids: [second.id, 999] })).error).toBeTruthy()
    expect((await run('merge_subjects', { target_name: first.name, source_names: [second.name, '星图'] })).error).toBeTruthy()
    expect(db.mergeStudySubjects).not.toHaveBeenCalled()
    await run('merge_subjects', { target_id: first.id, source_names: [second.name] })
    expect(db.mergeStudySubjects).toHaveBeenCalledWith(first.id, [second.id])
  })

  it('读取可按唯一简称查找，同名或不唯一时不猜选', async () => {
    const find = () => run('get_knowledge_graph', { subject_name: '远航' })
    expect((await find()).subject.id).toBe(first.id)
    db.listStudySubjects.mockResolvedValue([first, second])
    expect((await find()).found).toBe(false)
    db.listStudySubjects.mockResolvedValue([first, { ...second, name: first.name }])
    expect((await run('get_knowledge_graph', { subject_name: first.name })).found).toBe(false)
    expect(db.getStudyGraph).toHaveBeenCalledOnce()
  })

  it('图谱读取异常不触发重画或创建指令', async () => {
    db.getStudyGraph.mockRejectedValue(new Error('读取失败'))
    const result = await run('get_knowledge_graph', { subject_id: first.id })
    expect(result.error).toContain('读取失败')
    expect(JSON.stringify(result)).not.toMatch(/创建|重画|patch_knowledge_graph/)
  })

  it('拆出的名称不会反过来选中其他源科目', async () => {
    db.listStudySubjects.mockResolvedValue([first, second])
    db.getStudyGraph.mockResolvedValue(graph(first, ['资料']))
    db.splitStudySubject.mockResolvedValue({ original: first, created: [second] })
    await run('split_subject', { name: second.name, node_ids: [101] }, first.id)
    expect(db.splitStudySubject).toHaveBeenCalledWith(first.id, [expect.objectContaining({ name: second.name })])
  })

  it('无效节点 ID 不退回第一项，也不跨科目读取或新增关联', async () => {
    db.getStudyGraph.mockResolvedValue(graph(first, ['资料']))
    const args = { subject_id: first.id, node_id: 777, question_id: 21 }
    for (const tool of ['focus_knowledge_graph', 'list_recent_wrong_questions', 'list_knowledge_questions', 'link_questions_to_knowledge']) {
      expect((await run(tool, args)).error, tool).toBeTruthy()
    }
    expect(dispatch).not.toHaveBeenCalled()
    expect(db.listRecentWrongQuestions).not.toHaveBeenCalled()
    expect(db.listNodeQuestions).not.toHaveBeenCalled()
    expect(associate).not.toHaveBeenCalled()
  })

  it('批量关联不让单行的另一科目覆盖本次目标', async () => {
    const result = await run('link_questions_to_knowledge', {
      subject_id: first.id, questions: [{ question_id: 21, subject_id: second.id, node_name: '概念' }],
    })
    expect(result.error).toBeTruthy()
    expect(associate).not.toHaveBeenCalled()
  })
})
