import { recoveryMode } from './taskGoals'
import { intentFromText, replayTask, updateTask, type BrowserTaskIntent, type GoalInput, type TaskMemory } from './browserTaskScope'

export { intentFromText, focusFromText, specifiedChapterTargets, isWholeCourseScope, type BrowserTaskIntent } from './browserTaskScope'

const bySession = new Map<string, TaskMemory>()

export const rememberBrowserTaskIntent = (sessionId: string, text: string, goalHistory?: readonly GoalInput[]) => {
  const id = String(sessionId || '').trim()
  if (!id) return browserTaskIntent()
  // An explicit empty history starts fresh, even if the session has a cached task.
  const prev = goalHistory
    ? replayTask(goalHistory)
    : recoveryMode(text) === 'resume' ? bySession.get(id) : undefined
  const next = updateTask(prev, text)
  bySession.set(id, next)
  return next.intent
}

export const setBrowserTaskIntent = (sessionId: string, intent: BrowserTaskIntent) => {
  const id = String(sessionId || '').trim()
  if (!id || intent === 'unknown') return
  const prev = bySession.get(id)
  // A generated checklist can fill a blank hint, never replace the user's explicit goal.
  if (!prev || prev.intent === 'unknown') bySession.set(id, { ...prev, intent })
}

export const intentFromTodoItems = (items: string[]): BrowserTaskIntent => {
  const raw = items.join('\n')
  if (/跳过作业|不做题|只看视频|只刷视频/.test(raw)) return 'play'
  return intentFromText(raw)
}

export const browserTaskIntent = (sessionId?: string): BrowserTaskIntent => {
  const id = String(sessionId || '').trim()
  if (!id) return 'unknown'
  return bySession.get(id)?.intent || 'unknown'
}

export const browserTaskFocus = (sessionId?: string) => {
  const id = String(sessionId || '').trim()
  return (id && bySession.get(id)?.focus) || ''
}

export const browserTaskTargets = (sessionId: string) => [...(bySession.get(sessionId)?.targets || [])]

export const clearBrowserTaskIntent = (sessionId?: string) => {
  const id = String(sessionId || '').trim()
  if (id) bySession.delete(id)
  else bySession.clear()
}
