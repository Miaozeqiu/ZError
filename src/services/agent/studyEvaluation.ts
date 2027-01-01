import type { AgentChatMessage, AgentChatSession } from './chatTypes'

// A successful explicit evaluation may already have removed its progress step.
export function requestedStudyEvaluation(reply: AgentChatMessage): boolean {
  return reply.steps.some(step => step.name === 'evaluate_study_progress')
    || !!reply.transcript?.some(item => item.role === 'tool' && item.name === 'evaluate_study_progress')
}

// Only UI-recorded answers can trigger a background evaluation. Display text,
// assistant prose, tool arguments and material pasted into chat are not events.
export function completedQuizSubject(session: AgentChatSession | undefined, reply: AgentChatMessage): number | undefined {
  const subjectId = session?.studySubjectId
  if (!session || !subjectId || !Number.isSafeInteger(subjectId) || subjectId < 1
    || reply.role !== 'assistant' || reply.status !== 'done' || reply.kind
    || (reply.taskOutcome && reply.taskOutcome !== 'completed')) return
  const index = session.messages.findIndex(item => item.id === reply.id)
  const user = session.messages[index - 1]
  const ref = user?.quizAttemptRef
  if (user?.role !== 'user' || user.kind || !ref?.messageId || !ref.stepId || !ref.uid) return
  const source = session.messages.find((item, i) => i < index - 1 && item.id === ref.messageId)
  if (source?.role !== 'assistant' || source.status !== 'done') return

  const attempts = source.quizAttempts?.filter(item => item.stepId === ref.stepId && item.kind !== 'note') ?? []
  const current = attempts.find(item => item.uid === ref.uid)
  if (!current || !current.total || current.total !== attempts.length) return
  // Users can jump to the last card without finishing the others, or finish
  // out of order. Check the entire set, including the original subject.
  const positions = new Set<number>()
  const cards = new Set<string>()
  for (const item of attempts) {
    if (!item.uid || !item.selected?.trim() || item.subject_id !== subjectId || item.total !== current.total
      || !item.index || !Number.isSafeInteger(item.index) || item.index < 1 || item.index > current.total) return
    positions.add(item.index)
    cards.add(item.uid)
  }
  if (positions.size === current.total && cards.size === current.total) return subjectId
}
