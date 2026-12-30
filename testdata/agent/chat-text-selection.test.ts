// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { readThreadSelection } from '../../src/utils/ui/threadSelection'
import { formatQuizAttempt } from '../../src/services/agent/quizAttemptText'
import { newRun, transitionRun } from '../../src/services/agent/core/run'

const state = vi.hoisted(() => ({} as Record<string, any>))
const clipboard = vi.hoisted(() => vi.fn())
const openReview = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: clipboard }))
vi.mock('../../src/services/agent/chat', async () => {
  const { reactive, ref } = await import('vue')
  state.chat = ref({ messages: [{ id: 'reply', role: 'assistant', content: 'First paragraph', status: 'done', steps: [] }] })
  state.id = ref('one')
  state.modelRequests = reactive(new Map())
  return { activeChat: state.chat, activeChatId: state.id, activeModelRequests: state.modelRequests, parseMessageParts: () => [], isFileAttachment: () => false, isImageAttachment: () => false }
})
vi.mock('../../src/views/agentChat/useAgentChatPanes', async () => ({
  openedWriteStepId: (await import('vue')).ref(null), fallbackQuizCards: () => [], isQuizOpen: () => false, openWrite: vi.fn(), toggleQuiz: vi.fn(),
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
    showFeatureCards: false, fileManagerLabel: '文件', onQuote: quote, onAsk: ask, onOpenModel: openModel,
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
  expect(group.textContent).toContain('2 次调用')
  expect(group.getAttribute('aria-expanded')).toBe('false')
  expect(thread().textContent).not.toContain('读取网页')
  expect(thread().textContent).toContain('确认结果')
  expect(root.querySelector('.assistant-text')).not.toBeNull()

  group.click()
  await nextTick()
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(thread().textContent).toContain('读取网页')
  expect(Array.from(root.querySelectorAll('.is-group-child .activity-text'), label => label.getAttribute('title')))
    .toEqual(['正在搜索 example', '读取网页'])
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
  expect(group.textContent).toContain('2 次调用 · 1 次失败')
  expect(root.querySelectorAll('.chat-turn')).toHaveLength(1)
  expect(root.querySelector('.activity-detail')).toBeNull()
  group.click()
  await nextTick()
  expect(thread().textContent).toContain('读取网页')
  expect(thread().textContent).toContain('按钮不可用')
  const panel = document.getElementById(group.getAttribute('aria-controls')!)!
  expect(panel.querySelectorAll('.activity-entry')).toHaveLength(2)
  expect(root.querySelectorAll('.chat-turn')).toHaveLength(1)

  state.chat.value.messages.push(receipt('third-tool', '运行脚本', 'running'))
  await nextTick()
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(group.textContent).toContain('正在执行工具')
  expect(group.textContent).toContain('3 次调用')
  expect(thread().textContent).toContain('运行脚本')
  expect(panel.querySelectorAll('.activity-entry')).toHaveLength(3)
  expect(thread().textContent).not.toContain('正在调用模型')

  state.chat.value.messages.push(
    { id: 'user', role: 'user', content: '继续', status: 'done', steps: [] },
    receipt('fourth-tool', '再次读取'),
  )
  group.click()
  await nextTick()
  expect(group.textContent).toContain('3 次调用')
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
  expect(first.textContent).toContain('2 次调用')
  expect(second.textContent).toContain('2 次调用')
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

it('shows only the active model request after collapsed tool calls', async () => {
  state.chat.value = { messages: [{
    id: 'reply', role: 'assistant', content: '', status: 'streaming', waiting: true,
    steps: ['读取网页', '运行脚本'].map((label, id) => ({ id: String(id), kind: 'tool', label, name: 'browser_get_page', status: 'done' })),
  }] }
  state.modelRequests.set('reply', 'DeepSeek V4.1 Flash')
  await nextTick()
  expect(root.querySelector('.is-group-toggle')?.textContent).toContain('2 次调用')
  expect(root.querySelector('[role=status]')?.textContent).toContain('正在调用模型 · DeepSeek V4.1 Flash')
  state.modelRequests.delete('reply')
  await nextTick()
  expect(root.querySelector('[role=status]')).toBeNull()
  state.modelRequests.set('reply', 'DeepSeek V4.1 Flash')
  state.chat.value.messages[0].status = 'stopped'
  await nextTick()
  expect(thread().textContent).not.toContain('正在调用模型')
  expect(thread().textContent).toContain('已停止生成')
  state.modelRequests.clear()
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
  expect(panel.textContent).toContain('2 次调用')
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

it('renders an option quote without a text bubble and opens its source question', async () => {
  const quote = {
    messageId: 'questions', stepId: 'practice', uid: 'q-1', key: 'B', text: '选项正文', question: '原题题干',
  }
  state.chat.value = { messages: [
    { id: 'quoted-option', role: 'user', content: '', status: 'done', steps: [], quizOptionQuotes: [quote] },
  ] }
  await nextTick()
  expect(root.querySelector('.user-bubble')).toBeNull()
  const reference = root.querySelector<HTMLButtonElement>('.quiz-option-reference-main')!
  expect(reference.textContent).toContain('选项 B')
  reference.click()
  expect(openReview).toHaveBeenCalledExactlyOnceWith(quote, quote)
})
