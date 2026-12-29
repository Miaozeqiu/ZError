import { modelApi } from './deps'
import { postModelResponse } from './backend'
import {
  callModelWithStreaming,
  stripMarkdownCodeBlock,
  withModelRetry,
} from './invoke'
import { cancelledRequestIds, isRequestCancelled } from './runtime'
import type { SameQuestionCheckPayload } from './types'

const {
  selectedTextModel: globalSelectedTextModel,
  selectedTextModels: globalSelectedTextModels,
} = modelApi

export const buildSameQuestionCheckPrompt = (payload: SameQuestionCheckPayload): string => {
  const candidateLines = (payload.candidates || []).map((c, index) => {
    const optionsText = c.options ? `\n选项：${c.options}` : ''
    return `候选${index + 1}（id=${c.id}）：\n题干：${c.question}${optionsText}`
  }).join('\n\n')

  const optionsBlock = payload.options ? `\n【新题选项】\n${payload.options}\n` : ''

  return [
    '你是题目判重助手。请判断「新题目」是否与下列候选中的某一道是同一道题（允许措辞略有差异，但题意与考点必须一致）。',
    '题型、否定词、关键数字、条件、公式、选项含义或已标明的填空位置不同，判为不同题。选项顺序变化可以忽略，但选项内容必须一致。',
    '只输出一个 JSON 对象，不要代码块，不要其他文字。',
    '若是同一题：{"same":true,"matched_id":<候选id>}',
    '若都不是：{"same":false}',
    '',
    '【新题目】',
    payload.title || '',
    optionsBlock,
    '【候选题目】',
    candidateLines || '（无候选）',
  ].join('\n')
}

export const parseSameQuestionCheckResult = (raw: string): { same: boolean; matched_id?: number } => {
  const text = stripMarkdownCodeBlock(raw || '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) return { same: false }
  try {
    const parsed = JSON.parse(text.slice(start, end + 1))
    if (parsed?.same === true && (typeof parsed.matched_id === 'number' || typeof parsed.matched_id === 'string')) {
      const matchedId = Number(parsed.matched_id)
      if (Number.isFinite(matchedId)) {
        return { same: true, matched_id: matchedId }
      }
    }
  } catch {
    // ignore
  }
  return { same: false }
}

// 判重请求只确认是否能复用已有答案，不产生题目的答案或完成状态。
export const handleSameQuestionCheckRequest = async (requestId: string, payloadJson: string) => {
  let result: ReturnType<typeof parseSameQuestionCheckResult> = { same: false }
  try {
    const model = globalSelectedTextModels.value[0] || globalSelectedTextModel.value
    if (model) {
      const prompt = buildSameQuestionCheckPrompt(JSON.parse(payloadJson))
      const response = await withModelRetry(
        requestId, `同题判断:${model.displayName}`, true,
        () => callModelWithStreaming(model, prompt, requestId, undefined, undefined, undefined, false)
      )
      result = parseSameQuestionCheckResult(response)
    }
  } catch (error) {
    if (!isRequestCancelled(requestId)) console.warn('未能确认同题，继续正式答题', error)
  }

  try {
    if (!isRequestCancelled(requestId)) await postModelResponse(requestId, JSON.stringify(result), true)
  } catch (error) {
    console.error('发送同题判断结果失败', error)
  } finally {
    cancelledRequestIds.delete(requestId)
  }
}
