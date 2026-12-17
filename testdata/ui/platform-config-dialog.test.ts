// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import PlatformConfigDialog from '../../src/views/settings/ModelSettings/PlatformConfigDialog.vue'
import ModelConfigDialog from '../../src/views/settings/ModelSettings/ModelConfigDialog.vue'
import type { AIPlatform } from '../../src/services/model/config'

let app: App
const root = document.createElement('div')

function mountDialog(platform?: AIPlatform) {
  const save = vi.fn(), close = vi.fn()
  document.body.appendChild(root)
  app = createApp({ render: () => h(PlatformConfigDialog, { show: true, platform, onSave: save, onClose: close }) })
  app.mount(root)
  const confirm = root.querySelector<HTMLButtonElement>('.model-config-footer .btn-confirm')!
  return { save, close, confirm }
}

afterEach(() => {
  app.unmount()
  root.remove()
})

it('填写平台名称和地址后可从底部添加平台，图标和协议随表单提交', async () => {
  const { save, confirm } = mountDialog()
  expect(confirm.textContent).toBe('添加')
  expect(confirm.disabled).toBe(true)
  for (const [type, value] of [['text', '示例'], ['url', 'https://example.org/v1']]) {
    const input = root.querySelector<HTMLInputElement>(`input[type="${type}"]`)!
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  const trigger = root.querySelector<HTMLButtonElement>('[aria-label="选择平台图标"]')!
  expect(trigger.labels?.[0].textContent).toBe('平台图标')
  expect(root.querySelector<HTMLInputElement>('input[type="text"]')!.labels?.[0].textContent).toBe('平台名称')
  trigger.click()
  await nextTick()
  const icon = [...document.querySelectorAll<HTMLElement>('.emoji-option')]
    .find(item => item.textContent?.trim() === '🤖')!
  icon.click()
  root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click()
  await nextTick()
  const responses = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .find(item => item.textContent?.includes('/responses'))!
  responses.click()
  await nextTick()
  expect(confirm.disabled).toBe(false)
  confirm.click()
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: '示例', baseUrl: 'https://example.org/v1', apiProtocol: 'openai-response', icon: '🤖', models: [],
  }))
})

const platform: AIPlatform = {
  id: 'fixture', name: '示例', displayName: '示例', baseUrl: 'https://example.org/v1',
  enabled: true, apiKey: 'fixture', models: [],
}

it('取消编辑只关闭窗口', () => {
  const { save, close } = mountDialog(platform)
  root.querySelector<HTMLButtonElement>('.account-dialog-cancel')!.click()
  expect(close).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})

it('保存时不会覆盖未改动的密钥和模型', () => {
  const { save, confirm } = mountDialog(platform)
  expect(confirm.textContent).toBe('保存')
  confirm.click()
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0][0]).not.toHaveProperty('apiKey')
  expect(save.mock.calls[0][0]).not.toHaveProperty('models')
})

it.each(['平台', '模型'])('添加%s时右上角关闭按钮只关闭窗口，不提交表单', kind => {
  const onClose = vi.fn(), onSave = vi.fn()
  document.body.appendChild(root)
  const props = { show: true, onClose, onSave }
  app = createApp({ render: () => kind === '平台' ? h(PlatformConfigDialog, props) : h(ModelConfigDialog, props) })
  app.mount(root)
  const header = root.querySelector('.dialog-header')!
  expect(header.querySelector('h3')!.textContent).toBe('添加' + kind)
  const close = header.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!
  expect(close.type).toBe('button')
  close.click()
  expect(onClose).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
})
