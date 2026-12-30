// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'
import type { ImportTaskStep } from '../../src/services/app/importTasks'
import { authRevision, authToken } from '../../src/services/app/auth'
import { websiteIdentityState } from '../../src/services/agent/websiteIdentity'
import { campusCatalogFor, campusPaperHeading, filterCatalog, hasCatalogTable, repeatsCatalog, type CampusCatalog } from '../../src/views/agentChat/campusCatalog'
import AgentCampusCatalog from '../../src/views/agentChat/AgentCampusCatalog.vue'

const { request, open } = vi.hoisted(() => ({ request: vi.fn(), open: vi.fn() }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: request }))
vi.mock('../../src/services/agent/chat', async () => ({ activeChatId: (await import('vue')).ref('chat') }))
vi.mock('../../src/views/agentChat/useAgentChatPanes', () => ({
  campusPaperStepId: (id: number) => 'campus-paper:' + id,
  openCampusPaper: open, toggleQuiz: vi.fn(), isQuizOpen: () => false,
}))

const campus = { id: 7, name: '测试学校' }
const course = { id: 8, name: '测试课程' }
const rows = [
  { paper_id: 10, tag: '学习通', year: 2024 },
  { paper_id: 11, tag: '在浙学', year: '2024' },
  { paper_id: 12, tag: '学习通', year: 2023 },
  { paper_id: 13, tag: '在浙学', year: null },
  { paper_id: 14, tag: '在浙学', year: null },
  { paper_id: 15, tag: '学习通', year: 2023 },
].map(row => ({ ...row, name: '[作业] 第一周', question_count: 14 }))
const result = { campus: campus.name, course: course.name, course_id: 8, count: rows.length, papers: rows }
const step: ImportTaskStep = {
  name: 'list_campus_papers', id: 's', kind: 'tool', status: 'done', startedAt: 1, label: '试卷',
  result: JSON.stringify(result), campusCovers: { 8: '8.webp' },
}
const message: AgentChatMessage = { id: 'a', role: 'assistant', status: 'done', steps: [step], content: '找到 6 份作业。' }
const papers = campusCatalogFor(message, '')!.catalog
const courses: CampusCatalog = {
  campusId: 7, campus: campus.name, covers: { 8: 'https://example.org/8.webp' },
  items: Array.from({ length: 6 }, (_, i) => ({ id: i + 3, name: '课程' + i, folders: 1 })),
}

describe('校园题库目录的消息来源', () => {
  it('直接请求试卷时按回执展示平台和年级，旧版及截断的回执退回原题名', () => {
    const raw = { paper: '[作业] 章节 · 部分一', paper_id: 30, tag: '在浙学', year: '2025' }
    const direct = { ...step, name: 'list_campus_questions', result: JSON.stringify(raw) }
    expect(campusPaperHeading(direct)).toEqual({ title: raw.paper, source: '在浙学 · 2025 级 · #30' })
    expect(campusPaperHeading({ ...direct, result: JSON.stringify({ ...raw, truncated: true }) })).toBeUndefined()
    expect(campusPaperHeading({ ...direct, result: '{' })).toBeUndefined()
    expect(campusPaperHeading(step)).toBeUndefined()
  })

  it('只使用完整的成功回执，显式要表格、后续看题或工具失败时不替换回复', () => {
    expect(campusCatalogFor(message, '用表格展示')).toBeUndefined()
    expect(campusCatalogFor({ ...message, status: 'streaming' }, '')).toBeUndefined()
    expect(campusCatalogFor({ ...message, steps: [step, { ...step, name: 'list_campus_questions' }] }, '')).toBeUndefined()
    for (const invalid of [
      { ...step, status: 'failed' as const }, { ...step, result: step.result!.slice(0, -1) },
      { ...step, result: JSON.stringify({ ...result, count: 7 }) },
      { ...step, result: JSON.stringify({ ...result, papers: rows.map(r => ({ ...r, paper_id: 4 })) }) },
    ]) expect(campusCatalogFor({ ...message, steps: [invalid] }, '')).toBeUndefined()
  })

  it('仅折叠命中本次目录的历史表格，不影响其他文字和代码', () => {
    const table = '| 名称 | 题数 |\n|---|---|\n| 第一周 | 14 |'
    expect(hasCatalogTable(table, papers)).toBe(true)
    expect(hasCatalogTable('第一周\n' + table.replace('第一周', '第二周'), papers)).toBe(false)
    expect(hasCatalogTable('~~~\n' + table + '\n~~~', papers)).toBe(false)
  })

  it('同名作业逐份检索，未知年级不用登录年份补齐', () => {
    expect(papers.items).toHaveLength(6)
    expect(filterCatalog(papers.items, '学习通 2023 级 第一周').map(r => r.id)).toEqual([12, 15])
    expect(filterCatalog(papers.items, '', '在浙学', 2024).map(r => r.id)).toEqual([11])
    expect(filterCatalog(papers.items, '', '在浙学', 0).map(r => r.id)).toEqual([13, 14])
    expect(filterCatalog(papers.items, '#1')).toHaveLength(0)
    expect(filterCatalog(papers.items, '#13').map(r => r.id)).toEqual([13])
  })

  it('保留按用户要求的统计或明细，普通目录下可以收起长篇重复罗列', () => {
    const content = courses.items.map(item => '- ' + item.name + '，课程题库内的作业和测验已收录。').join('\n')
    const summary = '这里是全部课程的目录。\n' + content
    expect(repeatsCatalog(summary, courses, '有哪些课程')).toBe(true)
    expect(repeatsCatalog(summary, courses, '列出每门课的统计')).toBe(false)
    expect(repeatsCatalog(summary, papers, '')).toBe(false)
  })
})

let root: HTMLDivElement
let app: App
const response = (data: unknown) => new Response(JSON.stringify(data))
const identity = () => response({ campus, enrollment_year: 2026 })
const mount = (...catalogs: CampusCatalog[]) => {
  app = createApp({ render: () => catalogs.map((catalog, i) => h(AgentCampusCatalog, { catalog, messageId: 'a' + i })) })
  app.mount(root)
}
const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button.catalog-row')]
const click = (label: string) => root.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!.click()
const select = async (label: string, value: string) => {
  const field = root.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!
  field.selectedIndex = [...field.options].findIndex(option => option.text === value)
  field.dispatchEvent(new Event('change'))
  await nextTick()
}

describe('校园题库目录交互', () => {
  beforeEach(() => {
    root = document.createElement('div')
    document.body.append(root)
    request.mockReset()
    open.mockReset()
    authToken.value = 'fixture'
    authRevision.value++
  })
  afterEach(() => {
    app?.unmount()
    root.remove()
    authToken.value = ''
    websiteIdentityState.profiles = []
  })

  it('平台图标优先来自已安装网站，未识别的平台仍展示真实名称', () => {
    const iconDataUrl = 'data:image/png;base64,AA=='
    websiteIdentityState.profiles = [{ name: '示例平台', host: 'example.org', loginHosts: [], iconDataUrl }]
    mount({ ...papers, items: [
      { id: 41, name: '试卷', tag_name: '示例平台' },
      { id: 42, name: '试卷', tag_name: '其他来源' },
      { id: 43, name: '试卷', tag_name: '学习通' },
    ] })
    expect(buttons()[0].querySelector('img')?.getAttribute('src')).toBe(iconDataUrl)
    expect(buttons()[1].querySelector('img')).toBeNull()
    expect(buttons()[1].textContent).toContain('其他来源')
    expect(buttons()[2].querySelector('img')).toBeTruthy()
  })

  it('筛选从第一页开始，每个同名作业打开自己的题目', async () => {
    mount(papers)
    expect(buttons()).toHaveLength(5)
    expect(root.querySelector('header img')?.getAttribute('src')).toBe('https://campuses.zerror.cc/images/8.webp')
    expect(buttons()[3].textContent).toContain('在浙学 · #13')
    expect(buttons()[4].textContent).toContain('在浙学 · #14')
    click('下一页')
    await nextTick()
    expect(buttons()).toHaveLength(1)
    await select('按平台筛选', '学习通')
    await select('按入学年份筛选', '2023 级')
    expect(buttons().map(b => b.title)).toEqual(['[作业] 第一周 · 学习通 · 2023 级 · #12', '[作业] 第一周 · 学习通 · 2023 级 · #15'])
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response([{ id: 98, content: '第二份题目' }]))
    buttons()[1].click()
    buttons()[1].click()
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(request.mock.calls.map(args => new URL(args[0]).pathname)).toEqual(['/user/campus', '/folders/15/questions'])
    expect(open).toHaveBeenCalledWith('a0', 15, '[作业] 第一周', [expect.objectContaining({ question: '第二份题目' })], '学习通 · 2023 级 · #15')
  })

  it('分类只取显式前缀，类型、平台、年级筛选可以叠加', async () => {
    mount({ ...papers, items: [...papers.items, { id: 99, name: '【考试】试题', tag_name: '学习通', year: 2023 },
      { id: 100, name: '关于考试的笔记' }] })
    const tabs = () => [...root.querySelectorAll<HTMLButtonElement>('.catalog-types button')]
    expect(tabs().map(tab => tab.textContent?.trim())).toEqual(['全部', '作业 6', '考试 1', '未分类 1'])
    tabs()[1].click()
    await select('按平台筛选', '学习通')
    await select('按入学年份筛选', '2023 级')
    expect(buttons()).toHaveLength(2)
    expect(tabs()[1].getAttribute('aria-pressed')).toBe('true')
    expect(tabs()[1].textContent).toContain('作业 2')
    tabs()[2].click()
    await nextTick()
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0].title).toContain('#99')
    expect(request).not.toHaveBeenCalled()
  })

  it('点击当帧进入课程，校验学校时显示封面和骨架，返回后保留搜索和页码且不再发起课程请求', async () => {
    let finish!: (value: Response) => void
    request.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    mount(courses)
    click('搜索课程')
    await nextTick()
    const input = root.querySelector('input')!
    input.value = '课程'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    click('下一页')
    await nextTick()
    buttons()[0].click()
    await nextTick()
    expect(root.querySelector('header strong')?.textContent).toBe('课程5')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('返回课程列表')
    expect(root.querySelector('header img')?.getAttribute('src')).toBe(courses.covers![8])
    expect(root.querySelectorAll('.catalog-skeleton .catalog-row')).toHaveLength(1)
    expect(root.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('正在加载试卷')
    expect(root.querySelector('section')?.getAttribute('aria-busy')).toBe('true')
    expect(root.textContent).not.toMatch(/读取中|暂无|0 份试卷/)
    expect(buttons()).toHaveLength(0)
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    click('返回课程列表')
    await nextTick()
    expect(request.mock.calls[0][1].signal.aborted).toBe(true)
    expect(root.querySelector('section')?.getAttribute('aria-busy')).toBe('false')
    expect(root.querySelector('input')?.value).toBe('课程')
    expect(buttons()).toHaveLength(1)
    expect(document.activeElement).toBe(buttons()[0])
    expect(buttons()[0].textContent).toContain('课程5')
    finish(identity())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(request).toHaveBeenCalledTimes(1)
    expect(root.querySelector('.catalog-skeleton')).toBeNull()
    expect(root.querySelector('header strong')?.textContent).toBe('校园题库')
  })

  it('切换到其他课程后，迟到的旧试卷列表不会覆盖新课程', async () => {
    let finish!: (value: Response) => void
    request.mockResolvedValueOnce(identity()).mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    mount({ ...courses, items: [{ id: 3, name: '课程甲', folders: 33 }, { id: 4, name: '课程乙' }] })
    buttons()[0].dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(root.querySelectorAll('.catalog-skeleton .catalog-row')).toHaveLength(5)
    expect(document.activeElement?.getAttribute('aria-label')).not.toBe('返回课程列表')
    click('返回课程列表')
    await nextTick()
    expect(request.mock.calls.map(args => args[1].signal.aborted)).toEqual([false, true])
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response({
      course: { id: 4, name: '课程乙' }, folders: [{ id: 34, name: '乙试卷' }],
    }))
    buttons()[1].click()
    await nextTick()
    expect(root.querySelector('header')?.textContent).not.toContain('0 份')
    await vi.waitFor(() => expect(buttons()[0]?.textContent).toContain('乙试卷'))
    finish(response({ course: { id: 3, name: '课程甲' }, folders: [{ id: 35, name: '甲试卷' }] }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(root.querySelector('header strong')?.textContent).toBe('课程乙')
    expect(buttons()[0].textContent).toContain('乙试卷')
    expect(root.querySelector('.catalog-skeleton')).toBeNull()
  })

  it('旧目录记录为零也不跳过校验，题数只合计已知且未归档的试卷，不合并同名试卷', async () => {
    mount({ ...courses, items: [{ ...course, folders: 0 }] })
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response({ course, folders: [
      { id: 1, name: '[作业] 第一周', question_count: 7 },
      { id: 2, name: '[作业] 第一周', question_count: 5 },
      { id: 3, name: '[测验] 第一周', question_count: 9, archived: true },
    ] }))
    buttons()[0].click()
    await nextTick()
    expect(root.querySelectorAll('.catalog-skeleton .catalog-row')).toHaveLength(1)
    expect(root.textContent).not.toMatch(/暂无|0 份试卷/)
    await vi.waitFor(() => expect(buttons()).toHaveLength(2))
    expect(root.querySelector('.catalog-summary')?.textContent).toBe('作业 · 共 12 题')
    expect(root.querySelector('header')?.textContent).toContain('2 份试卷')
    expect(buttons().map(button => button.title)).toEqual(['[作业] 第一周 · #1', '[作业] 第一周 · #2'])
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response([{ id: 81, content: '实际题目' }]))
    buttons()[0].click()
    await vi.waitFor(() => expect(root.querySelector('.catalog-summary')?.textContent).toBe('作业 · 共 6 题'))
    expect(buttons()[0].textContent).toContain('1 题')
  })

  it('原课程请求未完成时切换账号会清除骨架和旧课程，不展示迟到的错误', async () => {
    let reject!: (error: Error) => void
    request.mockResolvedValueOnce(identity()).mockReturnValueOnce(new Promise<Response>((_, fail) => { reject = fail }))
    mount(courses)
    buttons()[0].click()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    authRevision.value++
    reject(new Error('已取消'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(request.mock.calls[1][1].signal.aborted).toBe(true)
    expect(root.querySelector('header strong')?.textContent).toBe('校园题库')
    expect(root.querySelector('.catalog-skeleton, .catalog-error')).toBeNull()
    expect(buttons()).toHaveLength(5)
  })

  it('课程失败在原位重试，只有成功返回空列表后才显示空状态', async () => {
    request.mockResolvedValueOnce(identity()).mockRejectedValueOnce(new Error('网络未连接'))
    mount(courses)
    click('下一页')
    await nextTick()
    buttons()[0].click()
    await vi.waitFor(() => expect(root.querySelector('.catalog-error')?.textContent).toContain('网络未连接'))
    expect(root.querySelector('header strong')?.textContent).toBe('课程5')
    expect(root.querySelector('.catalog-skeleton, .catalog-empty')).toBeNull()
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response({ course, folders: [] }))
    root.querySelector<HTMLButtonElement>('.course-error button')!.click()
    await nextTick()
    expect(root.querySelector('.catalog-skeleton')).toBeTruthy()
    expect(root.querySelector('.catalog-error')).toBeNull()
    await vi.waitFor(() => expect(root.querySelector('.catalog-empty')?.textContent).toContain('暂无'))
    expect(request.mock.calls.map(args => new URL(args[0]).pathname)).toEqual(['/user/campus', '/courses/8', '/user/campus', '/courses/8'])
    click('返回课程列表')
    await nextTick()
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0].textContent).toContain('课程5')
  })

  it('返回课程页保留页码和封面，空图或加载失败时保留占位，打开课程不预取所有试卷', async () => {
    mount(courses)
    expect(root.querySelectorAll('.course-cover svg')).toHaveLength(5)
    click('下一页')
    await nextTick()
    const img = root.querySelector('.course-cover img')!
    expect(img.getAttribute('src')).toBe('https://example.org/8.webp')
    img.dispatchEvent(new Event('load'))
    await nextTick()
    expect(root.querySelector('.course-cover svg')).toBeNull()
    img.dispatchEvent(new Event('error'))
    await nextTick()
    expect(root.querySelector('.course-cover svg')).toBeTruthy()
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response({ course, folders: [
      { id: 22, name: '作业', tag_name: '学习通', year: '2024' },
      { id: 23, name: '已归档', archived: true },
    ] }))
    buttons()[0].click()
    await vi.waitFor(() => expect(root.querySelector('header strong')?.textContent).toBe(course.name))
    expect(request).toHaveBeenCalledTimes(2)
    expect(root.querySelector('header img')?.getAttribute('src')).toBe('https://example.org/8.webp')
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0].textContent).toContain('学习通 · 2024 级')
    expect(buttons()[0].querySelector('.item-count')).toBeNull()
    click('返回课程列表')
    await nextTick()
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0].textContent).toContain('课程5')
  })

  it('旧课程目录和试卷目录共用本校封面查询，按编号关联，跨校不匹配', async () => {
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response([
      { ...course, image: '8.webp' }, { id: 3, name: '课程0', image: '3.webp' },
    ]))
    mount({ ...courses, covers: undefined }, { ...papers, covers: undefined }, { ...papers, campusId: 77, covers: undefined })
    await vi.waitFor(() => expect(root.querySelectorAll('.course-cover img')).toHaveLength(2))
    expect(request).toHaveBeenCalledTimes(2)
    expect([...root.querySelectorAll<HTMLImageElement>('.course-cover img')].map(img => img.src.split('/').at(-1))).toEqual(['3.webp', '8.webp'])
    expect(root.querySelector('section:last-child .course-cover img')).toBeNull()
  })

  it('换学校后不打开过去的试卷，可以重试', async () => {
    mount(papers)
    request.mockResolvedValueOnce(response({ campus: { ...campus, name: '另一所学校' } }))
    buttons()[0].click()
    await vi.waitFor(() => expect(root.querySelector('.catalog-error')?.textContent).toContain('学校已变化'))
    expect(request).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response([]))
    buttons()[0].click()
    await vi.waitFor(() => expect(root.querySelector('.catalog-error')?.textContent).toContain('暂无题目'))
  })

  it.each(['换账号', '切换选择', '翻页'])('%s 后忽略迟到的试卷响应', async action => {
    mount(papers)
    let finish!: (response: Response) => void
    request.mockResolvedValueOnce(identity()).mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    buttons()[0].click()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(buttons()[0].textContent).toContain('14 题')
    expect(buttons()[0].getAttribute('aria-busy')).toBe('true')
    expect(root.textContent).not.toContain('读取中')
    if (action === '换账号') authRevision.value++
    if (action === '翻页') click('下一页')
    if (action === '切换选择') {
      request.mockResolvedValueOnce(identity()).mockResolvedValueOnce(response([{ id: 2, content: '新题目' }]))
      buttons()[1].click()
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
    }
    finish(response([{ id: 1, content: '旧题目' }]))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(open.mock.calls.map(call => call[1])).toEqual(action === '切换选择' ? [11] : [])
  })
})
