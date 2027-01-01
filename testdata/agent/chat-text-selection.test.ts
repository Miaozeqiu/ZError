// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { readThreadSelection } from '../../src/utils/ui/threadSelection'
import { formatQuizAttempt } from '../../src/services/agent/quizAttemptText'
import { newRun, transitionRun } from '../../src/services/agent/core/run'
import { pendingWebsiteVerification } from '../../src/services/agent/chatLogin'

const state = vi.hoisted(() => ({} as Record<string, any>))
const clipboard = vi.hoisted(() => vi.fn())
const openReview = vi.hoisted(() => vi.fn())
const toggleQuiz = vi.hoisted(() => vi.fn())
const openHomework = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: clipboard }))
vi.mock('../../src/services/agent/chat', async () => {
  const { reactive, ref } = await import('vue')
  state.chat = ref({ messages: [{ id: 'reply', role: 'assistant', content: 'First paragraph', status: 'done', steps: [] }] })
  state.id = ref('one')
  state.modelRequests = reactive(new Map())
  return { activeChat: state.chat, activeChatId: state.id, activeModelRequests: state.modelRequests, parseMessageParts: (text: string) => [{ type: 'text', text }], isFileAttachment: () => false, isImageAttachment: () => false }
})
vi.mock('../../src/views/agentChat/useAgentChatPanes', async () => ({
  campusPaperStepId: (id: number) => 'campus-paper:' + id, openCampusPaper: vi.fn(),
  openedWriteStepId: (await import('vue')).ref(null), openWrite: vi.fn(),
  fallbackQuizCards: (message: any) => message.markdownCards ?? [],
  isQuizOpen: (_id: string, stepId: string) => state.chat.value.openStep === stepId, toggleQuiz,
  openedQuizKey: (await import('vue')).ref(null), homeworkPaneKey: (id: string) => id, openHomeworkPane: openHomework,
  openQuizReview: openReview, quizCardForReview: () => ({ uid: 'q-1' }),
}))
vi.mock('../../src/views/agentChat/AgentChatFeatureCards.vue', () => ({ default: { render: () => null } }))
vi.mock('../../src/composables/useTheme', () => ({ themeState: { isDark: false } }))
vi.mock('../../src/views/agentChat/markdown', () => ({ default: {
  props: { content: String },
  render() {
    return h('div', { class: 'markdown-renderer' }, this.content === 'First paragraph' ? [
      h('p', { id: 'first' }, 'First paragraph'),
      h('ul', [h('li', { id: 'second' }, ['Second ', h('a', { href: '#example' }, 'link'), ' line'])]),
      h('p', { id: 'last' }, 'Last paragraph'),
    ] : this.content)
  },
} }))
import AgentChatThread from '../../src/views/agentChat/AgentChatThread.vue'
let root: HTMLDivElement
let app: App
let pinned = true
const quote = vi.fn()
const ask = vi.fn()
const openModel = vi.fn()
const resume = vi.fn()
const pointer = (target: Element) => {
  const event = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}
const select = (from: Node, to: Node, backwards = false) => {
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.setBaseAndExtent(backwards ? to : from, backwards ? to.textContent!.length : 0, backwards ? from : to, backwards ? 0 : to.textContent!.length)
  document.dispatchEvent(new Event('selectionchange'))
  return selection
}
const thread = () => root.querySelector<HTMLElement>('.chat-thread')!
beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  pinned = true
  root = document.createElement('div'); document.body.append(root)
  app = createApp({ render: () => h(AgentChatThread, {
    showFeatureCards: false, fileManagerLabel: '文件', onQuote: quote, onAsk: ask, onOpenModel: openModel, onResume: resume,
    'onUpdate:pinned': (value: boolean) => { pinned = value },
  }) })
  app.mount(root)
  await vi.dynamicImportSettled()
  await nextTick()
})
afterEach(() => {
  app.unmount(); root.remove()
  // Vue's leave transition retains teleported menu DOM until the next frames.
  document.querySelectorAll('.context-menu').forEach(menu => menu.remove())
  window.getSelection()?.removeAllRanges(); vi.unstubAllGlobals()
})

describe('native chat text selection', () => {
  it('keeps the original campus reply available for selection under the interactive directory', async () => {
    const previous = state.chat.value
    const content = '找到一份。\n\n| 名称 | 题数 |\n|---|---|\n| 第一周 | 14 |'
    const result = JSON.stringify({ campus: '学校', course: '课程', course_id: 2, count: 1,
      papers: [{ paper_id: 9, name: '[作业] 第一周', tag: '学习通', year: 2024, question_count: 14 }] })
    const step = { id: 's', name: 'list_campus_papers', status: 'done', kind: 'tool', result, campusCovers: { 2: '2.webp' } }
    try {
      state.chat.value = { messages: [{ id: 'reply', role: 'assistant', status: 'done', content, steps: [step] }] }
      await nextTick()
      expect(root.querySelector('.catalog-row')?.textContent).toContain('学习通 · 2024 级')
      expect(root.querySelector('.markdown-renderer')).toBeNull()
      const original = [...root.querySelectorAll('button')].find(button => button.textContent?.includes('查看原回复'))!
      const panel = document.getElementById(original.getAttribute('aria-controls')!)!
      original.click()
      await nextTick()
      expect(panel.querySelector('.markdown-renderer')?.textContent).toBe(content)
      original.click()
      await nextTick()
      expect(root.querySelector('.markdown-renderer')).toBeNull()
      expect(state.chat.value.messages[0].content).toBe(content)
    } finally {
      state.chat.value = previous
      await nextTick()
    }
  })

  it('keeps the jump button hidden when clicking or scrolling a short conversation', () => {
    pointer(thread())
    document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    thread().dispatchEvent(new WheelEvent('wheel', { deltaY: -80 }))
    expect(pinned).toBe(true)
  })

  it('keeps forward/backward selections across paragraphs, links and tool blocks without cancelling native events', async () => {
    Object.defineProperties(thread(), { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } })
    const activity = document.createElement('div'); activity.className = 'activity-entry'; activity.textContent = 'Read the page'
    root.querySelector('.assistant-turn')!.append(activity)
    const first = root.querySelector('#first')!.firstChild!
    const last = activity.firstChild!
    for (const backwards of [false, true]) {
      const selection = select(first, last, backwards)
      const text = readThreadSelection(thread())
      expect(text).toContain('First paragraph')
      expect(text).toContain('Second link line')
      expect(text).toContain('Read the page')
      expect(pointer(root.querySelector('#first')!).defaultPrevented).toBe(false)
      expect(selection.toString()).toBe(text)
      const event = new Event('selectstart', { bubbles: true, cancelable: true })
      root.querySelector('#first')!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(pinned).toBe(false)
    }
    const copy = new Event('copy', { bubbles: true, cancelable: true })
    thread().dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(false)
    expect(root.querySelector('.chat-selection')).toBeNull()
  })

  it.each(['复制', '引用', '提问'])('keeps the selected text for %s even when menu focus collapses the native range', async (label) => {
    const expected = select(root.querySelector('#first')!.firstChild!, root.querySelector('#last')!.firstChild!).toString()
    thread().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await nextTick()
    const item = [...document.querySelectorAll<HTMLElement>('.context-menu .menu-item')].find(item => item.textContent?.trim() === label)!
    expect(item).toBeTruthy()
    window.getSelection()?.removeAllRanges()
    pointer(item); item.click(); await nextTick()
    expect(label === '复制' ? clipboard : label === '引用' ? quote : ask).toHaveBeenCalledWith(expected)
  })

  it('does not steal a selection from the composer or clear it when changing chats', async () => {
    const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.textContent = 'Composer text'
    document.body.append(editor)
    select(editor.firstChild!, editor.firstChild!)
    expect(readThreadSelection(thread())).toBe('')
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    thread().dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(false)
    state.id.value = 'other'; await nextTick()
    expect(window.getSelection()?.toString()).toBe('Composer text')
    editor.remove()
  })
})

describe('发送消息的入场动画', () => {
  const pair = (id: string) => [
    { id, role: 'user', content: '新消息', status: 'done', steps: [] },
    { id: id + '-reply', role: 'assistant', content: '', status: 'streaming', steps: [] },
  ]
  const entering = () => [...root.querySelectorAll('.user-turn.is-entering')]
  const animations = vi.fn()
  const original = Object.getOwnPropertyDescriptor(HTMLDivElement.prototype, 'getAnimations')
  beforeEach(() => {
    state.chat.value = { messages: [] }
    animations.mockReset().mockReturnValue([])
    Object.defineProperty(HTMLDivElement.prototype, 'getAnimations', { configurable: true, value: animations })
  })
  afterEach(() => {
    if (original) Object.defineProperty(HTMLDivElement.prototype, 'getAnimations', original)
    else Reflect.deleteProperty(HTMLDivElement.prototype, 'getAnimations')
  })

  it('脱敏进行中不渲染空消息，正文通过检查后才播放一次发送动画', async () => {
    const [user, assistant] = pair('pending')
    const ready = Promise.withResolvers<void>()
    animations.mockReturnValueOnce([{ finished: ready.promise }])
    state.chat.value.messages.push({ ...user, content: '', inputUnavailable: true }, assistant)
    await nextTick()
    expect(root.querySelector('.user-turn')).toBeNull()
    Object.assign(state.chat.value.messages[0], { inputUnavailable: undefined, content: '已处理' })
    await nextTick()
    expect(entering()).toHaveLength(1)
    expect(entering()[0].textContent).toContain('已处理')
    ready.resolve()
    await ready.promise
  })

  it('首轮在新建会话的同一帧发出，正文和回复更新不重复播放', async () => {
    const opacity = Promise.withResolvers<void>()
    const move = Promise.withResolvers<void>()
    animations.mockReturnValueOnce([{ finished: opacity.promise }, { finished: move.promise }])
    state.id.value = 'draft'
    state.chat.value = { messages: [] }
    state.chat.value.messages.push(...pair('first'))
    await nextTick()
    const turn = root.querySelector('.user-turn')!
    expect(entering()).toEqual([turn])
    opacity.resolve()
    await opacity.promise
    expect(entering()).toEqual([turn])
    move.resolve()
    await Promise.allSettled([opacity.promise, move.promise])
    expect(entering()).toHaveLength(0)
    state.chat.value.messages[0].content = '更新后的正文'
    state.chat.value.messages[1].content = '流式回复'
    await nextTick()
    expect(entering()).toHaveLength(0)
    expect(animations).toHaveBeenCalledOnce()
  })

  it('仅对当前会话新增的消息播放，切换和恢复历史都不重播', async () => {
    const motion = Promise.withResolvers<void>()
    animations.mockReturnValueOnce([{ finished: motion.promise }])
    state.chat.value = { messages: pair('history') }
    await nextTick()
    expect(entering()).toHaveLength(0)
    state.chat.value.messages[1].status = 'done'
    state.chat.value.messages.push(...pair('follow-up'))
    await nextTick()
    expect(entering()).toEqual([root.querySelectorAll('.user-turn')[1]])
    const conversation = state.chat.value
    state.id.value = 'elsewhere'
    state.chat.value = { messages: pair('elsewhere') }
    await nextTick()
    expect(entering()).toHaveLength(0)
    state.id.value = 'draft'
    state.chat.value = conversation
    await nextTick()
    motion.resolve()
    await Promise.allSettled([motion.promise])
    expect(entering()).toHaveLength(0)
    expect(animations).toHaveBeenCalledOnce()
  })

  it('取消动效后立即收尾，监控消息和工具回执不触发发送动画', async () => {
    const motion = Promise.withResolvers<void>()
    animations.mockReturnValueOnce([{ finished: motion.promise }])
    state.chat.value.messages.push(...pair('outbound'))
    await nextTick()
    expect(entering()).toHaveLength(1)
    motion.reject(new DOMException('Cancelled', 'AbortError'))
    await Promise.allSettled([motion.promise])
    expect(entering()).toHaveLength(0)
    const [notice, response] = pair('watch')
    state.chat.value.messages.push({ ...notice, kind: 'watch' }, response)
    await nextTick()
    expect(entering()).toHaveLength(0)
    state.chat.value.messages.push({ ...response, id: 'tool', kind: 'tool' })
    await nextTick()
    expect(entering()).toHaveLength(0)
    expect(animations).toHaveBeenCalledOnce()
  })

  it('无过渡动画时不残留入场标记', async () => {
    state.chat.value.messages.push(...pair('static'))
    await nextTick()
    await nextTick()
    expect(animations).toHaveBeenCalledOnce()
    expect(entering()).toHaveLength(0)
  })
})

it('folds consecutive tool calls and keeps search results and interleaved text accessible', async () => {
  const content = '\n\nChecking the result.'
  const search = {
    id: 'search', kind: 'tool', name: 'web_search', label: '搜索', status: 'done', startedAt: 1, atContentLength: 0,
    result: JSON.stringify({ query: 'example', results: [{ title: 'Example result', url: 'https://example.com' }] }),
  }
  const read = { id: 'read', kind: 'tool', name: 'browser_get_page', label: '读取网页', status: 'done', startedAt: 2, atContentLength: 2 }
  const finish = { id: 'finish', kind: 'tool', name: 'browser_snapshot', label: '确认结果', status: 'done', startedAt: 3, atContentLength: content.length }
  state.chat.value = { messages: [{ id: 'grouped', role: 'assistant', content, status: 'done', steps: [search, read, finish] }] }
  await nextTick()
  const group = root.querySelector<HTMLButtonElement>('.is-group-toggle')!
  expect(group.textContent?.trim()).toBe('搜索并浏览了网页')
  expect(group.getAttribute('aria-expanded')).toBe('false')
  expect(thread().textContent).not.toContain('读取网页')
  expect(thread().textContent).toContain('确认结果')
  expect(root.querySelector('.assistant-text')).not.toBeNull()

  group.click()
  await nextTick()
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(thread().textContent).toContain('读取网页')
  expect(Array.from(root.querySelectorAll('.is-group-child .activity-text'), label => label.getAttribute('title')))
    .toEqual(['搜索了 example', '读取网页'])
  expect(root.querySelector('.search-results-block')).toBeNull()
  root.querySelector<HTMLButtonElement>('.activity-entry button.activity-line')!.click()
  await nextTick()
  expect(thread().textContent).toContain('Example result')

  group.click()
  await nextTick()
  expect(group.getAttribute('aria-expanded')).toBe('false')
  const panel = document.getElementById(group.getAttribute('aria-controls')!)!
  expect(panel.hasAttribute('inert')).toBe(true)
  expect(panel.classList.contains('is-open')).toBe(false)
  expect(thread().textContent).toContain('确认结果')

  group.click()
  await nextTick()
  expect(panel.hasAttribute('inert')).toBe(false)
  expect(panel.textContent).toContain('Example result')
})

describe('折叠的操作摘要', () => {
  const mountGroup = async (names: string[]) => {
    const steps = names.map((name, i) => ({ id: String(i), kind: 'tool', name, label: name, status: 'done', startedAt: i }))
    state.chat.value = { messages: [{ id: 'summary', role: 'assistant', content: '', status: 'streaming', steps }] }
    await nextTick()
    return root.querySelector<HTMLButtonElement>('.is-group-toggle')!
  }

  it.each([
    { names: ['get_practice_history', 'list_recent_wrong_questions', 'get_practice_history'], label: '查看了练习记录和错题' },
    { names: ['read_agent_skill', 'list_recent_wrong_questions', 'load_agent_tools', 'list_questions', 'list_questions'], label: '查看了错题和题库' },
    { names: ['get_file_info', 'read_range', 'run_file_script'], label: '解析了文件' },
    { names: ['browser_read_agent_skill', 'load_agent_tools'], label: '查阅了操作指引' },
    { names: ['browser_site_example__submit', 'browser_finish'], label: '网页操作' },
    { names: ['third_party_action', 'external_tool'], label: '操作详情' },
  ])('用“$label”概括可展开的步骤', async ({ names, label }) => {
    const group = await mountGroup(names)
    expect(group.textContent?.trim()).toBe(label)
    expect(group.querySelector('.activity-icon')).toBeNull()
    group.click()
    await nextTick()
    expect(group.textContent?.trim()).toBe(label)
    expect(root.querySelectorAll('.is-group-child')).toHaveLength(names.length)
  })

  it('写入未确认时只显示解析结果，保留失败详情', async () => {
    const group = await mountGroup(['run_file_script', 'save_questions'])
    const [read, write] = state.chat.value.messages[0].steps
    write.receipt = { complete: false, total: 20, total_saved: 5, remaining: 15 }
    await nextTick()
    expect(group.textContent?.trim()).toBe('解析了文件')
    write.receipt = { complete: true, total: 20, total_saved: 20, remaining: 0 }
    await nextTick()
    expect(group.textContent?.trim()).toBe('解析了文件，写入了题目')
    write.status = read.status = 'failed'
    write.detail = '写入中断'
    await nextTick()
    expect(group.textContent?.trim()).toBe('操作失败')
    group.click()
    await nextTick()
    expect(root.querySelector('.activity-detail')).toBeNull()
    expect(root.querySelectorAll('.activity-icon[aria-label="步骤未成功"]')).toHaveLength(2)
    root.querySelector<HTMLButtonElement>('button.activity-line.is-failed')!.click()
    await nextTick()
    expect(thread().textContent).toContain('写入中断')
  })

  it('网页未加载完成时不把没有进展的操作描述成浏览成功', async () => {
    const group = await mountGroup(['browser_get_page', 'browser_site_example__submit'])
    const [page, site] = state.chat.value.messages[0].steps
    page.receipt = { pageLoadTimedOut: true }
    site.receipt = { result: { noProgress: true } }
    await nextTick()
    expect(group.textContent?.trim()).toBe('操作详情')
  })
})

it('groups adjacent standalone tool receipts and preserves the group when more calls arrive', async () => {
  const receipt = (id: string, label: string, status = 'done', detail?: string) => ({
    id, role: 'assistant', kind: 'tool', content: '', status: status === 'running' ? 'streaming' : status,
    error: detail,
    steps: [{ id, kind: 'tool', name: 'browser_get_page', label, status, detail }],
  })
  state.chat.value = { messages: [
    receipt('first-tool', '读取网页'),
    receipt('second-tool', '点击按钮', 'failed', '按钮不可用'),
  ] }
  await nextTick()
  const group = root.querySelector<HTMLButtonElement>('.is-group-toggle')!
  expect(group.querySelector('.activity-text')?.textContent).toBe('浏览了网页')
  expect(group.textContent?.trim()).toBe('浏览了网页')
  expect(group.getAttribute('aria-description')).toContain('未成功')
  expect(root.querySelectorAll('.chat-turn')).toHaveLength(1)
  expect(root.querySelector('.activity-detail')).toBeNull()
  group.click()
  await nextTick()
  expect(thread().textContent).toContain('读取网页')
  expect(thread().textContent).not.toContain('按钮不可用')
  const failed = root.querySelector<HTMLButtonElement>('button.activity-line.is-failed')!
  expect(failed.getAttribute('aria-expanded')).toBe('false')
  expect(failed.querySelector('.activity-icon')?.getAttribute('aria-label')).toBe('步骤未成功')
  failed.click()
  await nextTick()
  expect(failed.getAttribute('aria-expanded')).toBe('true')
  expect(thread().textContent).toContain('按钮不可用')
  const reason = document.getElementById(failed.getAttribute('aria-controls')!)!
  expect(reason.hasAttribute('inert')).toBe(false)
  failed.click()
  await nextTick()
  expect(reason.hasAttribute('inert')).toBe(true)
  const panel = document.getElementById(group.getAttribute('aria-controls')!)!
  expect(panel.querySelectorAll('.activity-entry')).toHaveLength(2)
  expect(root.querySelectorAll('.chat-turn')).toHaveLength(1)

  state.chat.value.messages.push(receipt('third-tool', '运行脚本', 'running'))
  await nextTick()
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(group.querySelector('.activity-text')?.textContent).toBe('浏览了网页')
  expect(group.textContent).not.toMatch(/失败|工具调用/)
  expect(panel.querySelector('.is-live')?.textContent).toContain('运行脚本')
  expect(thread().textContent).toContain('运行脚本')
  expect(panel.querySelectorAll('.activity-entry')).toHaveLength(3)
  expect(thread().textContent).not.toContain('正在调用模型')

  state.chat.value.messages.push(
    { id: 'user', role: 'user', content: '继续', status: 'done', steps: [] },
    receipt('fourth-tool', '再次读取'),
  )
  group.click()
  await nextTick()
  expect(group.textContent?.trim()).toBe('运行脚本')
  expect(group.querySelector('.is-live')?.textContent).toBe('运行脚本')
  expect(panel.querySelector('.is-live')).toBeNull()
  expect(thread().textContent).toContain('再次读取')
  expect(panel.hasAttribute('inert')).toBe(true)
  expect(panel.classList.contains('is-open')).toBe(false)
})

it('keeps a separate receipt error between tool groups', async () => {
  state.chat.value = { messages: ['读取网页', '检查结果', '重试操作', '再次确认'].map((label, index) => ({
    id: `receipt-${index}`, role: 'assistant', kind: 'tool', content: '', status: 'done',
    error: index === 1 ? '需要重新连接' : undefined,
    steps: [{ id: `step-${index}`, kind: 'tool', name: 'browser_get_page', label, status: 'done' }],
  })) }
  await nextTick()
  const [first, second] = root.querySelectorAll<HTMLButtonElement>('.is-group-toggle')
  expect(first.textContent).toContain('浏览了网页')
  expect(second.textContent).toContain('浏览了网页')
  first.click()
  await nextTick()
  const error = root.querySelector('.chat-error')!
  const panel = document.getElementById(first.getAttribute('aria-controls')!)!
  expect(panel.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(error.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(panel.textContent).toContain('检查结果')
  expect(panel.textContent).not.toContain('重试操作')
})

it('offers setup actions for saved model configuration errors without changing the conversation', async () => {
  const errors = ['请先在模型设置的 agent 里选择一个模型', '当前平台还没有填写 API Key']
  state.chat.value = { messages: errors.map((error, index) => ({
    id: String(index), role: 'assistant', content: '', status: 'failed', steps: [], error,
  })) }
  await nextTick()
  const [model, key] = thread().querySelectorAll('.setup-notice')
  expect(thread().querySelector('.chat-error, .model-response-hint')).toBeNull()
  expect(model.textContent).toContain('选择模型')
  expect(key.textContent).toContain('API Key')
  model.querySelector('button')!.click()
  key.querySelector<HTMLButtonElement>('.switch-model')!.click()
  expect(openModel).toHaveBeenCalledTimes(2)
  const navigate = vi.fn(), settings = vi.fn()
  window.addEventListener('navigate-tab', navigate, { once: true })
  window.addEventListener('open-model-settings', settings, { once: true })
  key.querySelector<HTMLButtonElement>('.setup-action')!.click()
  expect(navigate.mock.calls[0][0].detail).toBe('settings')
  expect(settings.mock.calls[0][0].detail).toBe('agent')
  expect(state.chat.value.messages.map((row: { error: string }) => row.error)).toEqual(errors)
})

it('keeps API key failures from a provider distinct from missing local configuration', async () => {
  const error = 'HTTP 401: invalid API key'
  state.chat.value = { messages: [{ id: 'refused', role: 'assistant', content: '', status: 'failed', steps: [], error }] }
  await nextTick()
  expect(thread().querySelector('.setup-notice')).toBeNull()
  expect(thread().querySelector('.chat-error')?.textContent).toBe(error)
  expect(thread().querySelector('.model-response-hint')?.textContent).toContain('API Key 无效')
})

describe('对话中的等待提示', () => {
  const indicator = () => root.querySelector('.agent-thinking')
  const settle = async (ms = 250) => {
    await nextTick()
    await vi.advanceTimersByTimeAsync(ms)
    await nextTick()
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    state.id.value = 'loading'
    state.chat.value = { messages: [{
      id: 'reply', role: 'assistant', content: '先查看记录。', status: 'streaming', waiting: true,
      steps: ['读取网页', '运行脚本'].map((label, id) => ({
        id: String(id), kind: 'tool', label, name: 'browser_get_page', status: 'done', atContentLength: 6,
      })),
    }] }
    state.modelRequests.set('reply', 'DeepSeek V4.1 Flash')
  })
  afterEach(() => {
    state.modelRequests.clear()
    pendingWebsiteVerification.clear()
    vi.useRealTimers()
  })

  it('在工具组之后显示一行思考状态，首段正文出现时立即收起，下一轮能再次显示', async () => {
    await settle(100)
    expect(indicator()).toBeNull()
    await settle(100)
    const group = root.querySelector('.is-group-toggle')!
    expect(group.textContent?.trim()).toBe('浏览了网页')
    expect(group.compareDocumentPosition(indicator()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(indicator()?.getAttribute('role')).toBe('status')
    expect(indicator()?.textContent).toBe('正在思考')
    expect(thread().textContent).not.toMatch(/正在调用模型|DeepSeek/)
    const reply = state.chat.value.messages[0]
    reply.waiting = false
    reply.content += '找到结果了'
    await nextTick()
    expect(state.modelRequests.has('reply')).toBe(true)
    expect(indicator()).toBeNull()
    reply.waiting = true
    await settle()
    expect(root.querySelectorAll('.agent-thinking')).toHaveLength(1)
    state.modelRequests.delete('reply')
    await nextTick()
    expect(indicator()).toBeNull()
  })

  it('快速响应与切换会话不会留下延迟出现的状态行', async () => {
    await settle(80)
    state.modelRequests.delete('reply')
    await settle()
    expect(indicator()).toBeNull()
    state.modelRequests.set('reply', 'test-model')
    await settle(90)
    state.id.value = 'other'
    state.chat.value = { messages: [{ id: 'other-reply', role: 'assistant', status: 'streaming', waiting: true, content: '', steps: [] }] }
    await settle()
    expect(indicator()).toBeNull()
  })

  it('验证码、视频、用户确认和工具操作不会同时显示思考提示', async () => {
    const reply = state.chat.value.messages[0]
    pendingWebsiteVerification.add('loading')
    await settle()
    expect(indicator()).toBeNull()
    expect(root.querySelector('[role=status]')?.textContent).toContain('验证码')
    pendingWebsiteVerification.clear()
    reply.awaitingVideo = true
    await settle()
    expect(indicator()).toBeNull()
    expect(root.querySelector('[role=status]')?.textContent).toContain('正在监控视频')
    reply.awaitingVideo = false
    reply.run = { status: 'waiting_user' }
    await settle()
    expect(indicator()).toBeNull()
    reply.run.status = 'running'
    reply.steps[1].status = 'running'
    reply.steps[1].label = '正在读取网页'
    await settle()
    expect(indicator()).toBeNull()
    const group = thread().querySelector('.is-group-toggle')!
    expect(group.querySelector('.is-live')?.textContent).toBe('正在读取网页')
    reply.steps[1].label = reply.steps[1].name
    await nextTick()
    expect(group.querySelector('.is-live')?.textContent).toBe('正在查看网页')
    expect(group.textContent).not.toContain('browser_get_page')
    reply.steps[1].label = '正在打开 https://example.org/page'
    await nextTick()
    expect(group.textContent).not.toContain('https://')
  })

  it.each(['stopped', 'failed', 'done'])('进入 %s 时立即清理思考状态', async status => {
    await settle()
    expect(indicator()).not.toBeNull()
    state.chat.value.messages[0].status = status
    await nextTick()
    expect(indicator()).toBeNull()
    if (status === 'stopped') expect(thread().textContent).toContain('已停止生成')
  })
})

it('shows collapsible reasoning with elapsed time and supports older messages without timing', async () => {
  state.chat.value = { messages: [
    { id: 'earlier', role: 'assistant', content: '答复', status: 'done', steps: [], reasoning: '旧记录' },
    { id: 'short', role: 'assistant', content: '答复', status: 'done', steps: [], reasoning: '简短思考', reasoningDurationMs: 12_500 },
    { id: 'long', role: 'assistant', content: '答复', status: 'done', steps: [], reasoning: '较长思考', reasoningDurationMs: 125_000 },
  ] }
  await nextTick()
  const toggles = [...root.querySelectorAll<HTMLButtonElement>('.reasoning-toggle')]
  expect(toggles.map(item => item.querySelector('span')?.textContent)).toEqual([
    '思考过程', '思考了 12s', '思考了 2 分 5 秒',
  ])
  expect(toggles.every(item => item.getAttribute('aria-expanded') === 'false')).toBe(true)
  const toggle = toggles[2]
  const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
  expect(panel.hasAttribute('inert')).toBe(true)
  toggle.click()
  await nextTick()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(panel.classList.contains('is-open')).toBe(true)
  expect(panel.hasAttribute('inert')).toBe(false)
  toggle.click()
  await nextTick()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(panel.classList.contains('is-open')).toBe(false)
  expect(panel.hasAttribute('inert')).toBe(true)
})

it('folds completed progress above the final reply and keeps saved questions visible', async () => {
  const run = newRun('finished', 1000)
  Object.assign(run.usage, { modelMs: 9050, requests: 3, toolMs: 5177, tools: 3, userWaitMs: 1200,
    videoWaitMs: 173000, inputTokens: 19500, reportedInputTokens: 16550, reportedRequests: 2 })
  transitionRun(run, 'running', 2000)
  const progress = '我先核对资料。'
  const answer = '资料已核对，题目已保存。'
  const step = (id: string, label: string, name = 'browser_get_page') => ({
    id, name, label, status: 'done', atContentLength: progress.length, kind: 'tool',
  })
  const message = {
    id: 'finished', role: 'assistant', status: 'streaming', run, content: `${progress}\n\n${answer}`,
    transcript: [{ role: 'assistant', content: answer }],
    steps: [step('read', '读取资料'), step('check', '核对资料'), {
      ...step('save', '保存题目', 'save_questions'), preview: [{ question: '测试题目' }],
    }],
  }
  state.chat.value = { messages: [message] }
  await nextTick()
  expect(root.querySelector('.task-elapsed')).toBeNull()
  expect(thread().textContent).toContain(progress)

  const live = state.chat.value.messages[0]
  transitionRun(live.run, 'completed', 191_000)
  live.status = 'done'
  live.taskOutcome = 'completed'
  await nextTick()
  const toggle = root.querySelector<HTMLButtonElement>('button.task-elapsed')!
  const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
  expect(toggle.textContent?.trim()).toBe('用时 3分钟 10秒')
  expect(panel.hasAttribute('inert')).toBe(true)
  expect(thread().textContent).not.toContain(progress)
  expect(thread().textContent).not.toContain('模型请求')
  expect(thread().textContent).toContain(answer)
  expect(root.querySelector('.write-head')).not.toBeNull()

  toggle.click()
  await nextTick()
  expect(panel.hasAttribute('inert')).toBe(false)
  expect(panel.textContent).toContain(progress)
  expect(panel.textContent).toContain('模型请求 3 次，9.1 秒')
  expect(panel.textContent).toContain('工具执行 3 次，5.2 秒')
  expect(panel.textContent).toContain('等待确认 1.2 秒')
  expect(panel.textContent).toContain('等待视频 2 分 53 秒')
  expect(panel.textContent).toContain('2/3 次请求返回输入用量，合计 16,550 token')
  expect(panel.textContent).not.toContain('19,500')
  expect(panel.textContent).toContain('浏览了网页')
  expect(panel.textContent).not.toContain(answer)
  toggle.click()
  await nextTick()
  expect(panel.hasAttribute('inert')).toBe(true)
  expect(thread().textContent).toContain(answer)
})

it('prepares a mouse disclosure while keeping the process inert until the click', async () => {
  state.chat.value = { messages: [{
    id: 'prepared', role: 'assistant', status: 'done', content: '完成', reasoning: '过程记录',
    run: { status: 'completed', startedAt: 1000, updatedAt: 2000 }, steps: [],
  }] }
  await nextTick()
  const button = thread().querySelector<HTMLButtonElement>('button.task-elapsed')!
  const panel = document.getElementById(button.getAttribute('aria-controls')!)!
  for (const pointerType of ['touch', 'mouse']) {
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType, button: 0, bubbles: true }))
    await nextTick()
    expect(panel.textContent?.includes('过程记录')).toBe(pointerType === 'mouse')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hasAttribute('inert')).toBe(true)
    document.dispatchEvent(new PointerEvent('pointerup', { pointerType }))
  }
  const reasoning = panel.querySelector('.assistant-reasoning')
  button.click()
  await nextTick()
  expect(panel.hasAttribute('inert')).toBe(false)
  expect(panel.querySelector('.assistant-reasoning')).toBe(reasoning)
})

it('does not follow expanding panels and only resumes at the bottom after a reversal', async () => {
  state.chat.value = { messages: [{
    id: 'motion', role: 'assistant', status: 'done', content: '完成', reasoning: '过程记录', steps: [],
  }] }
  await nextTick()
  const pane = thread()
  let height = 600
  Object.defineProperties(pane, {
    scrollHeight: { get: () => height }, clientHeight: { value: 400 }, scrollTop: { value: 200, writable: true },
  })
  const toggle = pane.querySelector<HTMLButtonElement>('.reasoning-toggle')!
  const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
  const opening = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>()
  panel.getAnimations = vi.fn()
    .mockReturnValueOnce([{ finished: opening.promise }])
    .mockReturnValueOnce([{ finished: closing.promise }])
  const resize = (size: number) => {
    height = size
    pane.dispatchEvent(new Event('scroll'))
    return pinned
  }
  toggle.click()
  await nextTick()
  document.dispatchEvent(new Event('selectionchange'))
  expect(resize(720)).toBe(false)
  expect(pane.scrollTop).toBe(200)
  toggle.click()
  await nextTick()
  opening.reject(new DOMException('Reversed', 'AbortError'))
  expect(resize(600)).toBe(true)
  await Promise.allSettled([opening.promise])
  expect(resize(680)).toBe(false)
  resize(600)
  closing.resolve()
  await Promise.allSettled([closing.promise])
  expect(resize(650)).toBe(true)
})

it('keeps a single failure compact, with expandable details and a single resume action', async () => {
  state.chat.value = { messages: [
    { id: 'u1', role: 'user', content: '生成一张小猫图片', steps: [] },
    {
      id: 'a1', role: 'assistant', status: 'done', taskOutcome: 'blocked', content: '生图请求未成功（HTTP 524）。',
      steps: [{ id: 's1', name: 'generate_image', kind: 'tool', status: 'failed', label: '图片生成失败', detail: '服务响应超时' }],
      run: { ...newRun('a1', 1), status: 'blocked', goalMessageId: 'u1' },
    },
  ] }
  await nextTick()
  const card = root.querySelector<HTMLElement>('.is-failure-card')!
  expect(card.textContent).toContain('HTTP 524')
  expect(card.querySelector('.chat-stopped')).toBeNull()
  card.querySelector<HTMLButtonElement>('button.activity-line')!.click()
  await nextTick()
  expect(card.querySelector('.activity-detail')?.textContent).toContain('服务响应超时')
  card.querySelector<HTMLButtonElement>('.resume-task')!.click()
  expect(resume).toHaveBeenCalledWith('a1')
  state.chat.value.messages.push({ id: 'u2', role: 'user', content: '换个问题', steps: [] })
  await nextTick()
  expect(root.querySelector('.resume-task')).toBeNull()
})

it('preserves the full reply layout and counts only pending tasks when blocked', async () => {
  state.chat.value = { messages: [{
    id: 'a2', role: 'assistant', status: 'done', taskOutcome: 'blocked', content: '有两张图片未生成。',
    steps: [{ id: 's1', name: 'generate_image', kind: 'tool', status: 'failed', label: '图片生成失败' }],
    todos: ['done', 'cancelled', 'pending', 'pending'].map((status, i) => ({ id: String(i), text: '任务', status })),
  }] }
  await nextTick()
  expect(root.querySelector('.is-failure-card')).toBeNull()
  expect(root.querySelector('.task-footer')?.textContent).toContain('还有 2 项未完成')
})

it('only uses recorded timing and preserves unmarked historical replies', async () => {
  const olderRun = { ...newRun('older', 1000), startedAt: undefined }
  transitionRun(olderRun, 'running', 1200)
  transitionRun(olderRun, 'completed', 5400)
  const blockedRun = newRun('blocked', 1000)
  transitionRun(blockedRun, 'running', 1200)
  transitionRun(blockedRun, 'blocked', 5400)
  state.chat.value = { messages: [
    { id: 'older', role: 'assistant', content: '历史答复', status: 'done', run: olderRun, steps: [] },
    { id: 'blocked', role: 'assistant', content: '等待帮助', status: 'done', run: blockedRun, steps: [], taskOutcome: 'blocked' },
  ] }
  await nextTick()
  expect([...root.querySelectorAll('.task-elapsed')].map(label => label.textContent)).toEqual(['用时 4秒'])
  expect(root.querySelector('button.task-elapsed')).toBeNull()
  expect(root.querySelector('.task-breakdown')).toBeNull()
  expect(thread().textContent).toContain('历史答复')
  expect(thread().textContent).toContain('等待帮助')
})

describe('对话练习卡片', () => {
  const quiz = (id: string) => ({
    id, name: 'present_quiz', kind: 'tool', status: 'done', startedAt: 1,
    title: '推理练习', label: '出示了「推理练习」2 道可点选练习',
    preview: [1, 2].map(question_id => ({ question_id, question: '题目' + question_id, question_type: '多选题', answer: 'AB' })),
  })
  const card = () => root.querySelector<HTMLButtonElement>('button.quiz-entry')!

  it('练习标题只显示一次，整张卡片能切换对应的练习', async () => {
    state.chat.value = { messages: [{ id: 'quizzes', role: 'assistant', content: '', status: 'done', steps: [quiz('first')] }] }
    await nextTick()
    expect(thread().textContent?.match(/推理练习/g)).toHaveLength(1)
    expect(card().textContent).toContain('2 道多选题')
    expect(card().getAttribute('aria-expanded')).toBe('false')
    card().querySelector<HTMLElement>('.quiz-entry-title')!.click()
    expect(toggleQuiz).toHaveBeenCalledWith('quizzes', 'first')
    state.chat.value.openStep = 'first'
    await nextTick()
    expect(card().getAttribute('aria-expanded')).toBe('true')
    card().click()
    expect(toggleQuiz).toHaveBeenCalledTimes(2)
  })

  it('同一条回复中的练习各自统计进度，混合题型仅显示总数', async () => {
    const second = quiz('second')
    second.preview[1].question_type = '单选'
    state.chat.value = { messages: [{ id: 'multi', role: 'assistant', content: '', status: 'done', steps: [quiz('first'), second],
      quizAttempts: [{ stepId: 'first', uid: 'q-1' }, { stepId: 'second', uid: 'q-1', kind: 'note' }] }] }
    await nextTick()
    const stats = () => Array.from(root.querySelectorAll('.quiz-entry-meta'), row => row.textContent)
    expect(stats()).toEqual(['2 道多选题 · 已答 1 题', '共 2 题'])
    state.chat.value.messages[0].quizAttempts.push({ stepId: 'first', uid: 'q-2' })
    await nextTick()
    expect(stats()).toEqual(['2 道多选题 · 已完成', '共 2 题'])
  })

  it('题库、作业和正文练习各自打开原来的面板', async () => {
    state.chat.value = {
      messages: [
        { id: 'browse', role: 'assistant', status: 'done', content: '', steps: [{ ...quiz('paper'), name: 'list_campus_questions', label: '查看了试卷' }] },
        { id: 'reply-hw', role: 'assistant', status: 'done', content: '', steps: [] },
        { id: 'reply-md', role: 'assistant', status: 'done', content: '', steps: [], markdownCards: [{ uid: 'md1' }] },
      ],
      homework: [{ assignmentId: 'work', messageId: 'reply-hw', title: '单元作业', total: 5 }],
    }
    await nextTick()
    const buttons = root.querySelectorAll<HTMLButtonElement>('button.quiz-entry')
    expect(Array.from(buttons, button => button.querySelector('.quiz-entry-meta')?.textContent)).toEqual(['题库 · 2 题', '共 5 题', '共 1 题'])
    buttons.forEach(button => button.click())
    expect(toggleQuiz).toHaveBeenCalledWith('browse', 'paper')
    expect(toggleQuiz).toHaveBeenCalledWith('reply-md', 'reply-md-md')
    expect(openHomework).toHaveBeenCalledWith('work')
  })

  it('未生成题目时保留原来步骤的反馈', async () => {
    const step = { ...quiz('bad'), preview: [], label: '没有可显示的题目' }
    state.chat.value = { messages: [{ id: 'empty', role: 'assistant', content: '', status: 'done', steps: [step] }] }
    await nextTick()
    expect(card()).toBeNull()
    expect(thread().textContent).toContain(step.label)
  })
})

it('shows concise cards for both saved and newly linked quiz answers', async () => {
  const attempt = {
    stepId: 'practice', uid: 'q-1', index: 1, total: 10, question: '下列哪一项正确？',
    options: 'A. 选项一\nB. 选项二', selected: 'A. 选项一', answer: 'B. 选项二', correct: false,
  }
  const target = { messageId: 'questions', stepId: attempt.stepId, uid: attempt.uid }
  const content = formatQuizAttempt(attempt)
  state.chat.value = { messages: [
    { id: 'questions', role: 'assistant', content: '', status: 'done', steps: [], quizAttempts: [attempt] },
    { id: 'old-review', role: 'user', content, status: 'done', steps: [] },
    { id: 'new-review', role: 'user', content, status: 'done', steps: [], quizAttemptRef: target },
  ] }
  await nextTick()
  const cards = root.querySelectorAll<HTMLButtonElement>('button.quiz-review')
  expect(cards).toHaveLength(2)
  for (const card of cards) {
    expect(card.textContent).toContain('回答错误')
    expect(card.textContent).toContain('参考答案')
    expect(card.textContent).not.toContain('请针对我这一题')
    expect(card.textContent).not.toContain('返回题目')
    card.querySelector<HTMLElement>('.quiz-review-question')!.click()
    expect(openReview).toHaveBeenLastCalledWith(target, attempt)
  }
  expect(openReview).toHaveBeenCalledTimes(2)
})

it('文字引用以卡片展示，查看原文保留段落且不解析 HTML，纯引用不显示空气泡', async () => {
  const original = '第一行\n\n<img src="example"> 第二行'
  state.chat.value = { messages: [
    { id: 'quote', role: 'user', content: '', status: 'done', steps: [], quotes: [original, '短引用'] },
  ] }
  await nextTick()
  const cards = root.querySelectorAll<HTMLElement>('.user-turn .quote-card')
  expect(cards).toHaveLength(2)
  expect(root.querySelector('.user-bubble, .quote-card img, .quote-card .attachment-corner-remove')).toBeNull()
  const button = cards[0].querySelector<HTMLButtonElement>('[aria-label="查看引用原文"]')!
  button.click()
  await nextTick()
  expect(document.querySelector('.quote-preview blockquote')?.textContent).toBe(original)
  expect(document.querySelector('.quote-preview img')).toBeNull()
  expect(button.getAttribute('aria-expanded')).toBe('true')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(document.querySelector('.quote-preview')).toBeNull()
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(button)
})

it('renders an option quote without a text bubble and opens its source question', async () => {
  const quote = {
    messageId: 'questions', stepId: 'practice', uid: 'q-1', key: 'B', text: '选项正文', question: '原题题干',
  }
  state.chat.value = { messages: [
    { id: 'quoted-option', role: 'user', content: '', status: 'done', steps: [], quizOptionQuotes: [quote] },
  ] }
  await nextTick()
  expect(root.querySelector('.user-bubble')).toBeNull()
  const reference = root.querySelector<HTMLButtonElement>('.quote-card-main')!
  expect(reference.textContent).toContain('选项 B')
  reference.click()
  expect(openReview).toHaveBeenCalledExactlyOnceWith(quote, quote)
})
