import { shallowReactive } from 'vue'
import type { AgentChatAttachment, AgentQuizOptionQuote } from './chatTypes'

export interface PendingTurn {
  id: string
  text: string
  files?: AgentChatAttachment[]
  quotes?: AgentQuizOptionQuote[]
  steer: boolean
}

// 待发送内容只属于当前进程，不落盘、不进入模型历史。用户停止或接管后禁止自动续发。
const inbox = shallowReactive(new Map<string, PendingTurn[]>())
const paused = shallowReactive(new Set<string>())

export const pendingTurns = (sessionId?: string | null) => sessionId && inbox.get(sessionId) || []
export const queuePaused = (sessionId: string) => paused.has(sessionId)
export function clearTurnQueue(sessionId: string) {
  inbox.delete(sessionId)
  paused.delete(sessionId)
}
export function cancelQueuedTurn(sessionId: string, id: string) {
  const rest = pendingTurns(sessionId).filter(item => item.id !== id)
  if (!rest.length) clearTurnQueue(sessionId)
  else inbox.set(sessionId, rest)
}

export function enqueueTurn(sessionId: string, entry: Omit<PendingTurn, 'id'>) {
  const item = { ...entry, id: crypto.randomUUID() }
  const rows = pendingTurns(sessionId)
  inbox.set(sessionId, item.steer ? [item, ...rows] : [...rows, item])
}

export function nextQueuedTurn(sessionId: string, completed: boolean, manual = false) {
  const item = pendingTurns(sessionId)[0]
  if (!item) return
  if (!completed && !manual && !item.steer) paused.add(sessionId)
  if (paused.has(sessionId) && !manual && !item.steer) return
  if (manual) paused.delete(sessionId)
  cancelQueuedTurn(sessionId, item.id)
  return item
}
