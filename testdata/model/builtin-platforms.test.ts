// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { ModelSettings } from '../../src/services/model/configTypes'

const storage = vi.hoisted(() => ({ saved: null as ModelSettings | null }))
const remote = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../src/services/security/secureStore', () => ({
  readSecureDocument: async (name: string) => name === 'model_settings' ? storage.saved : null,
  writeSecureDocument: async (name: string, value: ModelSettings) => {
    if (name === 'model_settings') storage.saved = JSON.parse(JSON.stringify(value))
    return value
  },
}))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: {
  ready: Promise.resolve(), getSettings: () => ({ search: {} }),
} }))
vi.mock('../../src/services/app/openApi', () => ({ fetchOpenApiJson: remote.fetch, ZERROR_OPEN_ORIGIN: 'https://open.example.test' }))

const load = async () => {
  vi.resetModules()
  const { modelConfigManager } = await import('../../src/services/model/configManager')
  await modelConfigManager.ready
  return modelConfigManager
}
beforeEach(() => { storage.saved = null; remote.fetch.mockReset().mockResolvedValue({ platforms: [] }) })

it('全新安装包含 ZE 平台、完整 API 地址和内置官网图标，不自动选择模型', async () => {
  const manager = await load()
  const ze = manager.getPlatforms().find(platform => platform.id === 'ze-default')!
  expect(ze).toMatchObject({ name: 'ZE 默认AI平台', baseUrl: 'https://webapi.zerrorai.com/ai/v1',
    apiProtocol: 'openai-chat', enabled: true, apiKey: '', url: 'https://tiku.zerrorai.com' })
  expect(ze.models).toHaveLength(5)
  expect(ze.models.every(m => m.maxTokens === 16384)).toBe(true)
  expect(manager.getSelectedAgentModel()).toBeNull()
  expect(manager.getSelectedTextModels()).toEqual([])
  const { getPlatformIconDisplayUrl, resolvePlatformIconUrl, isImageIconValue } = await import('../../src/services/app/iconCache')
  expect(isImageIconValue(ze.icon)).toBe(true)
  expect(getPlatformIconDisplayUrl(ze.icon)).toBe(ze.icon)
  expect(await resolvePlatformIconUrl(ze.icon)).toBe(ze.icon)
  expect(decodeURIComponent(ze.icon!)).toContain('fill="#ffd400"')
})

it('本机未设置密钥时默认关闭，手动选择优先于密钥变化、重启和目录更新', async () => {
  const platform = { id: 'third', name: 'Third', baseUrl: 'https://third.test/v1', enabled: true, models: [{ id: 'third-model' }] }
  remote.fetch.mockResolvedValue({ platforms: [platform] })
  let manager = await load()
  const current = () => manager.getPlatforms().find(item => item.id === platform.id)!
  await manager.syncRemotePlatforms()
  expect(current().enabled).toBe(false)
  manager.updatePlatform(platform.id, { apiKey: '  ' })
  expect(current().enabled).toBe(false)
  manager.updatePlatform(platform.id, { apiKey: 'test-key' })
  expect(current().enabled).toBe(true)
  manager.setSelectedAgentModel('third-model')
  expect(manager.getSelectedAgentModel()?.id).toBe('third-model')
  manager.updatePlatform(platform.id, { apiKey: '' })
  expect(current().enabled).toBe(false)
  expect(manager.getSettings().selectedAgentModel).toBeNull()
  manager.updatePlatform(platform.id, { enabled: true })
  await manager.save()
  manager = await load()
  expect(current().enabled).toBe(true)
  remote.fetch.mockResolvedValue({ platforms: [{ ...platform, enabled: false }] })
  await manager.syncRemotePlatforms()
  expect(current().enabled).toBe(true)
  manager.updatePlatform(platform.id, { enabled: false })
  manager.updatePlatform(platform.id, { apiKey: 'new-test-key' })
  await manager.save()
  manager = await load()
  expect(current().enabled).toBe(false)
})

it('旧配置只迁移主动关闭的开关，自动关闭状态不会在重启后锁死', async () => {
  const base = { name: 'Test', displayName: 'Test', baseUrl: 'https://example.test/v1', models: [] }
  storage.saved = { platforms: [
    { ...base, id: 'empty', apiKey: '', enabled: true },
    { ...base, id: 'disabled', apiKey: 'test-key', enabled: false },
  ], globalSettings: {} } as ModelSettings
  let manager = await load()
  const id = manager.addPlatform({ ...base, apiKey: '' })
  expect(manager.getPlatforms().filter(p => p.enabled).map(p => p.id)).toEqual(['ze-default'])
  await manager.save()
  manager = await load()
  for (const platformId of ['empty', 'disabled', id]) manager.updatePlatform(platformId, { apiKey: 'new-key' })
  expect(manager.getPlatforms().filter(p => !p.enabled).map(p => p.id)).toEqual(['disabled'])
})

it('共享密钥和 CLI 写入遵循相同的本地平台开关', async () => {
  const manager = await load()
  remote.fetch.mockResolvedValue({ platforms: [{
    name: 'DeepSeek', id: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', models: [{ id: 'chat' }],
  }] })
  await manager.syncRemotePlatforms()
  const current = () => manager.getPlatforms().find(item => item.id === 'deepseek')!
  expect(current().enabled).toBe(false)
  manager.setDeepSeekApiKey('shared-key')
  expect(current().enabled).toBe(true)
  manager.setDeepSeekApiKey('')
  expect(current().enabled).toBe(false)
  const { modelHandlers } = await import('../../src/services/cli/handlers/models')
  const setKey = (apiKey: string) => modelHandlers['models.key']({ platformId: 'deepseek', apiKey }, { assertActive: async () => {} })
  await setKey('cli-key')
  expect(manager.getPlatformApiKey(current())).toBe('cli-key')
  expect(current().enabled).toBe(true)
  manager.updatePlatform('deepseek', { enabled: false })
  await setKey('updated-key')
  expect(current().enabled).toBe(false)
})

it('旧配置升级和导入只补充一次内置平台，并保留原有平台', async () => {
  const custom = { id: 'custom_test', name: '已有平台', displayName: '已有平台', baseUrl: 'https://example.test/v1', apiKey: 'synthetic-key', models: [], enabled: true }
  storage.saved = { platforms: [custom], globalSettings: {} } as ModelSettings
  const manager = await load()
  expect(manager.getPlatforms().map(platform => platform.id)).toEqual(['custom_test', 'ze-default'])
  expect(manager.getPlatforms()[0].apiKey).toBe('synthetic-key')
  const exported = manager.export()
  manager.import(exported)
  expect(manager.getPlatforms().filter(platform => platform.id === 'ze-default')).toHaveLength(1)
  manager.import(JSON.stringify({ platforms: [custom], globalSettings: {} }))
  expect(manager.getPlatforms().filter(platform => platform.id === 'ze-default')).toHaveLength(1)
})

it('重启和同步保留启用状态，并移除默认平台旧的用户密钥及地址', async () => {
  let manager = await load()
  manager.updatePlatform('ze-default', { apiKey: 'synthetic-ze-key', enabled: false, baseUrl: 'https://custom.example/v1' })
  await manager.save()
  manager = await load()
  await manager.syncRemotePlatforms()
  expect(manager.getPlatforms().find(platform => platform.id === 'ze-default')).toMatchObject({
    apiKey: '', enabled: false, baseUrl: 'https://webapi.zerrorai.com/ai/v1',
  })
})

it('Open 新增的 ZE 模型和能力在同步和重启后保留，连接仍使用固定配置', async () => {
  const manager = await load()
  const ze = manager.getPlatforms().find(item => item.id === 'ze-default')!
  const model = ze.models[0]
  remote.fetch.mockResolvedValue({ platforms: [{
    ...ze, baseUrl: 'https://example.invalid', models: [
      { ...model, hasVision: true, maxTokens: 4096 },
      { ...model, id: 'ze-default_glm-5.4', modelId: 'glm-5.4', hasVision: true, supportsTools: false, maxTokens: 8192 },
      { ...model, id: 'ze-default_deepseek-v4-pro', modelId: 'deepseek-v4-pro', hasVision: false, supportsTools: true },
      { ...model, id: 'custom_unrelated', modelId: 'unrelated' },
    ],
  }] })
  await manager.syncRemotePlatforms()
  await manager.save()
  const restored = await load()
  for (const current of [manager, restored]) {
    const platform = current.getPlatforms().find(item => item.id === 'ze-default')!
    expect(platform.baseUrl).toBe('https://webapi.zerrorai.com/ai/v1')
    expect(platform.models.map(m => m.maxTokens)).toEqual([16384, 8192, 16384])
    expect(platform.models.map(m => [m.modelId, m.hasVision, m.supportsTools])).toEqual([
      [model.modelId, true, true], ['glm-5.4', true, false], ['deepseek-v4-pro', false, true],
    ])
  }
})

it('单独同步生图目录，CLI 选择在重启、目录重排和停用后保留，移除型号时回退', async () => {
  let manager = await load()
  const ze = manager.getPlatforms()[0]
  const image = (modelId: string) => ({ id: 'ze-default_' + modelId, modelId, displayName: modelId,
    category: 'image', apiProtocol: 'openai-images', endpoint: '/ai/v1/images/generations' })
  const first = { ...image('artist'), questionCallsPerImage: 31.25 }
  const second = { ...image('studio'), questionCallsPerImage: -1 }
  const catalog = (imageModels: unknown[]) => remote.fetch.mockResolvedValue({ platforms: [{ ...ze, imageModels }] })
  catalog([first, second, second, null, { ...image('forged'), id: 'custom_forged' },
    { ...image('url'), endpoint: 'https://other.test/images' }, { ...image('bad'), apiProtocol: 'openai-chat' }])
  await manager.syncRemotePlatforms()
  expect(manager.getSettings().selectedImageModel).toBe(first.id)
  expect(manager.getPlatforms()[0].imageModels?.map(m => [m.modelId, m.questionCallsPerImage])).toEqual([['artist', 31.25], ['studio', undefined]])
  expect(manager.getPlatforms()[0].models.some(m => m.id === first.id)).toBe(false)
  const { modelHandlers } = await import('../../src/services/cli/handlers/models')
  const ctx = { assertActive: async () => {} }
  await expect(modelHandlers['models.select']({ role: 'image', id: ze.models[0].id }, ctx)).rejects.toThrow('生图模型')
  await expect(modelHandlers['models.select']({ role: 'agent', id: first.id }, ctx)).rejects.toThrow('模型不存在')
  await modelHandlers['models.select']({ role: 'image', id: second.id }, ctx)
  expect(manager.getSettings().selectedAgentModel).toBeNull()
  manager = await load()
  expect(manager.getSettings().selectedImageModel).toBe(second.id)
  manager.updatePlatform(ze.id, { enabled: false })
  const { imageModelCatalog } = await import('../../src/services/model/builtinPlatforms')
  expect(imageModelCatalog(manager.getSettings()).models).toEqual([])
  manager.updatePlatform(ze.id, { enabled: true })
  catalog([image('latest'), first, second])
  await manager.syncRemotePlatforms()
  expect(imageModelCatalog(manager.getSettings()).defaultModel.id).toBe(second.id)
  await manager.save()
  manager = await load()
  catalog([first])
  await manager.syncRemotePlatforms()
  expect(manager.getSettings().selectedImageModel).toBe(first.id)
  await manager.save()
  manager = await load()
  catalog([])
  await manager.syncRemotePlatforms()
  expect(manager.getSettings().selectedImageModel).toBeNull()
  expect(imageModelCatalog(manager.getSettings()).models).toEqual([])
})

it('删除后重启不恢复，主动重置配置才恢复干净的默认项', async () => {
  let manager = await load()
  manager.updatePlatform('ze-default', { apiKey: 'synthetic-key', name: '用户修改' })
  manager.removePlatform('ze-default')
  await manager.save()
  manager = await load()
  expect(manager.getPlatforms().some(platform => platform.id === 'ze-default')).toBe(false)
  manager.reset()
  expect(manager.getPlatforms().find(platform => platform.id === 'ze-default')).toMatchObject({
    name: 'ZE 默认AI平台', apiKey: '', baseUrl: 'https://webapi.zerrorai.com/ai/v1',
  })
  manager.updatePlatform('ze-default', { name: '再修改' })
  manager.reset()
  expect(manager.getPlatforms()[0].name).toBe('ZE 默认AI平台')
})

it('通过 CLI 删除内置平台时也保留删除记录', async () => {
  await load()
  const { modelHandlers } = await import('../../src/services/cli/handlers/models')
  await modelHandlers['models.platform_remove']({ platformId: 'ze-default', confirm: true }, { assertActive: async () => {} })
  const manager = await load()
  expect(manager.getPlatforms().some(platform => platform.id === 'ze-default')).toBe(false)
  expect(manager.getSettings().deletedPredefinedPlatforms).toContain('ze-default')
})

it('未登录时禁止选择 ZE 模型，退出后只暂停已有选择，其他平台仍可用', async () => {
  const manager = await load()
  const { authToken } = await import('../../src/services/app/auth')
  const { useModelConfig } = await import('../../src/services/model/config')
  const config = useModelConfig()
  const ze = manager.getPlatforms().find(platform => platform.id === 'ze-default')!
  const id = ze.models[0].id
  const other = { ...ze.models[0], platformId: 'custom', id: 'custom_model' }
  manager.getPlatforms().push({ ...ze, id: 'custom', apiKey: 'test-key', models: [other] })
  expect(config.availableModels.value.map(model => model.id)).toEqual([other.id])
  for (const select of [
    config.toggleSelectedTextModel, config.toggleSelectedAgentModel, config.toggleSelectedSummaryModel,
    config.setSelectedTextModel, config.setSelectedAgentModel, config.setSelectedSummaryModel,
  ]) select(id)
  expect(manager.getSettings()).toMatchObject({ selectedTextModels: [], selectedSummaryModels: [], selectedAgentModel: null })

  authToken.value = 'test-token'
  expect(config.availableModels.value).toContainEqual(ze.models[0])
  config.toggleSelectedTextModel(id)
  config.toggleSelectedTextModel(other.id)
  config.toggleSelectedSummaryModel(id)
  config.toggleSelectedAgentModel(id)
  expect(config.selectedTextModel.value?.id).toBe(id)
  authToken.value = ''
  expect(config.selectedTextModel.value?.id).toBe(other.id)
  expect(config.selectedTextModels.value).toEqual([other])
  expect(config.selectedSummaryModel.value).toBeNull()
  expect(config.selectedAgentModel.value).toBeNull()
  expect(config.isTextModelSelected(id)).toBe(false)
  expect(config.isSummaryModelSelected(id)).toBe(false)
  expect(config.isAgentModelSelected(id)).toBe(false)
  config.toggleSelectedTextModel(other.id)
  expect(config.selectedTextModel.value).toBeNull()

  authToken.value = 'test-token'
  expect(config.selectedTextModel.value?.id).toBe(id)
  expect(config.selectedSummaryModel.value?.id).toBe(id)
  expect(config.selectedAgentModel.value?.id).toBe(id)
})

it('ZE 平台未登录仅预览，登录后可选模型，退出时恢复预览', async () => {
  const manager = await load()
  const { authToken } = await import('../../src/services/app/auth')
  const { createApp, nextTick } = await import('vue')
  const { default: ModelSettingsView } = await import('../../src/views/settings/ModelSettings.vue')
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const root = document.createElement('div')
  const app = createApp(ModelSettingsView)
  try {
    app.mount(root)
    await nextTick()
    const row = root.querySelector<HTMLElement>('.model-item')!
    expect(root.querySelector('.ze-preview-label')?.textContent?.trim()).toBe('登录后使用')
    expect(root.querySelector('.ze-login')?.textContent).toBe('立即登录')
    expect(root.querySelector('.platform-overview input')).toBeNull()
    expect(root.querySelector('.model-category-switch')).toBeNull()
    expect(root.querySelector('.model-actions')).toBeNull()
    expect(root.querySelector('.ze-model-count')?.textContent).toBe(String(root.querySelectorAll('.model-item').length))
    expect(row.getAttribute('aria-disabled')).toBe('true')
    const onLogin = vi.fn()
    window.addEventListener('open-login', onLogin, { once: true })
    root.querySelector<HTMLButtonElement>('.ze-login')!.click()
    expect(onLogin).toHaveBeenCalledOnce()
    row.click()
    expect(manager.getSettings().selectedTextModels).toEqual([])
    authToken.value = 'test-token'
    await nextTick()
    expect(root.querySelector('.ze-login')).toBeNull()
    expect(root.querySelector('.ze-preview-label')).toBeNull()
    expect(root.querySelector('.model-category-switch')).not.toBeNull()
    const toggle = root.querySelector<HTMLInputElement>('.platform-overview input')!
    expect(toggle.disabled).toBe(false)
    expect(toggle.checked).toBe(true)
    row.click()
    await nextTick()
    expect(row.classList.contains('active')).toBe(true)
    authToken.value = ''
    await nextTick()
    expect(row.classList.contains('active')).toBe(false)
    expect(root.querySelector('.platform-selected-badge')).toBeNull()
    expect(root.querySelector('.platform-overview input')).toBeNull()
    expect(root.querySelector('.ze-preview-label')?.textContent?.trim()).toBe('登录后使用')
  } finally {
    app.unmount()
    vi.unstubAllGlobals()
  }
})

it('未登录时 ZE 不占答题名额，选满后仍遵守数量上限', async () => {
  const manager = await load()
  const { authToken } = await import('../../src/services/app/auth')
  const { MAX_ANSWER_MODELS } = await import('../../src/services/model/configTypes')
  const ze = manager.getPlatforms().find(platform => platform.id === 'ze-default')!
  const models = Array.from({ length: MAX_ANSWER_MODELS + 1 }, (_, i) => ({
    ...ze.models[0], platformId: 'custom', id: 'custom_' + i,
  }))
  manager.getPlatforms().push({ ...ze, id: 'custom', models })
  manager.updatePlatform('custom', { enabled: true })
  authToken.value = 'test-token'
  manager.toggleSelectedTextModel(ze.models[0].id)
  authToken.value = ''
  for (const model of models) manager.toggleSelectedTextModel(model.id)
  expect(manager.getSelectedTextModels()).toEqual(models.slice(0, MAX_ANSWER_MODELS))
  authToken.value = 'test-token'
  expect(manager.getSelectedTextModels()).toEqual(models.slice(0, MAX_ANSWER_MODELS))
})

it('未登录时也不能通过 CLI 选择 ZE 模型', async () => {
  const manager = await load()
  const { modelHandlers } = await import('../../src/services/cli/handlers/models')
  const id = manager.getPlatforms().find(platform => platform.id === 'ze-default')!.models[0].id
  await expect(modelHandlers['models.select']({ role: 'agent', id }, { assertActive: async () => {} })).rejects.toThrow('登录')
  expect(manager.getSettings().selectedAgentModel).toBeNull()
})
