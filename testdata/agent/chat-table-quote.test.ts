// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createApp, h, nextTick, provide, ref, type App } from 'vue'
import { getMarkdown, parseMarkdownToStructure } from 'markstream-vue'
import AgentMarkdownTable from '../../src/views/agentChat/AgentMarkdownTable.vue'
import { courseListKey, useTableQuotes } from '../../src/views/agentChat/useTableQuotes'
import { coursesByMessage, takeCourseCovers, type SiteCourse } from '../../src/services/agent/siteCourses'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'

let app: App
let root: HTMLDivElement
afterEach(() => {
  app.unmount()
  root.remove()
  vi.restoreAllMocks()
})

async function mount(courses?: SiteCourse[]) {
  root = document.createElement('div')
  document.body.append(root)
  const add = vi.fn()
  const session = ref('one')
  const table = ref('| # | 名称 | 作者 |\n|---|---|---|\n| 1 | **文集** | 小李 |')
  const md = getMarkdown('chat-table-test')
  app = createApp({
    setup() {
      provide(courseListKey, () => courses)
      const drag = useTableQuotes(ref(root), () => session.value, add)
      return () => h('section', [
        h(AgentMarkdownTable, { node: parseMarkdownToStructure(table.value, md, { final: true })[0], indexKey: 't' }),
        h('div', { class: 'composer-box' }, [h('span', '草稿')]),
        drag.value && h('div', { class: 'preview' }, drag.value.label),
      ])
    },
  })
  app.mount(root)
  await nextTick()
  return { add, session, table }
}

it('同一对话重读后按课程和班级补全旧封面，保留同名课，图片地址不进入模型和引用', async () => {
  const name = 'browser_site_chaoxing__catalog'
  const cover = 'https://p.ananas.chaoxing.com/star4/example/240_130c.jpg'
  const row = { id: 'old:42:1', kind: 'courses', title: '文集', teacher: '小李' }
  const data = { status: 'listed', items: [
    { ...row, id: 'fresh:42:1', cover },
    { ...row, id: 'fresh:42:2', cover: 'https://chaoxing.com.invalid/pixel.jpg' },
  ] }
  const covers = takeCourseCovers(name, data)
  expect(covers).toEqual({ 'fresh:42:1': cover })
  expect(JSON.stringify(data)).not.toContain('https')
  const message = (id: string, result: unknown, siteCourseCovers?: Record<string, string>) => ({
    id, role: 'assistant', status: 'done', content: '',
    steps: [{ id, kind: 'tool', label: '', startedAt: 0, name, status: 'done', siteCourseCovers,
      result: JSON.stringify({ ok: true, repository: { id: 'chaoxing' }, result }) }],
  } as AgentChatMessage)
  const old = message('first', { status: 'listed', items: [row, { ...row, id: 'old:42:2', teacher: '小王' }] })
  const courses = coursesByMessage([old, message('second', data, covers)]).get('first')!
  expect(courses.map(item => item.cover)).toEqual([cover, undefined])
  const { table, add } = await mount(courses)
  table.value = '| # | 课程名称 | 教师 |\n|---|---|---|\n| 1 | 文集 | 小王 |\n| 2 | 文集 | 小李 |'
  await nextTick()
  expect(root.querySelectorAll('.course')).toHaveLength(2)
  expect(root.querySelector('.course-list > :last-child img')?.getAttribute('src')).toBe(cover)
  root.querySelector<HTMLButtonElement>('.course-list > :last-child button')!.click()
  expect(add).toHaveBeenCalledWith('学习通 · 文集\n教师：小李')
  table.value = '| 课程名称 | 进度 |\n|---|---|\n| 文集 | 23% |'
  await nextTick()
  expect(root.querySelector('.course')).toBeNull()
  expect(root.querySelector('table')?.textContent).toContain('23%')
})

it('课程展示核对仓库与工具归属，不跨站补封面，也不把混合结果套成单一平台', async () => {
  const item = { id: '42', kind: 'courses', title: '通识课', teacher: '老师' }
  const name = 'browser_site_zjooc__catalog'
  const source = { id: 'zjooc', host: 'zjooc.cn' }
  const cover = 'https://cdn.zjooc.cn/img/cover.jpg'
  const listed = { status: 'listed', items: [{ ...item, cover },
    { ...item, id: 'x', cover: 'https://cdn.ananas.com/other.jpg' },
    { ...item, id: 'y', cover: 'https://zjooc.cn.invalid/cover.jpg' }] }
  const covers = takeCourseCovers(name, listed, source)
  expect(covers).toEqual({ '42': cover })
  expect(JSON.stringify(listed)).not.toContain('https')
  const message = (id: string, name: string, repository: object, siteCourseCovers?: Record<string, string>) => ({
    id, role: 'assistant', status: 'done', content: '',
    steps: [{ id, kind: 'tool', label: '', startedAt: 0, name, status: 'done', siteCourseCovers,
      result: JSON.stringify({ ok: true, repository, result: { status: 'listed', items: [item] } }) }],
  } as AgentChatMessage)
  const courses = coursesByMessage([message('one', name, source, covers),
    message('two', 'browser_site_chaoxing__catalog', { id: 'chaoxing', host: 'chaoxing.com' }),
    message('wrong', name, { id: 'other', host: 'zjooc.cn' }),
    message('forged', name, { id: 'zjooc', host: 'other.example' })])
  expect([...courses.keys()]).toEqual(['one', 'two'])
  expect(courses.get('one')![0]).toMatchObject({ siteName: '在浙学', cover })
  expect(courses.get('two')![0].cover).toBeUndefined()
  const { table } = await mount([...courses.get('one')!, ...courses.get('two')!])
  table.value = '| 课程名称 | 教师 |\n|---|---|\n| 通识课 | 老师 |'
  await nextTick()
  expect(root.querySelector('.course')).toBeNull()
  expect(root.querySelector('table')?.textContent).toContain('通识课')
})

it('引用可见内容和列名，表头引用整表，追加行后仍对应当前行', async () => {
  const { add, table } = await mount()
  root.querySelector<HTMLButtonElement>('tbody .table-quote')!.click()
  expect(add).toHaveBeenLastCalledWith('名称：文集\n作者：小李')
  table.value += '\n| 2 | 游记 | 小张 |'
  await nextTick()
  await nextTick()
  root.querySelector<HTMLButtonElement>('tbody tr:last-child .table-quote')!.click()
  expect(add).toHaveBeenLastCalledWith('名称：游记\n作者：小张')
  root.querySelector<HTMLButtonElement>('thead .table-quote')!.click()
  expect(add).toHaveBeenLastCalledWith('#\t名称\t作者\n1\t文集\t小李\n2\t游记\t小张')
})

it('仅松手到本会话的输入框才引用，取消、切换会话和后续合成点击不重复添加', async () => {
  const { add, session } = await mount()
  const handle = root.querySelector<HTMLButtonElement>('tbody .table-quote')!
  const draft = root.querySelector('.composer-box span')!
  const point = vi.fn(() => draft)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: point })
  onTestFinished(() => { Reflect.deleteProperty(document, 'elementFromPoint') })
  const fire = (type: string, x: number) => handle.dispatchEvent(Object.assign(
    new MouseEvent(type, { bubbles: true, clientX: x, detail: 1 }),
    { pointerId: 1, isPrimary: true },
  ))
  const start = () => {
    fire('pointerdown', 0)
    fire('pointermove', 20)
  }
  const end = () => {
    fire('pointerup', 20)
    fire('click', 20)
  }
  start()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  end()
  start()
  session.value = 'two'
  await nextTick()
  end()
  start()
  point.mockReturnValueOnce(handle)
  end()
  expect(add).not.toHaveBeenCalled()
  start()
  await nextTick()
  expect(root.querySelector('.preview')).toBeTruthy()
  end()
  await nextTick()
  expect(root.querySelector('.preview')).toBeNull()
  expect(add).toHaveBeenCalledTimes(1)
  expect(add).toHaveBeenCalledWith('名称：文集\n作者：小李')
  expect(draft.textContent).toBe('草稿')
})
