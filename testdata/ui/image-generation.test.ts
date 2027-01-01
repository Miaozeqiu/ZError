// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { AgentChatAttachment } from '../../src/services/agent/chatTypes'
import { modelConfigManager } from '../../src/services/model/config'
import { authToken } from '../../src/services/app/auth'
import { createZEDefaultPlatform, ZE_IMAGE_ENDPOINT } from '../../src/services/model/builtinPlatforms'
import ModelSettings from '../../src/views/settings/ModelSettings.vue'
import AgentGeneratedImage from '../../src/views/agentChat/AgentGeneratedImage.vue'

const mocks = vi.hoisted(() => ({ save: vi.fn(), write: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: mocks.write }))
vi.mock('../../src/services/model/config', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/model/config')>(),
  fetchRemoteModelsCatalog: async () => ({ modelIconMappings: [] }),
}))

let app: App
let root: HTMLDivElement
beforeEach(() => {
  vi.resetAllMocks()
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(async () => {
  app?.unmount()
  root.remove()
  authToken.value = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await nextTick()
})

async function mountSettings(loggedIn = true) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  await modelConfigManager.ready
  const sync = vi.spyOn(modelConfigManager, 'syncRemotePlatforms').mockResolvedValue()
  authToken.value = loggedIn ? 'local-fixture' : ''
  const platform = createZEDefaultPlatform()
  platform.isRemote = true
  platform.imageModels = ['a', 'b'].map(modelId => ({
    id: 'ze-default_' + modelId, modelId, displayName: 'Image ' + modelId, apiProtocol: 'openai-images',
    endpoint: ZE_IMAGE_ENDPOINT, category: 'image', questionCallsPerImage: modelId === 'a' ? 31.25 : undefined,
  }))
  const settings = modelConfigManager.getSettings()
  settings.platforms = [platform, { ...platform, id: 'other', name: 'other', imageModels: [] }]
  settings.selectedAgentModel = platform.models[0].id
  settings.selectedImageModel = 'ze-default_a'
  app = createApp(ModelSettings)
  app.mount(root)
  await nextTick()
  expect(sync).toHaveBeenCalledOnce()
  return settings
}

const category = (id: string) => root.querySelector<HTMLInputElement>(`.model-category-switch input[value="${id}"]`)
const rows = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.model-list .model-item'))

it('生图与答题、总结、Agent 共用内置模型列表，按张显示已知费用，单选默认值不改变对话模型', async () => {
  const settings = await mountSettings()
  const agentId = settings.selectedAgentModel
  expect(root.querySelector('.image-model-setting, #default-image-model')).toBeNull()
  expect(root.querySelector('.model-category-switch')?.textContent).toBe('答题总结Agent生图')
  expect(rows().some(row => row.textContent?.includes('Image a'))).toBe(false)
  category('image')!.click()
  await nextTick()
  expect(rows()).toHaveLength(2)
  expect(rows()[0].getAttribute('aria-pressed')).toBe('true')
  expect(rows()[0].textContent).toContain('31.25 次题库额度 / 张')
  expect(rows()[1].querySelector('.model-image-price')).toBeNull()
  expect(root.querySelector('.model-more-button')).toBeNull()
  rows()[1].click()
  await vi.waitFor(() => expect(settings.selectedImageModel).toBe('ze-default_b'))
  expect(root.querySelector('.model-item.active')?.textContent).toContain('Image b')
  expect(settings.selectedAgentModel).toBe(agentId)
  rows()[1].click()
  category('agent')!.click()
  await nextTick()
  expect(settings.selectedImageModel).toBe('ze-default_b')
  expect(rows().some(row => row.textContent?.includes('Image b'))).toBe(false)
  expect(root.querySelector('.model-item.active')?.getAttribute('data-model-id')).toBe(agentId)
})

it('切换平台或移除远程生图目录后，自动回到答题列表', async () => {
  const settings = await mountSettings()
  category('image')!.click()
  await nextTick()
  const platforms = root.querySelectorAll<HTMLElement>('.platform-item')
  platforms[1].click()
  await nextTick()
  expect(category('image')).toBeNull()
  expect(category('answer')?.checked).toBe(true)
  platforms[0].click()
  await nextTick()
  category('image')!.click()
  await nextTick()
  settings.platforms[0].imageModels = []
  await nextTick()
  expect(category('image')).toBeNull()
  expect(category('answer')?.checked).toBe(true)
  expect(rows().length).toBeGreaterThan(0)
})

it('未登录可查看生图型号和费用，不能更改默认值', async () => {
  const settings = await mountSettings(false)
  category('image')!.click()
  await nextTick()
  expect(rows()[0].textContent).toContain('31.25')
  expect(rows()[1].disabled).toBe(true)
  rows()[1].click()
  await nextTick()
  expect(settings.selectedImageModel).toBe('ze-default_a')
  settings.platforms[0].imageModels = []
  await nextTick()
  expect(rows()).toHaveLength(settings.platforms[0].models.length)
})

it('保存生图型号失败时保留原选择，支持重试', async () => {
  const settings = await mountSettings()
  category('image')!.click()
  await nextTick()
  vi.spyOn(modelConfigManager, 'commit').mockRejectedValueOnce(new Error('unavailable'))
  rows()[1].click()
  await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain('未能保存'))
  expect(settings.selectedImageModel).toBe('ze-default_a')
  rows()[1].click()
  await vi.waitFor(() => expect(settings.selectedImageModel).toBe('ze-default_b'))
  expect(root.querySelector('[role=alert]')).toBeNull()
})

it('支持预览，取消保存不落盘，另存为保留原始字节', async () => {
  const onPreview = vi.fn()
  const image: AgentChatAttachment = {
    kind: 'image', imageUrl: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png', filePath: 'image:test',
    fileName: 'test.png', generatedBy: { modelId: 'artist', displayName: 'Artist', toolCallId: 'call', questionCalls: 12.5 },
  }
  app = createApp({ render: () => h(AgentGeneratedImage, { image, onPreview }) })
  app.mount(root)
  root.querySelector<HTMLButtonElement>('.preview')!.click()
  expect(onPreview).toHaveBeenCalledOnce()
  expect(root.querySelector('img')?.src).toBe(image.imageUrl)
  expect(root.textContent).toContain('Artist · 12.5 次题库额度')
  mocks.save.mockResolvedValueOnce(null).mockResolvedValueOnce('chosen.png')
  const button = root.querySelector<HTMLButtonElement>('.save')!
  button.click()
  await nextTick()
  await vi.waitFor(() => expect(button.disabled).toBe(false))
  expect(mocks.save).toHaveBeenCalledOnce()
  expect(mocks.write).not.toHaveBeenCalled()
  button.click()
  await vi.waitFor(() => expect(root.textContent).toContain('图片已保存'))
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'test.png' }))
  expect(mocks.write).toHaveBeenCalledTimes(1)
  expect(mocks.write).toHaveBeenCalledWith('chosen.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
})
