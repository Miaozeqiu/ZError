import type { AIModel } from '../model/config'
import { modelApi } from './deps'
import {
  createCancelledRequestError,
  formatModelCallError,
  getModelResponseFailure,
  isAbortLikeError,
  MODEL_REQUEST_CANCELLED_MESSAGE,
} from './errors'
import {
  callModelWithStreaming,
  type ModelQuery,
  formatModelOutputs,
  getMostFrequentSuccessfulAnswer,
  stripMarkdownCodeBlock,
  withModelRetry,
} from './invoke'
import { sendModelProgressToBackend, sendModelResponseToBackend } from './backend'
import {
  cancelledRequestIds,
  clearRequestHeartbeat,
  finalModelResponseState,
  finalizeMultiModelReasoning,
  heartbeatIntervals,
  isRequestCancelled,
  requestLogs,
  updateMultiModelStreamingReasoning,
  updateMultiModelStreamingResponse,
} from './runtime'
import { serverRunning, serverUrl } from './serverRefs'
import type { MultiModelResponse } from './types'
import { getSearchQuestionText, runSearchForRequest } from './search'

const {
  platforms,
  selectedTextModels: globalSelectedTextModels,
  selectedSummaryModels: globalSelectedSummaryModels,
} = modelApi

export const getRequestReasoningForBackend = (requestId: string, modelId?: string): string => {
  const log = requestLogs.value.find(entry => entry.id === requestId)
  if (!log) return ''

  if (modelId && log.multiModelResponses) {
    const target = log.multiModelResponses.find(entry => entry.modelId === modelId)
    return (target?.reasoningContent || target?.streamingReasoning || '').trim()
  }

  if (log.reasoningContent || log.streamingReasoning) {
    return (log.reasoningContent || log.streamingReasoning || '').trim()
  }

  if (log.multiModelResponses?.length === 1) {
    const onlyEntry = log.multiModelResponses[0]
    return (onlyEntry.reasoningContent || onlyEntry.streamingReasoning || '').trim()
  }

  return ''
}

export const callSingleModelAPI = async (model: AIModel, query: string, logId: string): Promise<string> => {
  const logIndex = requestLogs.value.findIndex(log => log.id === logId)
  if (logIndex !== -1) {
    requestLogs.value[logIndex].isModelCalling = true
    requestLogs.value[logIndex].modelResponse = ''
    requestLogs.value[logIndex].streamingReasoning = ''
    requestLogs.value[logIndex].reasoningContent = ''
    const platform = platforms.value.find(p => p.models.some(m => m.id === model.id))
    if (platform) {
      requestLogs.value[logIndex].modelInfo = {
        platformName: platform.displayName,
        modelName: model.displayName,
        modelId: model.id
      }
    }
    if (serverRunning.value && serverUrl.value && !heartbeatIntervals.has(logId)) {
      const timerId = window.setInterval(() => {
        try {
          const currentContent = requestLogs.value[requestLogs.value.findIndex(l => l.id === logId)]?.modelResponse || ''
          sendModelProgressToBackend(logId, currentContent)
        } catch (e) { /* ignore */ }
      }, 1000)
      heartbeatIntervals.set(logId, timerId)
    }
  }

  try {
    // 单模型独立调用：允许按设置重试
    const response = await withModelRetry(
      logId,
      model.displayName,
      true,
      async (attempt, maxAttempts) => {
        const idx = requestLogs.value.findIndex(l => l.id === logId)
        if (idx !== -1 && attempt > 1) {
          requestLogs.value[idx].isModelCalling = true
          requestLogs.value[idx].modelResponse = `重试中（${attempt}/${maxAttempts}）…`
          requestLogs.value[idx].streamingReasoning = ''
        }
        return callModelWithStreaming(model, query, logId)
      }
    )
    const idx = requestLogs.value.findIndex(l => l.id === logId)
    if (idx !== -1) requestLogs.value[idx].isModelCalling = false
    clearRequestHeartbeat(logId)
    return response
  } catch (error) {
    if (isAbortLikeError(error) || isRequestCancelled(logId)) {
      clearRequestHeartbeat(logId)
      return MODEL_REQUEST_CANCELLED_MESSAGE
    }
    const errText = `错误: ${formatModelCallError(error)}`
    const idx = requestLogs.value.findIndex(l => l.id === logId)
    if (idx !== -1) {
      requestLogs.value[idx].modelResponse = errText
      requestLogs.value[idx].isModelCalling = false
    }
    clearRequestHeartbeat(logId)
    return errText
  }
}

const modelEntry = (model: AIModel, summary = false): MultiModelResponse => ({
  modelId: summary ? `summary:${model.id}` : model.id,
  modelName: summary ? `总结: ${model.displayName}` : model.displayName,
  platformName: platforms.value.find(p => p.models.some(m => m.id === model.id))?.displayName || '未知平台',
  response: '',
  streamingReasoning: '',
  reasoningContent: '',
  isLoading: true,
})

export const initializeAnswerModels = (requestId: string, models: AIModel[]) => {
  const log = requestLogs.value.find(l => l.id === requestId)
  if (!log) return
  log.isModelCalling = true
  log.modelResponse = undefined
  log.streamingReasoning = undefined
  log.reasoningContent = undefined
  log.modelInfo = undefined
  log.multiModelResponses = models.map(model => modelEntry(model))
}

type ModelResult = { model: AIModel; modelId: string; response: string; success: boolean }

export const runAnswerModels = async (
  requestId: string,
  models: AIModel[],
  query: ModelQuery,
  searchContext: string,
  buildSummaryQuery: (model: AIModel, answers: string) => ModelQuery,
) => {
  const checkCancelled = () => {
    if (isRequestCancelled(requestId)) throw createCancelledRequestError()
  }
  const getLog = () => requestLogs.value.find(log => log.id === requestId)
  const responseDetails = (summary: boolean) => getLog()?.multiModelResponses
    ?.filter(model => model.modelId.startsWith('summary:') === summary)
    .map(({ modelName, platformName, response, reasoningContent, isLoading }) => ({
      modelName, platformName, response, reasoningContent, isLoading,
      failed: !isLoading && Boolean(getModelResponseFailure(response)),
    }))

  const runModel = async (model: AIModel, prompt: ModelQuery, summary = false): Promise<ModelResult> => {
    const modelId = summary ? `summary:${model.id}` : model.id
    const prefix = summary ? '总结' : ''
    const entry = getLog()?.multiModelResponses?.find(r => r.modelId === modelId)
    try {
      const output = await withModelRetry(
        requestId, prefix + model.displayName, summary || models.length === 1,
        async (attempt, maxAttempts) => {
          if (entry && attempt > 1) {
            entry.response = `${prefix}重试中（${attempt}/${maxAttempts}）…`
            entry.streamingReasoning = ''
          }
          return callModelWithStreaming(
            model, prompt, requestId,
            content => updateMultiModelStreamingResponse(requestId, modelId, stripMarkdownCodeBlock(content)),
            reasoning => updateMultiModelStreamingReasoning(requestId, modelId, reasoning),
            summary ? undefined : searchContext,
          )
        },
        (attempt, maxAttempts) => {
          if (entry) entry.response = `${prefix}第 ${attempt} 次失败，准备重试（${attempt + 1}/${maxAttempts}）…`
        },
      )
      const response = stripMarkdownCodeBlock(output)
      if (entry) entry.response = response
      finalizeMultiModelReasoning(requestId, modelId)
      return { model, modelId, response, success: true }
    } catch (error) {
      // 单个模型超时只影响该模型，整题取消由阶段之间的检查处理。
      const response = `错误: ${formatModelCallError(error)}`
      if (entry && !isRequestCancelled(requestId)) entry.response = response
      return { model, modelId, response, success: false }
    } finally {
      if (entry) entry.isLoading = false
    }
  }

  checkCancelled()
  const results = await Promise.all(models.map(model => runModel(model, query)))
  checkCancelled()
  await sendModelProgressToBackend(requestId, 'models-finished', responseDetails(false))
  checkCancelled()

  const answers = results.filter(result => result.success)
  const summaryModels = globalSelectedSummaryModels.value
  const summaries: ModelResult[] = []
  if (answers.length && summaryModels.length) {
    await sendModelProgressToBackend(requestId, 'summary-started')
    checkCancelled()
    const combined = formatModelOutputs(answers)
    getLog()?.multiModelResponses?.push(...summaryModels.map(model => modelEntry(model, true)))
    const outputs = await Promise.all(summaryModels.map(model =>
      runModel(model, buildSummaryQuery(model, combined), true),
    ))
    checkCancelled()
    summaries.push(...outputs.filter(result => result.success))
    await sendModelProgressToBackend(
      requestId, summaries.length ? 'summary-finished' : 'summary-failed', responseDetails(true),
    )
    checkCancelled()
  }
  return { results, answers, summaries, summaryRequested: summaryModels.length > 0 }
}

export const callModelAPI = async (requestId: string, query: string) => {
  let finalOutput = ''
  console.log('开始调用模型API:', { requestId, query })
  // 允许同一 requestId 在同题判断后再次发送最终答题结果
  finalModelResponseState.delete(requestId)
  void sendModelProgressToBackend(requestId, 'dispatch')

  try {
    const selectedModels = globalSelectedTextModels.value

    if (selectedModels.length === 0) {
      const logIndex = requestLogs.value.findIndex(log => log.id === requestId)
      const errorText = '错误: 未选择模型'
      if (logIndex !== -1) {
        requestLogs.value[logIndex].modelResponse = errorText
        requestLogs.value[logIndex].isModelCalling = false
      }
      await sendModelResponseToBackend(requestId, errorText, false)
      return
    }

    initializeAnswerModels(requestId, selectedModels)
    const searchResult = await runSearchForRequest(
      requestId, getSearchQuestionText(requestId),
      selectedModels.length > 1 ? '联网搜索（多模型共用）' : selectedModels[0].displayName,
    )
    const searchContext = searchResult?.context || ''
    if (isRequestCancelled(requestId)) return

    // 启动心跳（缩短间隔，减轻后台 setInterval 节流影响）
    if (serverRunning.value && serverUrl.value && !heartbeatIntervals.has(requestId)) {
      const timerId = window.setInterval(() => {
        try {
          const log = requestLogs.value.find(l => l.id === requestId)
          if (log?.multiModelResponses) {
            const currentContent = log.multiModelResponses
              .map(r => `[${r.modelName}]\n${r.response}`).join('\n\n')
            sendModelProgressToBackend(requestId, currentContent || 'keepalive')
          } else {
            sendModelProgressToBackend(requestId, 'keepalive')
          }
        } catch (e) { /* ignore */ }
      }, 1000)
      heartbeatIntervals.set(requestId, timerId)
    }

    const { results, answers, summaries, summaryRequested } = await runAnswerModels(
      requestId, selectedModels, query, searchContext,
      (_model, baseCombinedResponse) => `你是一个总结专家。下面是用户的问题以及AI模型的回答。请根据回答内容，整理并总结出一个最准确、最全面的最终答案。

用户原始问题：
${query}
${searchContext ? `\n联网搜索结果：\n${searchContext}\n` : ''}

模型回答内容：
${baseCombinedResponse}

请直接给出最终总结答案：`,
    )

    if (summaries.length) {
      finalOutput = formatModelOutputs(summaries.map(entry => ({
        model: { displayName: `${entry.model.displayName} 总结` },
        response: entry.response,
      })))
    } else if (answers.length) {
      finalOutput = summaryRequested
        ? getMostFrequentSuccessfulAnswer(answers.map(entry => entry.response))
        : formatModelOutputs(answers)
    } else {
      finalOutput = formatModelOutputs(results) || '错误: 未获得任何模型响应'
    }
    const sources = summaries.length ? summaries : answers
    const reasoning = sources.length === 1 ? getRequestReasoningForBackend(requestId, sources[0].modelId) : ''
    if (!isRequestCancelled(requestId)) {
      await sendModelResponseToBackend(requestId, finalOutput, sources.length > 0, reasoning)
    }
  } catch (error) {
    if (isAbortLikeError(error) || isRequestCancelled(requestId)) {
      return
    }

    const errorText = `错误: ${formatModelCallError(error)}`
    console.error('[模型调用失败]', error)
    const log = requestLogs.value.find(l => l.id === requestId)
    if (log) {
      log.modelResponse = errorText
      log.isModelCalling = false
    }

    if (serverRunning.value && serverUrl.value) {
      await sendModelResponseToBackend(requestId, errorText, false)
    }
  } finally {
    const finalLogIdx = requestLogs.value.findIndex(l => l.id === requestId)
    if (finalLogIdx !== -1) {
      requestLogs.value[finalLogIdx].isModelCalling = false
      if (finalOutput && !isRequestCancelled(requestId)) {
        requestLogs.value[finalLogIdx].modelResponse = finalOutput
      }
    }
    clearRequestHeartbeat(requestId)
    cancelledRequestIds.delete(requestId)
  }
}
