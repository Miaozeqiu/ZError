import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pickPracticeCards } from '../../src/services/agent/quizTools'
import { rememberListed } from '../../src/services/agent/toolShared'
import { folderToolHandlers } from '../../src/services/agent/toolHandlers/folder'
import { presentQuiz } from '../../src/services/agent/toolHandlers/quiz'
import { rememberCampusQuestions, resolveCampusQuizCards } from '../../src/services/agent/campusSession'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const api = vi.hoisted(() => ({
  getFolders: vi.fn(), getFolderPath: vi.fn(), getPaginatedQuestions: vi.fn(), getQuestionsByIds: vi.fn(),
  listQuestionKnowledge: vi.fn(), listFolderQuestions: vi.fn(), addQuestion: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: api }))
vi.mock('../../src/services/study/questionKnowledge', () => ({ associateQuestionsToKnowledge: vi.fn() }))
vi.mock('../../src/services/agent/studyHelpers', () => ({ lastStudyFocus: new Map() }))
vi.mock('../../src/services/agent/campusResolve', () => ({}))
vi.mock('../../src/services/agent/campusPolicy', () => ({}))
vi.mock('../../src/services/app/campus', () => ({
  listFolderQuestions: api.listFolderQuestions,
  campusQuestionTypeLabel: () => '单选',
  formatCampusOptions: () => 'A. 甲\nB. 乙',
}))

const local = [
  { id: 1, folder_id: 1, question: '旧文件夹题目', answer: 'A' },
  { id: 2, folder_id: 2, question: '目标题目', answer: 'B' },
  { id: 3, folder_id: 0, question: '默认文件夹题目', answer: 'A' },
  { id: 4, folder_id: 4, question: '子文件夹题目', answer: 'B' },
]
const sessionId = 'practice-scope'
const ctx = { sessionId, studySubjectId: () => undefined } as ChatToolContext
const call = async (args: Record<string, unknown>, name = 'present_quiz') => {
  const handler = name === 'present_quiz' ? presentQuiz : folderToolHandlers[name]
  return JSON.parse(await handler({ call: { id: 'practice', name, arguments: JSON.stringify(args) }, args, ctx }))
}

beforeEach(() => {
  vi.resetAllMocks()
  rememberListed(sessionId, [local[0]!])
  api.getFolders.mockResolvedValue([{ id: 0, name: '默认' }, { id: 1, name: '以前' }, { id: 2, name: '目标' }])
  api.getFolderPath.mockImplementation(async (id: number) => id === 4 ? [{ id: 2 }, { id: 4 }] : [{ id }])
  api.getPaginatedQuestions.mockImplementation(async ({ folderId }) => ({ items: local.filter(item => item.folder_id === folderId) }))
  api.getQuestionsByIds.mockImplementation(async (ids: number[]) => local.filter(item => ids.includes(item.id)))
  api.listQuestionKnowledge.mockResolvedValue([])
  api.listFolderQuestions.mockResolvedValue([])
})

describe('练习和查题的来源范围', () => {
  it('只在未指定范围时沿用最近列表，显式文件夹和默认目录都重新查询', async () => {
    expect((await pickPracticeCards(sessionId, 1))[0]?.question_id).toBe(1)
    expect(api.getPaginatedQuestions).not.toHaveBeenCalled()
    expect((await pickPracticeCards(sessionId, 1, 2))[0]?.question_id).toBe(2)
    expect((await call({ folder_id: 0, count: 1 })).questions[0].question_id).toBe(3)
    expect((await call({ folder_name: '目标', count: 1 })).questions[0].question_id).toBe(2)
  })

  it('不存在的指定文件夹不能回退至默认目录或历史题目', async () => {
    expect(await call({ folder_id: 99 })).toHaveProperty('error')
    expect(await call({ folder_name: '失效' }, 'list_questions')).toHaveProperty('error')
    expect(api.getPaginatedQuestions).not.toHaveBeenCalled()
    expect(api.getQuestionsByIds).not.toHaveBeenCalled()
  })

  it('指定文件夹没有题目时直接说明，不能改用前一次成功的查询', async () => {
    api.getPaginatedQuestions.mockResolvedValueOnce({ items: [] })
    expect(await call({ folder_id: 2 })).toHaveProperty('error')
    expect(api.getQuestionsByIds).not.toHaveBeenCalled()
  })

  it('明确指定的本地题号须存在且属于当前目录或其子目录', async () => {
    expect(await call({ question_ids: [100] })).toHaveProperty('error')
    expect(await call({ folder_id: 2, question_ids: [1, 2] })).toHaveProperty('error')
    expect(await call({ folder_id: 0, question_ids: [1] })).toHaveProperty('error')
    expect(await call({ folder_id: 2, question_ids: [4] })).toMatchObject({ presented: 1, questions: [{ question_id: 4 }] })
    expect(api.getPaginatedQuestions).not.toHaveBeenCalled()
  })

  it('显式校园题、试卷未命中时不回退本地题、手写题或旧列表', async () => {
    rememberCampusQuestions(sessionId, [{ id: 7, content: '已缓存校园题', answer: 'A' } as any])
    for (const args of [
      { campus_question_ids: [900], question_ids: [1] },
      { campus_question_ids: [7, 900] },
      { paper_id: 99 },
      { paper_name: '查不到的试卷' },
      { questions: [{ campus_question_id: 900, question: '模型草稿', answer: 'A' }] },
    ]) {
      expect(await call(args)).toMatchObject({ error: expect.stringContaining('校园题') })
    }
    expect(api.listFolderQuestions).toHaveBeenCalledWith(99)
    expect(api.getQuestionsByIds).not.toHaveBeenCalled()
    expect(api.getPaginatedQuestions).not.toHaveBeenCalled()
    expect(api.addQuestion).not.toHaveBeenCalled()
  })

  it('明确指定校园试卷和题号时只保留目标题，不修改原来的参数', async () => {
    api.listFolderQuestions.mockResolvedValueOnce([
      { id: 7, content: '校园题一', answer: 'A' },
      { id: 8, content: '校园题二', answer: 'B' },
      { id: 9, content: '校园题三', answer: 'A' },
    ])
    const args = { paper_id: 23, campus_question_ids: [7], questions: [{ campus_question_id: 8 }] }
    const quiz = await resolveCampusQuizCards('campus-quiz', args)
    expect(quiz.cards.map(card => card.question)).toEqual(['校园题一', '校园题二'])
    expect(args.campus_question_ids).toEqual([7])
  })
})

it('题库题号的原题、正确选项和判分结果不受模型草稿影响', async () => {
  const {getQuizCards, gradeQuiz} = await import('../../src/utils/question/quizPractice')
  await call({folder_id:2,questions:[{question_id:2,question:'替换题干',options:'A. 其他',answer:'A'}]})
  const card = getQuizCards('practice')[0]
  expect(card).toMatchObject({question_id:2,question:local[1]!.question,answer:'B',options:''})
  expect(gradeQuiz(['B'],card.answer,card.question_type,card.options)).toBe(true)
})
it('点名多道题中部分无答案，回执说明跳过的题号', async () => {
  api.getQuestionsByIds.mockResolvedValueOnce([{...local[0],answer:''},local[1]])
  expect(await call({question_ids:[1,2]})).toMatchObject({presented:1,skipped:[{question_id:1,reason:'缺少答案'}]})
})
it('练习请求先筛选可用题目，未掌握题和唯一有答案的题在第41条也可出示',async()=>{
  for (const noAnswer of [false,true]) {
    const data=Array.from({length:41},(_,i)=>({id:i+1,folder_id:2,mastery:i===40?1:3,question:'题目'+i,answer:noAnswer&&i<40?'':'A'}))
    api.getPaginatedQuestions.mockImplementation(async input=>({items:data.slice(0,input.pageSize),total:41}))
    expect(await call({folder_id:2,count:1})).toMatchObject({presented:1,questions:[{question_id:41}]})
    expect(api.getPaginatedQuestions).toHaveBeenLastCalledWith(expect.objectContaining({practiceOnly:true}))
  }
})

it('从最近列表出题时复查当前答案和待纠错标记，按最新掌握度排序', async () => {
  rememberListed(sessionId, [{ id: 51 }, { id: 52 }, { id: 53 }, { id: 54 }])
  api.getQuestionsByIds.mockResolvedValueOnce([
    { id: 51, question: '已掌握', answer: 'A', mastery: 3 },
    { id: 52, question: '待核对', answer: 'B', mastery: 1, is_pending_correction: 1 },
    { id: 53, question: '无答案', answer: ' ', mastery: 1 },
    { id: 54, question: '未掌握', answer: 'C', mastery: 1 },
  ])
  const cards = await pickPracticeCards(sessionId)
  expect(cards.map(item => item.question_id)).toEqual([54, 51])
})
