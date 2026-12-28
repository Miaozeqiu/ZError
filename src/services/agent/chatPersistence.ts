import { toRaw } from 'vue'
import { pendingTurns } from './turnInbox'
import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import type { ImportStepPreview } from '../app/importTasks'
import type { RunTrace } from './core/run'
import { redactBeforeSnapshot } from '../security/secretRedaction'
import { writeSecureDocument } from '../security/secureStore'

/** 只限制可以淘汰的普通历史。未结束、待恢复及前台会话允许暂时超出上限。 */
export const CHAT_HISTORY_LIMIT = 40
export function disposableChatIds(
  sessions: AgentChatSession[], activeId: string | null,
  running: ReadonlyMap<string, AbortController>, workflows: ReadonlySet<string>,
) {
  const roots = sessions.filter(row => !row.parentId)
  const parents = new Set(sessions.map(row => row.parentId).filter(Boolean))
  return roots.filter(session => {
    if (pendingTurns(session.id).length || session === roots[0] || session.id === activeId || parents.has(session.id) || workflows.has(session.id) || running.has(session.id)) return false
    if (session.todos?.some(todo => todo.status === 'pending') || session.jobs?.some(job => job.status === 'running')) return false
    if (session.messages.some(row => row.status === 'streaming' || row.importTemplateOffers?.some(offer => offer.status === 'pending'))) return false
    const reply = [...session.messages].reverse().find(row => row.role === 'assistant')
    if (!reply) return !session.messages.length
    return reply.status === 'done' && (!reply.run || reply.run.status === 'completed')
      && (!reply.taskOutcome || reply.taskOutcome === 'completed')
      && !reply.todos?.some(todo => todo.status === 'pending')
      && !reply.run?.deferredOperations?.length
      && !reply.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')
  }).reverse().sort((a, b) => a.updatedAt - b.updatedAt)
    .slice(0, Math.max(0, roots.length - CHAT_HISTORY_LIMIT)).map(row => row.id)
}

const clipPreview = (preview?: ImportStepPreview[]) => {
  if (!preview?.length) return preview
  return preview.slice(0, 40).map((item) => ({
    question: String(item.question || '').slice(0, 180),
    options: item.options ? String(item.options).slice(0, 160) : '',
    answer: String(item.answer || '').slice(0, 80),
    question_type: item.question_type ? String(item.question_type).slice(0, 12) : '',
    question_id: (item as ImportStepPreview & { question_id?: number }).question_id,
    explanation: (item as ImportStepPreview & { explanation?: string }).explanation
      ? String((item as ImportStepPreview & { explanation?: string }).explanation).slice(0, 160)
      : undefined,
  }))
}

function recoverCliTraces(messages: AgentChatMessage[]) {
  let priorTail: RunTrace | undefined
  return messages.map(message => {
    if (message.kind !== 'tool' || !message.run?.trace?.length) {
      priorTail = undefined
      return message
    }
    const { trace } = message.run
    const prior = priorTail
    priorTail = trace.at(-1)
    if (!prior) return message
    const overlap = trace.findIndex(row => row.sequence === prior.sequence && row.at === prior.at
      && row.event === prior.event && row.tool === prior.tool && row.code === prior.code)
    // 旧版把前一个独立 CLI 消息的诊断尾部复制到了本条。每条原始事件只保留一份。
    if (overlap < 0) return message
    return { ...message, run: { ...message.run, trace: trace.slice(overlap + 1) } }
  })
}

/** 图片内容只在首次持久化时传输。只在主文档提交成功后更新索引，失败重试仍带原图。 */
export function createChatPersistence() {
  let saved = new Map<string, string>()
  const remember = (items?: AgentChatAttachment[]) => {
    for (const item of items || []) {
      if (item.imageUrl && item.imageRef?.id) saved.set(item.imageUrl, item.imageRef.id)
    }
  }
  return {
    restore(session: AgentChatSession) {
      session.messages = recoverCliTraces(session.messages)
      remember(session.attachments)
      for (const message of session.messages) remember(message.attachments)
    },
    async save(sessions: AgentChatSession[]) {
      const images: Record<string, string> = {}
      const current = new Map<string, string>()
      const compact = (items?: AgentChatAttachment[]) => items?.map(item => {
        const { imageUrl, ...metadata } = item
        if (!imageUrl?.startsWith('data:image/')) return item
        let id = current.get(imageUrl) || saved.get(imageUrl)
        if (!id) {
          id = crypto.randomUUID()
          images[id] = imageUrl
        }
        current.set(imageUrl, id)
        return { ...metadata, imageRef: { id } }
      })
      // 保存只同步读取数据，不需要对历史消息和工具记录逐字段建立响应式代理。
      // 在第一次 await 前仍完成脱敏和快照复制，不把原始引用交给异步写入。
      const rows = sessions.map(item => {
        const session = toRaw(item)
        return {
          ...session,
          attachments: compact(session.attachments),
          messages: session.messages.map(message => ({
            ...message,
            attachments: compact(message.attachments),
            steps: message.steps.map(step => ({ ...step, preview: clipPreview(step.preview) })),
          })),
        }
      })

      const payload = redactBeforeSnapshot(rows)
      if (Object.keys(images).length) await writeSecureDocument('agent_chats', payload, { ackOnly: true }, images)
      else await writeSecureDocument('agent_chats', payload, { ackOnly: true })
      saved = current
    },
  }
}
