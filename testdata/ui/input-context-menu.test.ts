// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import InputContextMenu from '../../src/components/ui/InputContextMenu.vue'

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ readText: vi.fn(), writeText: vi.fn() }))

let app: App
let root: HTMLDivElement
let field: HTMLInputElement
const actions = () => [...document.querySelectorAll<HTMLElement>(
  '.global-input-context-menu:not(.context-menu-pop-leave-active) [role=menuitem]',
)]
const action = (label: string) => actions().find(item => item.textContent === label)!
const open = async (target: Element) => {
  const event = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  await nextTick()
  return event
}

beforeEach(() => {
  vi.resetAllMocks()
  root = document.createElement('div')
  document.body.append(root)
  app = createApp(InputContextMenu)
  app.mount(root)
  field = document.createElement('input')
  field.value = '前文本后'
  root.append(field)
  field.setSelectionRange(1, 3)
})

afterEach(() => {
  app.unmount()
  root.remove()
  document.querySelectorAll('.global-input-context-menu').forEach(menu => menu.remove())
})

it('重命名输入框只打开编辑菜单，点击时保留焦点，按原选区剪切并通知表单', async () => {
  const rowMenu = vi.fn(), input = vi.fn(), change = vi.fn()
  root.addEventListener('contextmenu', rowMenu)
  field.addEventListener('input', input)
  field.addEventListener('change', change)
  expect((await open(field)).defaultPrevented).toBe(true)
  expect(rowMenu).not.toHaveBeenCalled()
  expect(actions().map(item => item.textContent)).toEqual(['剪切', '复制', '粘贴', '全选'])
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  action('剪切').dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  action('剪切').click()
  await nextTick()
  expect(writeText).toHaveBeenCalledWith('文本')
  expect(field.value).toBe('前后')
  expect(field.selectionStart).toBe(1)
  expect(input).toHaveBeenCalledOnce()
  expect(change).toHaveBeenCalledOnce()
  expect(actions()).toHaveLength(0)
})

it('只读输入框可复制和全选，禁止剪切、粘贴', async () => {
  field.readOnly = true
  await open(field)
  for (const label of ['剪切', '粘贴']) {
    expect(action(label).getAttribute('aria-disabled')).toBe('true')
    action(label).click()
  }
  expect(readText).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  action('复制').click()
  await nextTick()
  expect(writeText).toHaveBeenCalledWith('文本')
  await open(field)
  action('全选').click()
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length])
})

it('连续右键时把粘贴发送给最新的文本框，Escape 可以关闭', async () => {
  const other = document.createElement('textarea')
  other.value = '新输入'
  root.append(other)
  other.setSelectionRange(1, 3)
  vi.mocked(readText).mockResolvedValue('内容')
  await open(field)
  await open(other)
  action('粘贴').click()
  await nextTick()
  expect(field.value).toBe('前文本后')
  expect(other.value).toBe('新内容')
  await open(other)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(actions()).toHaveLength(0)
})

it('剪贴板写入失败或读取期间内容改变时不覆盖输入', async () => {
  vi.mocked(writeText).mockRejectedValueOnce(new Error('clipboard unavailable'))
  await open(field)
  action('剪切').click()
  await nextTick()
  expect(field.value).toBe('前文本后')
  vi.mocked(readText).mockResolvedValueOnce('')
  await open(field)
  action('粘贴').click()
  await nextTick()
  expect(field.value).toBe('前文本后')
  vi.mocked(readText).mockResolvedValueOnce('旧剪贴板')
  await open(field)
  action('粘贴').click()
  field.value = '用户的新输入'
  await nextTick()
  expect(field.value).toBe('用户的新输入')
})

it('不接管禁用输入框或拥有自定义菜单的聊天编辑器', async () => {
  field.disabled = true
  await open(field)
  const composer = document.createElement('div')
  composer.contentEditable = 'true'
  root.append(composer)
  const custom = vi.fn()
  composer.addEventListener('contextmenu', custom)
  await open(composer)
  expect(custom).toHaveBeenCalledOnce()
  expect(actions()).toHaveLength(0)
})
