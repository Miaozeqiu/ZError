// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import StudyQuestionBank from '../../src/components/study/StudyQuestionBank.vue'
import type { StudyGraphNode } from '../../src/utils/study/studyGraph'

const db = vi.hoisted(() => ({
  listSubjectQuestions: vi.fn(),
  listNodeQuestions: vi.fn(),
  getQuestionsByIds: vi.fn(),
  listQuestionKnowledge: vi.fn(),
  getPracticeHistory: vi.fn(),
  getRecentPracticeMarks: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: db }))

const onScopeIds = vi.fn()
const chapter = ref<number>()
const requested = ref<number>()
let root: HTMLDivElement
let app: App
const stem = () => root.querySelector('.study-qbank-stem')?.textContent
const click = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click()
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  chapter.value = requested.value = undefined
  db.listSubjectQuestions.mockResolvedValue(Array.from({ length: 85 }, (_, i) => i + 1))
  db.getQuestionsByIds.mockImplementation(async (ids: number[]) => ids.map(id => ({
    id, question: '题目' + id, question_type: '单选', options: '甲\n乙', answer: 'A',
  })))
  db.listQuestionKnowledge.mockResolvedValue([])
  db.getPracticeHistory.mockResolvedValue([])
  db.getRecentPracticeMarks.mockResolvedValue([])
  HTMLElement.prototype.scrollIntoView = vi.fn()
  root = document.createElement('div')
  app = createApp({
    render: () => h(StudyQuestionBank, {
      subjectId: 1,
      node: chapter.value ? { nodeId: chapter.value } as StudyGraphNode : null,
      openQuestionId: requested.value,
      onScopeIds,
      onOpened: () => { requested.value = undefined },
    }),
  })
  app.mount(root)
})

afterEach(() => {
  app.unmount()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.resetAllMocks()
})

describe('章节复习题库', () => {
  it('默认打开第一题，支持连续跨页浏览及跳到指定题目', async () => {
    await settle()
    expect(onScopeIds).toHaveBeenLastCalledWith(Array.from({ length: 85 }, (_, i) => i + 1))
    onScopeIds.mockClear()
    expect(stem()).toBe('题目1')
    expect(root.querySelector('.list-tools')?.textContent).toContain('85')
    click('.study-qbank-item:nth-child(80) .study-qbank-copy')
    await nextTick()
    click('[aria-label="下一题"]')
    await settle()
    expect(stem()).toBe('题目81')
    click('[aria-label="上一题"]')
    await settle()
    expect(stem()).toBe('题目80')
    expect(onScopeIds).not.toHaveBeenCalled()
    requested.value = 85
    await settle()
    expect(stem()).toBe('题目85')
    expect(requested.value).toBeUndefined()
    expect(root.querySelector<HTMLButtonElement>('[aria-label="下一题"]')?.disabled).toBe(true)
  })

  it('快速切换章节时忽略晚到的旧查询', async () => {
    let finish!: (ids: number[]) => void
    db.listNodeQuestions.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([24, 25])
    chapter.value = 10
    await nextTick()
    chapter.value = 20
    await settle()
    finish([12])
    await settle()
    expect(onScopeIds).toHaveBeenLastCalledWith([24, 25])
    expect(stem()).toBe('题目24')
    expect(root.querySelectorAll('.study-qbank-item')).toHaveLength(2)
  })
})
