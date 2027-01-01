import { authToken, openLoginDialog, restoreAuthSession } from '../../app/auth'
import { imageModelCatalog, ZE_IMAGE_SIZES, type ImageSize } from '../../model/builtinPlatforms'
import { ImageGenerationError, requestGeneratedImage } from '../../model/imageGeneration'
import { SECRET_PREFIX } from '../../security/secretReference'
import { redactText } from '../../security/secretRedaction'
import { redactNative } from '../../security/secureStore'
import { IMAGE_PROMPT_LIMIT } from '../toolDefs/imageTools'
import type { ChatToolHandler } from '../toolContext'

const skip = (error: string) => JSON.stringify({ ok: false, dispatched: false, error })
// 同一用户回合共用一个中止信号。解析出实际型号后再去重，让默认值、ID 和显示名复用同一次计费请求。
const receipts = new WeakMap<AbortSignal, Map<string, Promise<string>>>()

export const generateImage: ChatToolHandler = async ({ args, ctx, call }) => {
  const { abort: signal, addGeneratedImage: attach, setImageProgress: onProgress } = ctx
  signal.throwIfAborted()
  if (!attach || ctx.role !== 'parent' || ctx.parentSessionId || ctx.jobId) return skip('只能在主对话中生成图片。')
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  const size: ImageSize = args.size ?? 'auto'
  if (!ZE_IMAGE_SIZES.includes(size)) return skip('不支持该图片尺寸。')
  if (!prompt || prompt.length > IMAGE_PROMPT_LIMIT) return skip('请提供长度合适的画面描述。')
  if (prompt.includes(SECRET_PREFIX) || await redactNative(redactText(prompt)) !== prompt) {
    return skip('请移除画面描述中的敏感凭据。')
  }
  const { modelConfigManager } = await import('../../model/configManager')
  await Promise.all([modelConfigManager.ready, restoreAuthSession()])
  signal.throwIfAborted()
  const { models, defaultModel } = imageModelCatalog(modelConfigManager.getSettings())
  if (!defaultModel) return skip('当前没有可用的生图模型，请检查 ZE 默认平台是否已启用。')
  const requested = typeof args.model === 'string' ? args.model.trim().toLowerCase() : ''
  const matches = args.model == null ? [defaultModel] : models.filter(item =>
    [item.modelId, item.id, item.displayName].some(key => key.toLowerCase() === requested))
  if (matches.length !== 1) return skip(`指定的生图模型不可用或名称不唯一，未生成图片。可用型号：${models.map(m => m.modelId).join('、')}。请说明原因，不要自动替换。`)
  const model = matches[0]
  if (!authToken.value) {
    openLoginDialog()
    return skip('请先登录 ZError 再生成图片。')
  }
  const key = JSON.stringify([ctx.sessionId, ctx.assistantId, model.id, prompt, size])
  const turn = receipts.get(signal) ?? new Map<string, Promise<string>>()
  const existing = turn.get(key)
  if (existing) return existing
  const generateAndAttach = async () => {
    try {
      const result = await requestGeneratedImage(model, prompt, signal, { size, onProgress })
      signal.throwIfAborted()
      const id = crypto.randomUUID()
      attach({
        kind: 'image', filePath: `image:${id}`, fileName: `ZError-${id.slice(0, 8)}.${result.extension}`,
        imageUrl: result.imageUrl, mimeType: result.mimeType,
        generatedBy: { toolCallId: call.id, modelId: model.modelId, displayName: model.displayName, questionCalls: result.questionCalls },
      })
      return JSON.stringify({ ok: true, model: model.modelId, display_name: model.displayName, count: 1,
        question_calls: result.questionCalls,
        displayed: true, hint: '图片已展示在本条回复，可点击预览和保存。不要再生成或输出图片链接。' })
    } catch (error) {
      signal.throwIfAborted()
      const reason = error instanceof ImageGenerationError ? error.message : '未能显示生图结果。'
      return JSON.stringify({ ok: false, model: model.modelId, display_name: model.displayName,
        status: error instanceof ImageGenerationError ? error.status : undefined,
        error: reason + '请告知用户，不要自动重试。' })
    }
  }
  const pending = generateAndAttach()
  turn.set(key, pending)
  receipts.set(signal, turn)
  return pending
}
