// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
const state = vi.hoisted(() => ({ prompt: '', commit: vi.fn() }))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: {
  ready: Promise.resolve(), get: () => state.prompt, commit: state.commit,
} }))
import CustomPromptDialog from '../../src/views/home/CustomPromptDialog.vue'
import HomeServerCard from '../../src/views/home/HomeServerCard.vue'
let app: App, root: HTMLElement
const close = vi.fn()
const flush = async () => { await vi.dynamicImportSettled(); await nextTick() }
const mount = async () => {
  app = createApp({ render: () => h(CustomPromptDialog, { onClose: close }) }); app.mount(root); await flush()
}
const button = (name: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === name)!
const edit = async (text: string) => {
  const field = document.querySelector('textarea')!; field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })); await flush()
}
const submit = async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush() }
beforeEach(async () => {
  vi.clearAllMocks(); state.prompt = '已保存的要求'
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  state.commit.mockImplementation(async mutate => { const saved = { questionCustomPrompt: state.prompt }; mutate(saved); state.prompt = saved.questionCustomPrompt })
  root = document.createElement('div'); document.body.append(root); await mount()
})
afterEach(() => { app.unmount(); root.remove() })
it('edits a draft, saves it, reopens it and clears the saved instructions', async () => {
  expect(document.querySelector('textarea')?.value).toBe('已保存的要求')
  await edit('  使用新的解题约定  ')
  expect(state.prompt).toBe('已保存的要求')
  await submit()
  expect(state.prompt).toBe('使用新的解题约定'); expect(close).toHaveBeenCalledOnce()
  app.unmount(); await mount()
  expect(document.querySelector('textarea')?.value).toBe('使用新的解题约定')
  button('清空').click(); await flush(); await submit()
  expect(state.prompt).toBe('')
})
it('cancels without changing saved instructions', async () => {
  await edit('不要保存'); button('取消').click(); await flush()
  expect(state.commit).not.toHaveBeenCalled(); expect(state.prompt).toBe('已保存的要求'); expect(close).toHaveBeenCalledOnce()
})
it('keeps the draft open after storage failure and allows retry', async () => {
  state.commit.mockRejectedValueOnce(new Error('locked'))
  await edit('重试后保存'); await submit()
  expect(close).not.toHaveBeenCalled(); expect(document.querySelector('[role="alert"]')?.textContent).toContain('保存失败')
  expect(document.querySelector('textarea')?.value).toBe('重试后保存')
  await submit(); expect(state.prompt).toBe('重试后保存'); expect(close).toHaveBeenCalledOnce()
})
it('opens the prompt editor from the server toolbar with an enabled indicator', async () => {
  app.unmount()
  const open = vi.fn()
  app = createApp({ render: () => h(HomeServerCard, { serverRunning: false, serverUrl: '', isToggling: false, networkOpen: false, customPromptActive: true, onOpenPrompt: open }) })
  app.mount(root); await flush()
  const icon = root.querySelector<HTMLButtonElement>('[aria-label="自定义提示词"]')!
  expect(icon.classList.contains('active')).toBe(true); icon.click()
  expect(open).toHaveBeenCalledOnce()
})
