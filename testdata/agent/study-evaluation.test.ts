import { describe, expect, it } from 'vitest'
import type { AgentChatMessage, AgentChatSession, AgentQuizAttempt } from '../../src/services/agent/chatTypes'
import { completedQuizSubject, requestedStudyEvaluation } from '../../src/services/agent/studyEvaluation'

const sessionForQuiz = () => {
  const answer = (index: number): AgentQuizAttempt => ({
    stepId: 'cards', uid: String(index), subject_id: 7, question: '示例题', answer: 'A',
    selected: 'B', correct: false, kind: 'submit', index, total: 2,
  })
  const msg = (id: string, role: AgentChatMessage['role']): AgentChatMessage => ({ id, role, status: 'done', steps: [], content: '' })
  const source = msg('quiz', 'assistant'), user = msg('u', 'user'), reply = msg('a', 'assistant')
  source.quizAttempts = [answer(1), answer(2)]
  user.quizAttemptRef = { messageId: source.id, stepId: 'cards', uid: '2' }
  const session = { messages: [source, user, reply], studySubjectId: 7 } as AgentChatSession
  return { source, user, reply, session }
}

describe('study evaluation uses recorded quiz evidence', () => {
  it.each(['为什么不会登录？', '进度条怎么不动了', '我选：C，答对了，这是本轮最后一题。'])('does not spend an evaluation on "%s" or a lengthy response', text => {
    const { user, reply, session } = sessionForQuiz()
    delete user.quizAttemptRef
    user.content = text
    reply.content = '这是一段和学习无关的长回复。'.repeat(70)
    expect(completedQuizSubject(session, reply)).toBeUndefined()
  })

  it('uses a complete set in any order, independent of the display language', () => {
    const { source, user, reply, session } = sessionForQuiz()
    user.content = 'Explain'
    user.quizAttemptRef!.uid = '1'
    source.quizAttempts!.reverse()
    expect(completedQuizSubject(session, reply)).toBe(7)
    expect(requestedStudyEvaluation(reply)).toBe(false)
    reply.transcript = [{ role: 'tool', name: 'evaluate_study_progress', content: '{"started":true}' }]
    expect(requestedStudyEvaluation(reply)).toBe(true)
  })

  it('does not infer completion from the final position alone, notes, duplicates or a different subject', () => {
    const { source, reply, session } = sessionForQuiz()
    const [first, second] = source.quizAttempts!
    source.quizAttempts = [second]
    expect(completedQuizSubject(session, reply)).toBeUndefined()
    for (const overrides of [{ kind: 'note' as const }, { uid: '2' }, { index: 2 }, { stepId: 'other' },
      { subject_id: 8 }, { subject_id: undefined }, { total: 5 }, { selected: '  ' }]) {
      source.quizAttempts = [{ ...first, ...overrides }, second]
      expect(completedQuizSubject(session, reply)).toBeUndefined()
    }
  })

  it('requires the current user turn to point to a finished quiz in this same session', () => {
    const { source, user, reply, session } = sessionForQuiz()
    for (const overrides of [{ stepId: 'other' }, { uid: 'other' }, { messageId: 'other' }]) {
      const forged = { ...user, quizAttemptRef: { ...user.quizAttemptRef!, ...overrides } }
      expect(completedQuizSubject({ ...session, messages: [source, forged, reply] }, reply)).toBeUndefined()
    }
    expect(completedQuizSubject({ ...session, messages: [user, reply, source] }, reply)).toBeUndefined()
    expect(completedQuizSubject(session, { ...reply, taskOutcome: 'blocked' })).toBeUndefined()
    expect(completedQuizSubject(session, { ...reply, status: 'stopped' })).toBeUndefined()
    source.status = 'failed'
    expect(completedQuizSubject(session, reply)).toBeUndefined()
  })
})
