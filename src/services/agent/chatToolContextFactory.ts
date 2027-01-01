import type { ModelToolCall } from '../model/runner'
import type { ChatToolContext } from './toolContext'
import { isFileAttachment } from './folderTokens'
import { parseToolArgs } from './toolArgs'
import { fileTool } from './importEvidence'
import { stepReceipt } from './core/receipt'

type ContextInput = Pick<ChatToolContext, 'sessionId' | 'assistantId' | 'abort' | 'browserEpoch' | 'role' | 'parentSessionId' | 'parentAssistantId' | 'parentStepId' | 'jobId' | 'onBrowserNavigation' | 'invokeHostTool'> & {
  call: ModelToolCall
  expectedBrowserId?: string
  onDrawingGraph?: () => void
}

/** 模型回合与 CLI 直接工具调用共用的上下文；两个入口统一处理浏览器租约、
 * 父任务归属、附件，以及学习状态和任务清单的更新。 */
export async function createChatToolContext(input: ContextInput): Promise<ChatToolContext> {
  if (input.abort.aborted) throw new DOMException('已停止', 'AbortError')
  const [store, { scheduleStudyProgressEval }] = await Promise.all([import('./chatStore'), import('./chatStudy')])
  if (input.abort.aborted) throw new DOMException('已停止', 'AbortError')
  const target = input.parentSessionId || input.sessionId
  const session = store.liveSession(target)
  if (!session) throw new Error('对话已删除，不能继续执行工具')
  const messageId = input.parentAssistantId || input.assistantId
  return {
    sessionId: input.sessionId, assistantId: input.assistantId, abort: input.abort,
    browserEpoch: input.browserEpoch, role: input.role,
    parentSessionId: input.parentSessionId, parentAssistantId: input.parentAssistantId,
    parentStepId: input.parentStepId, jobId: input.jobId,
    onBrowserNavigation: input.onBrowserNavigation, invokeHostTool: input.invokeHostTool,
    ensureBrowser: async () => {
      const { ensureAgentBrowser } = await import('./agentBrowser')
      const id = await ensureAgentBrowser(target)
      if (input.expectedBrowserId && id !== input.expectedBrowserId) throw new Error('网页操作未执行：当前标签页已改变，请重新读取页面。')
      return id
    },
    browserId: () => store.liveSession(target)?.browserId || store.liveSession(input.sessionId)?.browserId || '',
    attachment: () => store.sessionAttachment(target), folders: () => store.sessionFolders(target),
    importGoalId: store.liveSession(target)?.messages.find(row => row.id === messageId)?.run?.goalMessageId || messageId,
    setCourseCovers: siteCourseCovers => {
      if (!input.abort.aborted && !input.parentStepId) store.patchStep(target, messageId, input.call.id, { siteCourseCovers })
    },
    setImageProgress: status => {
      if (!input.abort.aborted && !input.parentStepId) {
        store.patchStep(target, messageId, input.call.id, { label: status === 'queued' ? '图片排队中' : '正在生成图片' })
      }
    },
    addGeneratedImage: input.parentStepId || input.parentSessionId || input.jobId ? undefined : image => {
      input.abort.throwIfAborted()
      const message = store.liveSession(target)?.messages.find(row => row.id === messageId)
      if (!message || message.role !== 'assistant') throw new Error('原对话已删除，无法保存生成的图片。')
      const attachments = message.attachments ?? []
      if (attachments.some(item => item.generatedBy?.toolCallId === input.call.id)) return
      store.patchMessage(target, messageId, { attachments: [...attachments, image] })
    },
    setCampusDirectory: (campusCovers, campusCatalogResult) => {
      if (!input.abort.aborted && !input.parentStepId) store.patchStep(target, messageId, input.call.id, { campusCovers, campusCatalogResult })
    },
    checkpointImport: async progress => {
      // 停止时界面先终止流，已落库的回执仍须写回原步骤，供后续核对。
      const step = store.liveSession(target)?.messages.find(row => row.id === messageId)?.steps.find(row => row.id === input.call.id)
      if (!step) return
      store.patchStep(target, messageId, input.call.id, {
        receipt: progress, result: JSON.stringify(progress),
        ...(input.abort.aborted ? {detail: `已停止，已保存 ${progress.total_saved}/${progress.total} 道题`} : {}),
      })
      await store.flushChatCheckpoint()
    },
    attachedFiles: includeHistory => {
      const session = store.liveSession(target)
      if (!session) return []
      const files = session.attachments?.filter(isFileAttachment) ?? []
      if (includeHistory) return files
      // 继续任务时若用户重新选择了文件，优先使用新附件，不能隐式复用原目标里的旧授权。
      const index = session.messages.findIndex(message => message.id === messageId)
      const current = session.messages[index]
      const previous = session.messages[index - 1]
      const latest = previous?.role === 'user' ? previous.attachments?.filter(isFileAttachment) : undefined
      if (latest?.length) return latest
      const selected = session.messages.find(message => message.id === current?.run?.goalMessageId)?.attachments?.filter(isFileAttachment)
      if (selected?.length) return selected.filter(item => files.some(file => file.fileId === item.fileId))
      return files
    },
    importSources: () => {
      const messages = store.liveSession(target)?.messages || []
      const current = messages.find(row => row.id === messageId)
      const goal = current?.run?.goalMessageId
      const files = new Set<string>()
      for (const row of messages) {
        if (row.role !== 'assistant' || (row !== current && (!goal || row.run?.goalMessageId !== goal))) continue
        for (const step of row.steps || []) {
          if (step.status !== 'done' || !fileTool(step.name)) continue
          const source = stepReceipt(step)
          if (source.for_import && source.file_id) files.add(source.file_id)
        }
        if (row === current) break
      }
      return [...files]
    },
    currentFileRanges: fileId => {
      const steps = store.liveSession(target)?.messages.find(row => row.id === messageId)?.steps || []
      return steps.flatMap(step => {
        if (step.kind !== 'tool' || step.name !== 'read_range' || step.status !== 'done' || !step.result) return []
        const result = parseToolArgs(step.result)
        if (fileId && stepReceipt(step).file_id !== fileId) return []
        return !result.error && typeof result.content === 'string' ? [result.content] : []
      })
    },
    studySubjectId: () => { const id = Number(store.liveSession(target)?.studySubjectId); return Number.isFinite(id) && id > 0 ? id : undefined },
    setStudySubject: id => store.setChatStudySubject(id, target),
    markDrawingGraph: () => input.onDrawingGraph?.(),
    scheduleEval: evaluation => scheduleStudyProgressEval({ sessionId: target, messageId, ...evaluation, force: true }),
    getTodos: () => {
      if (input.parentSessionId) return store.liveSession(target)?.todos || []
      const message = store.liveSession(target)?.messages.find(row => row.id === messageId)
      return message?.todos ?? (input.call.name === 'browser_todo' && parseToolArgs(input.call.arguments).action !== 'set' ? store.liveSession(target)?.todos || [] : [])
    },
    setTodos: todos => {
      store.patchSession(target, session => ({ ...session, todos, updatedAt: Date.now() }))
      store.patchMessage(target, messageId, { todos })
    },
  }
}
