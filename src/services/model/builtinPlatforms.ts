import cheaptokensIcon from '../../assets/platforms/cheaptokens.svg?raw'
import { isLoggedIn } from '../app/auth'
import type { AIPlatform } from './configTypes'
import { DEFAULT_MODEL_OUTPUT_TOKENS } from './contextBudget'

export const ZE_DEFAULT_PLATFORM_ID = 'ze-default'
export const ZE_AI_BASE_URL = 'https://webapi.zerrorai.com/ai/v1'
export const isZEPlatform = (platform?: { id?: string } | null) => platform?.id === ZE_DEFAULT_PLATFORM_ID

export const platformNeedsLogin = (platform?: Pick<AIPlatform, 'id'> | null) => isZEPlatform(platform) && !isLoggedIn.value

export const ZE_DEFAULT_MODELS = [
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017'],
  ['zai-org/GLM-5.3-Flash', 'GLM 5.3 Flash'],
  ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['qwen3.8-max', 'Qwen 3.8 Max'],
] as const

export function normalizeZEPlatform(platform: AIPlatform): AIPlatform {
  if (!isZEPlatform(platform)) return platform
  // Open can publish new models without a desktop release. Keep the offline list
  // as a fallback only, and never mix custom model IDs into the managed provider.
  const models = platform.models.filter(model => {
    const id = model.modelId || model.id
    if (platform.isRemote && model.isRemote) {
      return model.id === `ze-default_${id}` && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(id)
    }
    return ZE_DEFAULT_MODELS.some(([builtin]) => builtin === id)
  })
  return { ...platform, baseUrl: ZE_AI_BASE_URL, remoteBaseUrl: ZE_AI_BASE_URL, baseUrlOverride: undefined,
    apiKey: '', customHeaders: {}, apiProtocol: 'openai-chat', remoteApiProtocol: 'openai-chat', apiProtocolOverride: undefined,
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
