import { beforeEach, describe, expect, it, vi } from 'vitest'
import { associateQuestionsToKnowledge, type QuestionKnowledgeHint } from '../../src/services/study/questionKnowledge'

const db = vi.hoisted(() => ({
  getStudyGraph: vi.fn(), patchStudyGraph: vi.fn(), linkQuestionsToNode: vi.fn(),
  listQuestionKnowledge: vi.fn(), listStudySubjects: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: db }))

const point = (id: number, name: string, parent_id?: number) => ({ id, name, parent_id, node_key: 'k' + id })
const first = point(1, '航线甲')
const second = point(2, '航线乙')
const a = point(11, '起点', first.id)
const b = point(22, '起点', second.id)
const setGraph = (...nodes: ReturnType<typeof point>[]) => db.getStudyGraph.mockResolvedValue({ nodes })
const link = (fields: Omit<QuestionKnowledgeHint, 'questionId'>, createMissing = true) =>
  associateQuestionsToKnowledge([{ questionId: 7, ...fields }], { subjectId: 10, createMissing })

describe('知识点关联按用户给出的父子范围定位', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    setGraph(first, a, second, b)
    db.listQuestionKnowledge.mockResolvedValue([])
  })

  it.each([false, true])('同名节点按指定父节点选择，与存储顺序无关，逆序 %s', async reversed => {
    if (reversed) setGraph(second, b, first, a)
    const result = await link({ parent_name: second.name, node_name: b.name })
    expect(result).toMatchObject({ linked: 1, created: 0, skipped: 0 })
    expect(db.linkQuestionsToNode).toHaveBeenCalledWith([7], b.id)
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
  })

  it.each([
    { node_name: '起点' }, { node_name: '起' }, { parent_name: '航线', node_name: '起点' },
    { parent_name: '未知上级', node_name: '起点' }, { node_id: 777, node_name: '起点' },
    { node_id: 777, node_name: '新节点' }, { node_id: a.id, node_name: '别的名称' },
    { node_id: a.id, parent_name: second.name },
  ])('歧义、失效编号和相互矛盾的条件不能写入，%o', async fields => {
    const result = await link(fields)
    expect(db.linkQuestionsToNode).not.toHaveBeenCalled()
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
    expect(result).toMatchObject({ linked: 0, created: 0, skipped: 1 })
  })

  it('指定编号可解开同名歧义，附带的考点说明不替代节点名称', async () => {
    await link({ node_id: b.id, parent_name: second.node_key, knowledge_point: '另一条考点说明' })
    expect(db.linkQuestionsToNode).toHaveBeenCalledWith([7], b.id)
  })

  it('同名节点只在其他章节存在时，禁建模式不越界，允许创建时只在指定章节下新建', async () => {
    setGraph(first, a, second)
    expect(await link({ parent_name: second.name, node_name: b.name }, false)).toMatchObject({ skipped: 1 })
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
    expect(db.linkQuestionsToNode).not.toHaveBeenCalled()
    db.patchStudyGraph.mockResolvedValue({ nodes: [first, a, second, b] })
    expect(await link({ parent_name: second.name, node_name: b.name })).toMatchObject({ linked: 1, created: 1 })
    expect(db.patchStudyGraph).toHaveBeenCalledWith(10, { add: [expect.objectContaining({ parent_key: second.node_key, name: b.name })] })
    expect(db.linkQuestionsToNode).toHaveBeenCalledWith([7], b.id)
  })

  it('创建结果没有对应子节点时不能回退到其他章节', async () => {
    setGraph(first, second)
    db.patchStudyGraph.mockResolvedValue({ nodes: [first, a, second] })
    expect(await link({ parent_name: second.name, node_name: b.name })).toMatchObject({ linked: 0, skipped: 1 })
    expect(db.linkQuestionsToNode).not.toHaveBeenCalled()
  })

  it('多条题目使用同一个已创建节点，仅加载一次图谱', async () => {
    setGraph(first, second)
    db.patchStudyGraph.mockResolvedValue({ nodes: [first, second, b] })
    const items = [7, 8].map(questionId => ({ questionId, parent_name: second.name, node_name: b.name }))
    expect(await associateQuestionsToKnowledge(items, { subjectId: 10 })).toMatchObject({ linked: 2, created: 1, skipped: 0 })
    expect(db.patchStudyGraph).toHaveBeenCalledOnce()
    expect(db.getStudyGraph).toHaveBeenCalledOnce()
    expect(db.linkQuestionsToNode.mock.calls).toEqual([[[7], b.id], [[8], b.id]])
  })

  it('指定上级却无法唯一定位时不归入默认分组，也不误用重名的待整理分组', async () => {
    setGraph(point(51, '待整理'), point(52, '待整理'))
    expect(await link({ node_name: '新项目' })).toMatchObject({ linked: 0, skipped: 1 })
    expect(db.patchStudyGraph).not.toHaveBeenCalled()
    expect(db.linkQuestionsToNode).not.toHaveBeenCalled()
  })

  it('未指定上级且确实没有同名知识点时仍可在待整理中创建', async () => {
    const bucket = point(51, '待整理')
    const leaf = point(52, '新考点', bucket.id)
    setGraph()
    db.patchStudyGraph.mockResolvedValueOnce({ nodes: [bucket] }).mockResolvedValueOnce({ nodes: [bucket, leaf] })
    expect(await link({ knowledge_point: leaf.name })).toMatchObject({ linked: 1, skipped: 0, created: 1 })
    expect(db.linkQuestionsToNode).toHaveBeenCalledWith([7], leaf.id)
  })
})
