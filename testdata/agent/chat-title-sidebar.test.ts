// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import AgentChatSidebar from '../../src/views/agentChat/AgentChatSidebar.vue'

const api = vi.hoisted(() => ({ rename: vi.fn(), select: vi.fn(), summarize: vi.fn() }))
vi.mock('../../src/services/agent/chatStore', () => ({
  renameChat: api.rename, titleRequests: new Map(), sessionIsStreaming: () => false,
}))
vi.mock('../../src/services/agent/chatTitleGeneration', () => ({ summarizeChatTitle: api.summarize }))
vi.mock('../../src/services/agent/chat', async () => {
  const { ref } = await import('vue')
  return {
    activeChatId: ref('0'), chatListCollapsed: ref(false), newChatSelected: ref(false),
    selectChat: api.select, removeChat: vi.fn(),
    chatSessions: ref(['复习材料', '复习材料', '独立话题'].map((title, i) => ({
      id: String(i), title, createdAt: new Date(2026, 1, 8, 14, 50, i + 1).getTime(),
      messages: [{ role: 'user', content: '整理资料' }],
    }))),
  }
})

let app: App
let root: HTMLElement
const second = () => root.querySelectorAll<HTMLElement>('.chat-item:not(.new-chat)')[1]
async function choose(label: string) {
  second().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await nextTick()
  const items = document.querySelectorAll<HTMLElement>('[role=menu]:not(.context-menu-pop-leave-active) [role=menuitem]')
  const item = Array.from(items).find(el => el.textContent?.trim() === label)
  expect(item).toBeTruthy()
  item!.click()
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  root = document.createElement('div')
  document.body.append(root)
  app = createApp(AgentChatSidebar)
  app.mount(root)
})
afterEach(() => { app.unmount(); root.remove(); vi.unstubAllGlobals() })

it('同名和不同名会话的列表及悬停提示只显示标题，不自动概括历史', () => {
  const rows = Array.from(root.querySelectorAll<HTMLElement>('.chat-item-main'))
  expect(rows.map(row => row.textContent?.trim())).toEqual(['复习材料', '复习材料', '独立话题'])
  expect(rows.map(row => row.title)).toEqual(['复习材料', '复习材料', '独立话题'])
  expect(api.summarize).not.toHaveBeenCalled()
})

it('右键概括指向选中的行，不切换当前对话', async () => {
  await choose('重新概括标题')
  expect(api.summarize).toHaveBeenCalledWith('1')
  expect(api.select).not.toHaveBeenCalled()
})

it.each(['Enter', 'Escape'])('标题编辑尊重输入法，%s 保存或取消', async key => {
  await choose('重命名')
  const input = second().querySelector('input')!
  expect(document.activeElement).toBe(input)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
  expect(api.rename).not.toHaveBeenCalled()
  input.value = '新标题'
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key }))
  await nextTick()
  if (key === 'Enter') expect(api.rename).toHaveBeenCalledWith('1', '新标题')
  else expect(api.rename).not.toHaveBeenCalled()
  expect(second().querySelector('input')).toBeNull()
  expect(api.select).not.toHaveBeenCalled()
})
