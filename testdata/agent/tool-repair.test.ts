import { describe, expect, it } from 'vitest'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import { BROWSER_PRIMITIVE_TOOLS } from '../../src/services/agent/toolDefs/browserPrimitiveTools'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'

const check = (name: string, args: unknown) =>
  validateToolCall(
    [...PRACTICE_QUIZ_TOOLS, ...BROWSER_PRIMITIVE_TOOLS],
    { name, arguments: JSON.stringify(args) },
    { includeArgumentHint: true },
  )

describe('repair malformed calls with the current schema', () => {
  it('applies required-only alternatives to the parent object', () => {
    const missing = check('save_questions', { folder_id: 1 })
    expect(missing).toContain('questions 或 result_id')
    expect(missing).not.toContain('可传 {}')
    expect(check('save_questions', { result_id: 'saved' })).toBeUndefined()
    expect(check('save_questions', { questions: [{ question: 'q', answer: 'a' }] })).toBeUndefined()
    expect(check('save_questions', { questions: [{ question: 'q' }] })).toContain('questions[0].answer')
    expect(check('save_questions', { questions: [] })).toContain('1 至 20')
  })
  it('shows short choices without echoing input', () => {
    const error = check('browser_drag', { from_ref: 'e1', to_ref: 'e2', mode: 'private_value' })
    expect(error).toContain('["html","pointer"]')
    expect(error).not.toContain('private_value')
    expect(check('browser_press', { key: 'Enter', modifiers: ['Control', 'Control'] })).toContain('重复项')
    expect(check('browser_press', { key: 'Enter', modifiers: ['Control', 'Shift'] })).toBeUndefined()
  })
  it('counts Unicode code points and describes numeric bounds', () => {
    const call = (args: unknown) =>
      validateToolCall(
        [
          {
            type: 'function',
            function: {
              name: 'x',
              parameters: {
                type: 'object',
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 1 },
                  size: { type: 'integer', minimum: 2, maximum: 8 },
                },
              },
            },
          },
        ],
        { name: 'x', arguments: JSON.stringify(args) },
      )
    expect(call({ text: '🌏', size: 2 })).toBeUndefined()
    expect(call({ text: '🌏a' })).toContain('1 至 1')
    expect(call({ text: '' })).toContain('1 至 1')
    expect(call({ size: 9 })).toContain('2 至 8')
  })
  it('never resurrects a missing or disabled tool for a retry', () => {
    const available = [{ type: 'function', function: { name: 'test_retry', parameters: { type: 'object' } } }]
    const names = (tools: typeof available, retry: string[]) =>
      modelAgentTools(tools, null, undefined, undefined, '', false, new Set(retry)).map(t => t.function.name)
    expect(names(available, [])).not.toContain('test_retry')
    expect(names(available, ['test_retry'])).toContain('test_retry')
    expect(names([], ['test_retry'])).not.toContain('test_retry')
  })
})
