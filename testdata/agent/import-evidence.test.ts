import { expect, it } from 'vitest'
import { executeChatTool } from '../../src/services/agent/executeChatTool'
import { toolReceipt } from '../../src/services/agent/core/receipt'
import { completionRequirements, pendingActionContext, type CompletionStep } from '../../src/services/agent/taskCompletion'

const read = (file_id: string, for_import = true): CompletionStep => ({
  id: 'read-' + file_id, name: 'get_file_info', status: 'done',
  receipt: { file_id, for_import },
})
const save = (file_id: string, result_id = 'batch-' + file_id, total_saved = 2): CompletionStep => ({
  id: 'save-' + file_id, name: 'save_questions', status: 'done',
  receipt: { file_id, result_id, total_saved, total: 2, remaining: 2 - total_saved, complete: total_saved === 2 },
})

it('每个来源都要有写入回执，跨轮续传、只预览和重复读回互不影响', () => {
  const prior = [read('one'), read('two'), read('preview', false), save('one'), read('one')]
  const steps: CompletionStep[] = []
  const state = { prior, steps, goalText: '放进我的库里就行' }
  expect(pendingActionContext(state)?.pendingFiles).toEqual(['two'])
  expect(completionRequirements(state).unresolved).toBe('incomplete')
  steps.push(save('two', 'partial', 1), save('two', 'another'))
  expect(completionRequirements(state).unresolved).toBe('incomplete')
  expect(pendingActionContext(state)?.imports).toMatchObject([{ result_id: 'partial', remaining: 1 }])
  steps.push(save('two', 'partial'))
  expect(completionRequirements(state).unresolved).toBeUndefined()
  expect(pendingActionContext(state)).toBeUndefined()
})

it('保存模板或讨论导入方式，不凭用户原话创建写入任务', () => {
  for (const goalText of ['先看下题目，入库的事回头说', '从附件分析格式，保存算法模板', '解释“收录试卷”这个按钮']) {
    expect(pendingActionContext({ goalText, steps: [read('only', false)] })).toBeUndefined()
  }
  expect(completionRequirements({ steps: [read('only')], goalText: 'put it in my collection' }).unresolved).toBe('incomplete')
})

it('批次号不符、缺回执和错误计数均不能假报写入成功', () => {
  const valid = save('file')
  for (const attempt of [
    { ...valid, receipt: {} },
    { ...valid, receipt: { ...valid.receipt, total_saved: 3 } },
    { ...valid, arguments: '{"result_id":"other"}' },
    { ...valid, arguments: '{"file_id":"wrong"}' },
    { ...valid, receipt: { ...valid.receipt, denied: true } },
    { ...valid, receipt: { ...valid.receipt, total: 0, total_saved: 0 } },
  ]) expect(completionRequirements({ steps: [attempt] }).unresolved).toBe('incomplete')
})

it('同一批次不能串附件，唯一来源的脚本失败可以通过分批保存恢复', () => {
  const steps = [read('a'), save('a', 'batch', 1), save('b', 'batch'), save('b', 'batch')]
  expect(pendingActionContext({ steps })?.imports).toMatchObject([{ file_id: 'a', remaining: 1 }])
  const failed: CompletionStep = { name: 'run_file_script', id: 'run', status: 'failed' }
  expect(completionRequirements({ steps: [read('a'), failed, save('a')] })).toMatchObject({ parseFailed: false })
  expect(completionRequirements({ steps: [read('a'), failed, save('b')] })).toMatchObject({ parseFailed: true })
})

it('错误的批次号被拒绝后，改用真实批次可以完成，不能清除其他批次的部分写入', async () => {
  const call = { name: 'save_questions', id: 'wrong', arguments: '{"result_id":"typo"}' }
  const result = JSON.parse(await executeChatTool({ call, ctx: {
    abort: new AbortController().signal, browserId: () => '', sessionId: 'test-read-only', assistantId: 'turn',
    attachment: () => null, folders: () => [], studySubjectId: () => undefined,
    setStudySubject() {}, markDrawingGraph() {}, scheduleEval() {},
  } }))
  expect(result).toMatchObject({ ok: false, dispatched: false, reason: 'unavailable_import' })
  const bad = { ...call, status: 'failed', receipt: toolReceipt(result) }
  const steps = [read('a'), bad]
  expect(completionRequirements({ steps }).unresolved).toBe('incomplete')
  expect(pendingActionContext({ steps })?.imports).toBeUndefined()
  const complete = [...steps, save('a')]
  expect(completionRequirements({ steps: complete }).unresolved).toBeUndefined()
  const previous = [save('b', 'other', 1)]
  expect(pendingActionContext({ prior: previous, steps: complete })?.imports).toMatchObject([{ result_id: 'other', remaining: 1 }])
  const uncertain = { ...bad, receipt: { ok: false } }
  expect(completionRequirements({ steps: [uncertain, save('a')] }).unresolved).toBe('incomplete')
})
