import cheaptokensIcon from '../../assets/platforms/cheaptokens.svg?raw'
import { isLoggedIn } from '../app/auth'
import type { AIPlatform, ImageModel, ModelSettings } from './configTypes'
import { DEFAULT_MODEL_OUTPUT_TOKENS } from './contextBudget'

export const ZE_DEFAULT_PLATFORM_ID = 'ze-default'
export const ZE_AI_BASE_URL = 'https://webapi.zerrorai.com/ai/v1'
export const ZE_IMAGE_ENDPOINT = '/ai/v1/images/generations'
export const ZE_IMAGE_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const
export type ImageSize = typeof ZE_IMAGE_SIZES[number]
export const isZEPlatform = (platform?: { id?: string } | null) => platform?.id === ZE_DEFAULT_PLATFORM_ID

export const platformNeedsLogin = (platform?: Pick<AIPlatform, 'id'> | null) => isZEPlatform(platform) && !isLoggedIn.value

export const ZE_DEFAULT_MODELS = [
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017'],
  ['zai-org/GLM-5.3-Flash', 'GLM 5.3 Flash'],
  ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['qwen3.8-max', 'Qwen 3.8 Max'],
] as const

const validZEModelId = (model: { id: string }, id: string) =>
  typeof id === 'string' && model.id === `${ZE_DEFAULT_PLATFORM_ID}_${id}` && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(id)

// 只接受已支持的托管协议和路径。缓存、目录都不能重定向带登录令牌的请求。
function normalizeImageModels(platform: AIPlatform): ImageModel[] {
  if (!platform.isRemote || !Array.isArray(platform.imageModels)) return []
  const models = new Map<string, ImageModel>()
  for (const item of platform.imageModels) {
    if (item?.category !== 'image' || item.apiProtocol !== 'openai-images' || item.endpoint !== ZE_IMAGE_ENDPOINT
      || !validZEModelId(item, item.modelId) || models.has(item.id)) continue
    const price = item.questionCallsPerImage
    const name = typeof item.displayName === 'string' ? item.displayName.trim() : ''
    models.set(item.id, {
      id: item.id, modelId: item.modelId, displayName: name.slice(0, 128) || item.modelId,
      category: 'image', apiProtocol: 'openai-images', endpoint: ZE_IMAGE_ENDPOINT,
      questionCallsPerImage: typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : undefined,
    })
  }
  return [...models.values()]
}

export function imageModelCatalog(settings: Pick<ModelSettings, 'platforms' | 'selectedImageModel'>) {
  const platform = settings.platforms.find(isZEPlatform)
  const models = platform && platform.enabled !== false ? normalizeImageModels(platform) : []
  const defaultModel = models.find(item => item.id === settings.selectedImageModel) ?? models[0]
  return { models, defaultModel }
}

export function selectImageModel(settings: ModelSettings, id: string | null) {
  const { models } = imageModelCatalog(settings)
  if (id !== null && !models.some(model => model.id === id)) throw new Error('生图模型不存在或平台已停用')
  settings.selectedImageModel = id ?? models[0]?.id ?? null
}

export function normalizeZEPlatform(platform: AIPlatform): AIPlatform {
  if (!isZEPlatform(platform)) return platform
  // Open can publish new models without a desktop release. Keep the offline list
  // as a fallback only, and never mix custom model IDs into the managed provider.
  const models = platform.models.filter(model => {
    const id = model.modelId || model.id
    if (platform.isRemote && model.isRemote) {
      return validZEModelId(model, id)
    }
    return ZE_DEFAULT_MODELS.some(([builtin]) => builtin === id)
  })
  return { ...platform, baseUrl: ZE_AI_BASE_URL, remoteBaseUrl: ZE_AI_BASE_URL, baseUrlOverride: undefined,
    apiKey: '', customHeaders: {}, apiProtocol: 'openai-chat', remoteApiProtocol: 'openai-chat', apiProtocolOverride: undefined,
    imageModels: normalizeImageModels(platform),
    models: (models.length ? models : createZEDefaultPlatform().models).map(model => ({
      ...model, apiProtocol: 'openai-chat', jsCode: undefined,
      // Older ZE catalogs and cached installations advertised the same 4K
      // default for every model. Leave other providers and explicit limits alone.
      maxTokens: model.maxTokens === 4096 && !model.contextWindow ? DEFAULT_MODEL_OUTPUT_TOKENS : model.maxTokens,
    })) }
}

export const createZEDefaultPlatform = (): AIPlatform => ({
  id: ZE_DEFAULT_PLATFORM_ID,
  name: 'ZE 默认AI平台',
  displayName: 'ZE 默认AI平台',
  baseUrl: ZE_AI_BASE_URL,
  apiProtocol: 'openai-chat',
  apiKey: '',
  enabled: true,
  isRemote: false,
  models: ZE_DEFAULT_MODELS.map(([modelId, displayName]) => ({
    id: `ze-default_${modelId}`, modelId, displayName, platformId: ZE_DEFAULT_PLATFORM_ID,
    apiProtocol: 'openai-chat', category: 'text', maxTokens: DEFAULT_MODEL_OUTPUT_TOKENS, temperature: 0.7, topP: 1,
    enabled: true, supportsTools: true, hasVision: false, isRemote: false,
  })),
  url: 'https://tiku.zerrorai.com',
  icon: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cheaptokensIcon)}`,
})

/** Add the built-in entry to older settings without replacing edits or deletions. */
export function includeBuiltinPlatforms(platforms: AIPlatform[], deleted: string[] = []): AIPlatform[] {
  if (platforms.some(platform => platform.id === ZE_DEFAULT_PLATFORM_ID)) {
    return platforms.map(platform => {
      if (!isZEPlatform(platform)) return platform
      const defaults = createZEDefaultPlatform()
      return normalizeZEPlatform({ ...platform, models: platform.models?.length ? platform.models : defaults.models })
    })
  }
  if (deleted.includes(ZE_DEFAULT_PLATFORM_ID)) return platforms
  return [...platforms, createZEDefaultPlatform()]
}
