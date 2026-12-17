import { ref } from 'vue'
import { modelHasVision } from '../model/configTypes'
import {
  buildImageAnswerRule,
  buildUrlOptionMapForMode,
  buildUrlQuestionPromptParts,
  classifyUrlQuestionMode,
  resolveUrlAnswer,
} from '../../utils/answer/urlQuestion'
import { modelApi } from './deps'
import { runSearchForRequest } from './search'
import { formatModelCallError } from './errors'
import { getRequestReasoningForBackend, initializeAnswerModels, runAnswerModels } from './answerCall'
import { formatModelOutputs, getMostFrequentSuccessfulAnswer } from './invoke'
import { sendModelProgressToBackend, sendModelResponseToBackend } from './backend'
import {
  activeUrlAnalysisRequestIds,
  cancelledRequestIds,
  clearRequestHeartbeat,
  isRequestCancelled,
  processedRequestIds,
  finalModelResponseState,
  requestLogs,
  heartbeatIntervals,
} from './runtime'
import type { RequestLog } from './types'
import { prepareVisionRequestContent } from './visionImage'
import { buildMultimodalContentFromPlaceholders } from '../../utils/answer/imagePlaceholders'
import { restorePreparedImageAnswer } from '../../utils/answer/imageQuestion'
import { buildQuestionImagePreview, prepareQuestionImages, clearPreparedQuestionImages } from './imageQuestion'

export const currentUrlWindowId = ref('')
export const handleUrlQuestionRequest = async (requestId: string, rawTitle: string, images: string[] = []) => {
  if (processedRequestIds.has(requestId)) return
  processedRequestIds.add(requestId)

  // 解析 title 和内嵌的 __OPTIONS__: 字段
  let title = rawTitle
  let originalOptions = ''
  const optionsMarker = '\n__OPTIONS__:'
  const optIdx = rawTitle.indexOf(optionsMarker)
  if (optIdx !== -1) {
    title = rawTitle.slice(0, optIdx)
    originalOptions = rawTitle.slice(optIdx + optionsMarker.length)
  }

  // 如果 query 里没有 options，从请求日志的 requestBody 中补充
  let questionType = ''
  if (!originalOptions) {
    const matchedLog = requestLogs.value.find(l => l.id === requestId)
    if (matchedLog?.requestBody) {
      try {
        const rb = JSON.parse(matchedLog.requestBody)
        originalOptions = rb.options || ''
        questionType = rb.type || rb.questionType || ''
      } catch (e) { }
    }
  } else {
    const matchedLog = requestLogs.value.find(l => l.id === requestId)
    if (matchedLog?.requestBody) {
      try {
        const rb = JSON.parse(matchedLog.requestBody)
        questionType = rb.type || rb.questionType || ''
      } catch (e) { }
    }
  }

  // 在对应 log 上标记为 URL 题目，在详情面板内处理
  // SSE model_call_request 可能比 started 日志事件更早到达，需要重试等待 log 出现
  const urlQuestionData: NonNullable<RequestLog['urlQuestion']> = {

    title,
    options: originalOptions,
    questionType,
    imageUrl: null as string | null,
    analyzing: false,
    analysisResult: null as string | null,
    analysisError: '',
    streamingResponse: '',
    streamingReasoning: '',
    reasoningContent: '',
    renderedHtml: undefined as string | undefined,
    // 图片题优化：存在 base64 数组时，题干为 [图片N] 占位符文本，展示/分析都不再下载 URL
    images: images.length ? images.slice() : undefined,
  }

  const startAnalysis = (log: RequestLog) => {
    let body: Record<string, unknown> = {}
    try { body = JSON.parse(log.requestBody || '{}') } catch { /* optional log metadata */ }
    const data = {
      ...urlQuestionData,
      questionType: String(body.type || body.questionType || questionType || ''),
    }
    // Preserve the object created for the preview so both consumers share preparation.
    if (log.urlQuestion) Object.assign(log.urlQuestion, data)
    else log.urlQuestion = data
    const question = log.urlQuestion
    void buildQuestionImagePreview(question).then(html => {
      if (log.urlQuestion === question) question.renderedHtml = html
    })
    log.isModelCalling = true
    void analyzeUrlQuestion(requestId)
  }

  const applyAndAnalyze = () => {
    const logIndex = requestLogs.value.findIndex(l => l.id === requestId)
    if (logIndex !== -1) {
      startAnalysis(requestLogs.value[logIndex])
    } else {
      // log 还未到达，100ms 后重试，最多重试 30 次（3 秒）
      let retries = 0
      const timer = setInterval(() => {
        retries++
        const idx = requestLogs.value.findIndex(l => l.id === requestId)
        if (idx !== -1) {
          clearInterval(timer)
          startAnalysis(requestLogs.value[idx])
        } else if (retries >= 30) {
          clearInterval(timer)
          console.warn('handleUrlQuestionRequest: log 未在 3 秒内出现，放弃:', requestId)
          void sendModelResponseToBackend(requestId, '错误: 未找到对应请求日志，无法处理 URL 题目', false)
        }
      }, 100)
    }
  }


  applyAndAnalyze()
}


export const getExistingQuestions = () => {
  try {
    const key = currentUrlWindowId.value ? `urlContentQuestions_${currentUrlWindowId.value}` : 'urlContentQuestions'
    const stored = localStorage.getItem(key)
    return stored ? JSON.parse(stored) : []
  } catch (error) {
    console.error('获取存储的题目失败:', error)
    return []
  }
}

// 保存题目数据到本地存储
export const saveQuestionsToStorage = (questions: any[]) => {
  try {
    const key = currentUrlWindowId.value ? `urlContentQuestions_${currentUrlWindowId.value}` : 'urlContentQuestions'
    localStorage.setItem(key, JSON.stringify(questions))
  } catch (error) {
    console.error('保存题目数据失败:', error)
  }
}


export const checkAndShowUrlDialog = async (log: RequestLog) => {
  try {
    // 检查是否已经处理过这个请求
    if (processedRequestIds.has(log.id)) {
      console.log('⚠️ 请求已处理过，跳过:', log.id)
      return
    }

    // 图片题优化：走 __IMAGE_QUESTION__（占位符 + base64），不会产生下面的 URL 检测响应
    if (log.requestBody) {
      try {
        if (JSON.parse(log.requestBody).has_images) return
      } catch { /* 解析失败忽略 */ }
    }

    // 解析响应体
    if (log.responseBody) {
      const responseData = JSON.parse(log.responseBody)

      // 检查是否是URL检测响应
      if (responseData.code === 1 &&
        responseData.data &&
        (
          // data 是对象的情况
          (responseData.data.answer === '题目中含有URL，无法直接展示') ||
          // data 是数组的情况
          (Array.isArray(responseData.data) && responseData.data[0]?.answer === '题目中含有URL，无法直接展示')
        )) {

        // 标记请求为已处理
        processedRequestIds.add(log.id)

        // 从请求体中提取原始问题和选项
        let originalQuestion = ''
        let originalOptions = ''

        if (log.requestBody) {
          try {
            const requestData = JSON.parse(log.requestBody)
            originalQuestion = requestData.title || ''
            originalOptions = requestData.options || ''
          } catch (e) {
            console.error('解析请求体失败:', e)
          }
        }

        // 构建题目数据结构
        const questionData = {
          id: `question_${Date.now()}_${log.id}`, // 包含请求ID确保唯一性
          title: originalQuestion,
          options: originalOptions,
          timestamp: new Date().toLocaleString(),
          status: 'pending', // pending, processing, completed
          requestId: log.id, // 保存原始请求ID
          isNew: true // 标记为新题目
        }

        // 检查是否已有URL内容窗口打开
        const existingQuestions = getExistingQuestions()

        // 将新题目添加到列表开头，让最新题目显示在最上方
        existingQuestions.unshift(questionData)

        console.log('✅ 添加新题目到列表顶部:', {
          questionData,
          totalQuestions: existingQuestions.length
        })

        // 保存题目数据到本地存储（先保存，确保数据不丢失）
        saveQuestionsToStorage(existingQuestions)

        // 尝试检查窗口是否已存在
        let windowExists = false
        try {
          const { invoke } = await import('@tauri-apps/api/core')

          // 先尝试检查窗口是否存在
          try {
            const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')

            // 方法1: 尝试直接获取窗口实例
            let existingWindow = null
            try {
              // getByLabel 可能返回 Promise，需要正确处理
              const windowResult = WebviewWindow.getByLabel('url-content')
              console.log('🔍 getByLabel结果:', windowResult)
              console.log('🔍 窗口对象类型:', typeof windowResult)

              // 检查是否是 Promise
              if (windowResult && typeof windowResult.then === 'function') {
                console.log('🔍 getByLabel返回Promise，等待解析...')
                existingWindow = await windowResult
              } else {
                existingWindow = windowResult
              }

              console.log('🔍 解析后的窗口对象:', existingWindow)
              console.log('🔍 窗口对象属性:', Object.keys(existingWindow || {}))
            } catch (getLabelError) {
              console.log('🔍 getByLabel失败:', getLabelError)
            }

            if (existingWindow) {
              console.log('✅ 检测到已存在的URL内容窗口')

              // 检查窗口是否真的可用 - 使用更全面的方法
              let windowIsUsable = false
              try {
                console.log('🔍 开始检查窗口可用性')
                console.log('🔍 existingWindow.label:', existingWindow.label)
                console.log('🔍 existingWindow.label类型:', typeof existingWindow.label)

                // 方法1: 检查基本属性
                if (typeof existingWindow.label === 'string') {
                  console.log('✅ 窗口基本属性可用，标签:', existingWindow.label)

                  // 方法2: 尝试检查窗口状态（如果方法存在）

                  try {
                    console.log('🔍 检查isVisible方法:', typeof existingWindow.isVisible)
                    if (existingWindow.isVisible) {
                      const isVisible = await existingWindow.isVisible()
                      console.log('✅ 窗口可见状态:', isVisible)
                    }
                  } catch (visibilityError) {
                    console.log('⚠️ 无法检查窗口可见性，但窗口可能仍然可用:', visibilityError)
                  }

                  // 方法3: 尝试检查窗口是否最小化（如果方法存在）
                  try {
                    console.log('🔍 检查isMinimized方法:', typeof existingWindow.isMinimized)
                    if (existingWindow.isMinimized) {
                      const isMinimized = await existingWindow.isMinimized()
                      console.log('✅ 窗口最小化状态:', isMinimized)
                    }
                  } catch (minimizedError) {
                    console.log('⚠️ 无法检查窗口最小化状态:', minimizedError)
                  }

                  // 如果基本属性可用，就认为窗口可用
                  windowIsUsable = true
                  console.log('✅ 窗口被认定为可用')
                } else {
                  console.log('❌ 窗口基本属性不可用，label:', existingWindow.label, '类型:', typeof existingWindow.label)
                }
              } catch (testError) {
                console.log('🔍 窗口可用性检查异常:', testError)
              }

              if (windowIsUsable) {
                windowExists = true

                // 窗口已存在，通过事件通信来更新数据
                try {
                  // 方法1: 通过事件发送新题目数据
                  const { emit } = await import('@tauri-apps/api/event')
                  await emit('new-question-added', {
                    windowId: currentUrlWindowId.value,
                    questions: existingQuestions,
                    latestQuestion: questionData
                  })

                  // 尝试聚焦到窗口
                  try {
                    if (existingWindow.setFocus) {
                      await existingWindow.setFocus()
                    } else {
                      console.log('⚠️ setFocus方法不可用，跳过聚焦')
                    }
                  } catch (focusError) {
                    console.log('⚠️ 聚焦窗口失败:', focusError)
                  }

                  console.log('✅ 已通过事件更新现有窗口的题目数据:', {
                    totalQuestions: existingQuestions.length,
                    latestQuestion: questionData
                  })

                  return // 成功更新，直接返回
                } catch (eventError) {
                  console.error('❌ 事件通信失败，尝试关闭并重新创建窗口:', eventError)

                  // 方法2: 关闭现有窗口并重新创建
                  try {
                    if (existingWindow.close) {
                      await existingWindow.close()
                    } else {
                      console.log('⚠️ close方法不可用，无法关闭窗口')
                    }
                    windowExists = false // 标记为不存在，后续会创建新窗口

                    // 等待一小段时间确保窗口完全关闭
                    await new Promise(resolve => setTimeout(resolve, 1000))

                    console.log('✅ 已关闭现有窗口，准备创建新窗口')
                  } catch (closeError) {
                    console.error('❌ 关闭窗口也失败:', closeError)
                    windowExists = false
                  }
                }
              } else {
                console.log('🔍 窗口存在但不可用，标记为需要重建')
                windowExists = false
              }
            }
          } catch (checkError) {
            console.log('🔍 窗口检查失败，可能窗口不存在:', checkError)
            windowExists = false
          }

          // 如果窗口不存在，创建新窗口
          if (!windowExists) {
            currentUrlWindowId.value = `w${Date.now()}`
            await invoke('open_url_content_window', {
              questions: JSON.stringify(existingQuestions),
              windowId: currentUrlWindowId.value
            })

            console.log('✅ URL内容处理窗口创建成功:', {
              totalQuestions: existingQuestions.length,
              latestQuestion: questionData
            })
          }

        } catch (error) {
          console.error('❌ 处理URL内容窗口失败:', error)
        }
      }
    }
  } catch (error) {
    console.error('检查URL响应失败:', error)
  }
}


export const analyzeUrlQuestion = async (requestId: string) => {
  const log = requestLogs.value.find(l => l.id === requestId)
  if (!log?.urlQuestion) return
  // 防止重复分析
  if (log.urlQuestion.analyzing || log.urlQuestion.analysisResult || activeUrlAnalysisRequestIds.has(requestId)) return
  if (isRequestCancelled(requestId)) return

  finalModelResponseState.delete(requestId)
  log.multiModelResponses = undefined
  const visionModels = modelApi.selectedTextModels.value.filter(modelHasVision)
  if (!visionModels.length) {
    const errorMessage = '请先在「答题」中选择一个支持视觉的模型'
    log.urlQuestion.analysisError = errorMessage
    log.urlQuestion.analyzing = false
    log.urlQuestion.streamingResponse = ''
    log.urlQuestion.streamingReasoning = ''
    log.urlQuestion.reasoningContent = ''
    log.modelResponse = `错误: ${errorMessage}`
    log.isModelCalling = false
    await sendModelResponseToBackend(requestId, `错误: ${errorMessage}`, false)
    return
  }

  activeUrlAnalysisRequestIds.add(requestId)
  log.isModelCalling = true
  log.urlQuestion.analyzing = true
  log.urlQuestion.analysisResult = null
  log.urlQuestion.analysisError = ''
  log.urlQuestion.streamingResponse = ''
  log.urlQuestion.streamingReasoning = ''
  log.urlQuestion.reasoningContent = ''

  // 下载和搜索也计入等待时间，直到总结完成才停止心跳。
  if (!heartbeatIntervals.has(requestId)) {
    const progress = () => void sendModelProgressToBackend(requestId, '正在准备图片或等待模型响应')
    progress()
    heartbeatIntervals.set(requestId, window.setInterval(progress, 1000))
  }

  try {
    const preparedQuestion = await prepareQuestionImages(log.urlQuestion)
    if (isRequestCancelled(requestId)) return
    log.urlQuestion.renderedHtml = await buildQuestionImagePreview(log.urlQuestion)
    const { title, options } = preparedQuestion
    const { questionType } = log.urlQuestion
    const mode = classifyUrlQuestionMode(questionType, options)
    const optionMap = buildUrlOptionMapForMode(mode, options)
    const { optionsText, answerRule, typeHint } = buildUrlQuestionPromptParts(
      mode,
      options || '',
      optionMap,
      questionType || ''
    )

    const base64Images = preparedQuestion.images
    const imageRule = base64Images.length ? `\n${buildImageAnswerRule(mode)}` : ''

    const questionText = title + optionsText
    const rules = `${typeHint}\n在回答末尾，严格按照以下格式单独一行给出答案：\nANSWER: <答案>\n\n其中规则：\n${answerRule}${imageRule}`
    const searchResult = await runSearchForRequest(
      requestId, [log.urlQuestion.title, log.urlQuestion.options].filter(Boolean).join('\n'),
      visionModels.length > 1 ? '联网搜索（多模型共用）' : visionModels[0].displayName,
    )
    if (isRequestCancelled(requestId)) return
    const searchContext = searchResult?.context || ''
    const parts = await prepareVisionRequestContent(buildMultimodalContentFromPlaceholders(questionText, base64Images))
    if (isRequestCancelled(requestId)) return

    initializeAnswerModels(requestId, visionModels)
    const { results, answers, summaries } = await runAnswerModels(
      requestId, visionModels,
      { content: [...parts, { type: 'text', text: `\n\n请仔细分析上述题目，给出详细的解题过程和答案。${rules}` }] },
      searchContext,
      (model, combined) => {
        const summary = `\n\n${searchContext ? `联网搜索结果：\n${searchContext}\n\n` : ''}模型回答内容：\n${combined}\n\n请综合各模型的分析，核对题目和选项，给出最准确的最终答案。${rules}`
        // 纯文本总结保留图片编号，视觉总结同时看到题目原图。
        return { content: modelHasVision(model)
          ? [...parts, { type: 'text', text: summary }]
          : questionText + summary }
      },
    )
    if (isRequestCancelled(requestId)) return
    if (!answers.length) throw new Error(formatModelOutputs(results) || '未获得任何模型响应')

    // 比较映射后的答案，避免不同解题过程或字母、数字编号分散票数。
    const choose = (entries: typeof answers) => {
      const candidates = entries.map(entry => {
        const answer = resolveUrlAnswer(entry.response, optionMap, mode, title)
        // 多选题的顺序不影响票数，填空题仍按空位顺序比较。
        const key = mode === 'multiple' ? answer.split('###').sort().join('###') : answer
        return { entry, answer, key }
      })
      const winner = getMostFrequentSuccessfulAnswer(candidates.map(candidate => candidate.key))
      return winner ? candidates.find(candidate => candidate.key === winner) : undefined
    }
    const result = choose(summaries) ?? choose(answers)
    const selected = result?.entry ?? summaries[0] ?? answers[0]
    const reasoning = getRequestReasoningForBackend(requestId, selected.modelId)
    const answer = restorePreparedImageAnswer(result?.answer || selected.response, preparedQuestion)
    log.urlQuestion.analysisResult = selected.response
    log.urlQuestion.reasoningContent = reasoning
    log.urlQuestion.analyzing = false
    log.isModelCalling = false
    await sendModelResponseToBackend(requestId, result ? JSON.stringify({ answer }) : answer, true, reasoning)
  } catch (err: unknown) {
    clearPreparedQuestionImages(log.urlQuestion)
    if (isRequestCancelled(requestId)) return
    const detail = formatModelCallError(err, '分析失败').replace(/^错误[:：]\s*/, '')
    console.error('[视觉分析失败]', err)
    log.urlQuestion.analysisError = detail
    log.urlQuestion.analyzing = false
    log.isModelCalling = false
    // 通知后端分析失败，让 wait_for_model_response 尽快返回错误
    await sendModelResponseToBackend(requestId, `错误: ${detail}`, false)
  } finally {
    clearRequestHeartbeat(requestId)
    cancelledRequestIds.delete(requestId)
    activeUrlAnalysisRequestIds.delete(requestId)
  }
}

