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
  expect(manager.getSelectedAgentModel()).toBeNull()
  expect(manager.getSelectedTextModels()).toEqual([])
  const { getPlatformIconDisplayUrl, resolvePlatformIconUrl, isImageIconValue } = await import('../../src/services/app/iconCache')
  expect(isImageIconValue(ze.icon)).toBe(true)
  expect(getPlatformIconDisplayUrl(ze.icon)).toBe(ze.icon)
  expect(await resolvePlatformIconUrl(ze.icon)).toBe(ze.icon)
  expect(decodeURIComponent(ze.icon!)).toContain('fill="#ffd400"')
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
