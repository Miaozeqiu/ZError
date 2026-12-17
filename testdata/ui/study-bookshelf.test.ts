// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import Study from '../../src/views/Study.vue'

const renderOverview = vi.hoisted(() => vi.fn(() => '掌握度'))
const draftStudyGraphChat = vi.hoisted(() => vi.fn())
const db = vi.hoisted(() => ({
  listStudySubjects: vi.fn(),
  getStudyGraph: vi.fn(),
  listStudyActivity: vi.fn(),
  listStudyTimelineSummaries: vi.fn(),
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: db }))
vi.mock('../../src/services/agent/chat', () => ({ isChatBusy: { value: false }, draftStudyGraphChat }))
vi.mock('../../src/services/model/runner', () => ({}))
vi.mock('../../src/services/study/timelineSummary', () => ({ backfillClosedStudySessions: vi.fn() }))
vi.mock('../../src/utils/ui/agentIcons', () => ({}))
vi.mock('../../src/components/study/StudyQuestionBank.vue', () => ({ default: { template: '<div class="bank" />' } }))
vi.mock('../../src/components/study/StudyOverview.vue', () => ({ default: { render: renderOverview } }))
vi.mock('../../src/components/study/StudyMermaidGraph.vue', () => ({ default: { template: '<div class="graph" />' } }))

let app: App
let root: HTMLElement
const storageKey = 'zerror-study-subject'
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click()

beforeEach(async () => {
  localStorage.setItem(storageKey, '2')
  db.listStudySubjects.mockResolvedValue([
    { id: 1, name: '财务管理', node_count: 29, progress: 0.6 },
    { id: 2, name: 'Python', node_count: 32, progress: 0 },
  ])
  db.getStudyGraph.mockResolvedValue({ nodes: [] })
  db.listStudyActivity.mockResolvedValue([])
  db.listStudyTimelineSummaries.mockResolvedValue([])
  root = document.createElement('div')
  document.body.append(root)
  app = createApp(Study)
  app.mount(root)
  await settle()
})

afterEach(() => {
  app.unmount()
  root.remove()
  localStorage.removeItem(storageKey)
  vi.resetAllMocks()
})

describe('学习书架', () => {
  it('首次显示书架，仅标记上次学习的科目，点击后才加载课程', async () => {
    expect(root.querySelectorAll('.book')).toHaveLength(2)
    expect(root.querySelector('[data-id="2"] .bookmark')).not.toBeNull()
    expect(db.getStudyGraph).not.toHaveBeenCalled()
    expect(db.listStudyActivity).not.toHaveBeenCalled()

    click('[data-id="1"]')
    await settle()
    expect(root.querySelector('.study-review')).not.toBeNull()
    expect(db.getStudyGraph).toHaveBeenCalledWith(1)
    click('[aria-label="返回书架"]')
    await settle()
    expect(root.querySelector('.study-review')).toBeNull()
    expect(root.querySelector('[data-id="1"] .bookmark')).not.toBeNull()
    expect(localStorage.getItem(storageKey)).toBe('1')
  })

  it('工具栏使用应用内菜单切换科目，保留知识点数量和当前科目标记', async () => {
    click('[data-id="1"]')
    await settle()
    expect(root.querySelector('.study-toolbar select')).toBeNull()
    click('#study-subject')
    await settle()
    const options = document.querySelectorAll<HTMLButtonElement>('#study-subject-options [role="option"]')
    expect(options).toHaveLength(2)
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    expect(options[1].textContent).toContain('32 个知识点')
    options[1].click()
    await settle()
    expect(root.querySelector('#study-subject')?.textContent).toBe('Python')
    expect(root.querySelector('#study-subject')?.getAttribute('aria-expanded')).toBe('false')
    expect(db.getStudyGraph).toHaveBeenLastCalledWith(2)
    expect(localStorage.getItem(storageKey)).toBe('2')
  })

  it('仅在图谱视图提供绘制按钮，点击时传入当前科目', async () => {
    click('[data-id="1"]')
    await settle()
    expect(root.querySelector('.draw-action')).toBeNull()
    const modes = root.querySelector('[role="radiogroup"][aria-label="课程视图"]')!
    expect(modes.textContent).toContain('概览')
    expect(modes.querySelector('input:checked')?.getAttribute('value')).toBe('overview')
    click('.mode-switch input[value="graph"]')
    await settle()
    expect(root.querySelector('.study-toolbar .draw-action')).toBeNull()
    click('.study-graph .draw-action')
    expect(draftStudyGraphChat).toHaveBeenCalledWith({ subjectId: 1, subjectName: '财务管理' })
    click('.mode-switch input[value="overview"]')
    await settle()
    expect(root.querySelector('.draw-action')).toBeNull()
  })

  it('概览渲染失败后可以在当前课程重新加载', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      renderOverview.mockImplementationOnce(() => { throw new Error('概览渲染异常') })
      click('[data-id="1"]')
      await settle()
      expect(root.querySelector('.study-toolbar')).not.toBeNull()
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('重新加载')
      click('[role="alert"] button')
      await settle()
      expect(root.querySelector('[role="alert"]')).toBeNull()
      expect(root.querySelector('.study-review')?.textContent).toContain('掌握度')
      expect(root.querySelector('.outline')).not.toBeNull()
      expect(root.querySelector('.bank')).not.toBeNull()
    } finally {
      error.mockRestore()
    }
  })

  it('更新图谱时保留书架，明确跳转时直接打开指定课程图谱', async () => {
    window.dispatchEvent(new CustomEvent('study-graph-updated'))
    await settle()
    expect(db.getStudyGraph).not.toHaveBeenCalled()
    window.dispatchEvent(new CustomEvent('open-study-graph', { detail: { subjectId: 2 } }))
    await settle()
    expect(db.getStudyGraph).toHaveBeenCalledWith(2)
    expect(root.querySelector('.graph')).not.toBeNull()
    expect(root.querySelector('.mode-switch input:checked')?.getAttribute('value')).toBe('graph')
  })
})
