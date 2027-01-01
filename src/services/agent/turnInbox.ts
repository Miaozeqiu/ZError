import { shallowReactive } from 'vue'
import type { OpeningPage } from './openingObservation'
import type { AgentChatAttachment, AgentChatQuote } from './chatTypes'

export interface PendingTurn {
  id: string
  text: string
  files?: AgentChatAttachment[]
  quotes?: AgentChatQuote[]
  openingPage?: OpeningPage
  steer: boolean
  awaitingRedaction?: true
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

// Keep a failed local check in memory only. An unrelated successful turn
// must not retry the user's input without an explicit click.
export function pauseUnsentTurn(sessionId: string, entry: Omit<PendingTurn, 'id' | 'steer' | 'awaitingRedaction'>) {
  const item: PendingTurn = { ...entry, id: crypto.randomUUID(), steer: false, awaitingRedaction: true }
  inbox.set(sessionId, [item, ...pendingTurns(sessionId)])
  paused.add(sessionId)
}

export function nextQueuedTurn(sessionId: string, completed: boolean, manual = false) {
  const item = pendingTurns(sessionId)[0]
  if (!item || (item.awaitingRedaction && !manual)) return
  if (!completed && !manual && !item.steer) paused.add(sessionId)
  if (paused.has(sessionId) && !manual && !item.steer) return
  if (manual) paused.delete(sessionId)
  cancelQueuedTurn(sessionId, item.id)
  return item
}
