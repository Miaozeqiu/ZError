import { describe, expect, it } from 'vitest'
import { completionRequirements, budgetSummary, canReviewFinalReply, createTaskCompletionCheck, currentTaskFinish, type CompletionStep } from '../../src/services/agent/taskCompletion'
import { newRun } from '../../src/services/agent/core/run'
import { applyBrowserTodo } from '../../src/services/agent/browserTodo'
import type { AgentTodoItem } from '../../src/services/agent/chatTypes'

const pending = (): AgentTodoItem[] => [{ id: 't1', text: '核对提交回执', status: 'pending' }]
const step = (name: string, result: unknown = {}, id = name): CompletionStep => ({ id, name, status: 'done', result: JSON.stringify(result) })
const finish = (status = 'done') => step('browser_finish', { ok: true, finished: true, status })

describe('task completion boundary', () => {
  it('只读脚本可直接答复，写入、未知调用和不完整的回执需要收尾核对', () => {
    for (const [args, active] of [
      [JSON.stringify({ script: 'return document.title' }), false],
      [JSON.stringify({ script: 'document.title = "draft"' }), true],
      [JSON.stringify({ script: 'window.myAction()' }), true],
      ['{"script":', true],
    ] as const) {
      const steps = [{ ...step('browser_eval', { ok: true }), arguments: args }]
      expect(createTaskCompletionCheck(() => ({ todos: [], steps })).active).toBe(active)
    }
  })
  it('额度汇报只采纳当前标签已观察的列表，未确认的操作优先，网页正文不能进入提示', () => {
    const read = step('browser_site_demo__list', { ok: true, read_only: true, observed: true, observed_browser_id: 'tab',
      observation_id: 'record', result: { items: [{ title: '私有页面内容' }], page: 2, has_next_page: true } }, 'record')
    const state = { steps: [read], browserId: 'tab', todos: [] }
    expect(budgetSummary(state)).toContain('第 2 页')
    expect(budgetSummary(state)).not.toContain('私有页面内容')
    expect(budgetSummary({ ...state, browserId: 'other' })).toBeUndefined()
    expect(budgetSummary({ ...state, steps: [read, step('browser_navigate')] })).toBeUndefined()
    expect(budgetSummary({ ...state, steps: [{ ...read, id: 'different' }] })).toBeUndefined()
    const run = newRun('partial')
    run.operations.push({ id: 'old', browserId: 'tab', tool: 'browser_click', at: 1, sequence: 1, state: 'uncertain' })
    expect(budgetSummary(state, run)).toContain('未确认结果')
    expect(budgetSummary(state, run)).not.toContain('第 2 页')
  })

  it('本地部分入库只报告该批次仍待处理的数量', () => {
    const save = step('save_questions', { result_id: 'private-id', complete: false, total: 10, total_saved: 4, remaining: 6 })
    const text = budgetSummary({ steps: [save], todos: [], goalText: '导入这份文件到题库' })
    expect(text).toContain('6 道题待入库')
    expect(text).not.toContain('private-id')
  })
  it('核对自然回复前排除等待、未通过的挑战、切换标签和失败的后续观察', () => {
    const ok = step('browser_click', { ok: true })
    for (const steps of [
      [step('browser_login', { ok: true, loggedIn: false })],
      [step('browser_site_demo__catalog', { ok: true, observed: true, result: { noProgress: true } })],
      [step('browser_play', { ok: true, watching: true })],
      [ok, step('browser_select_tab', { ok: true })],
      [ok, step('browser_get_page', { ok: false })],
      [ok, step('browser_finish', { ok: false })],
    ]) expect(canReviewFinalReply({ todos: [], steps })).toBe(false)
    expect(canReviewFinalReply({ todos: [], steps: [ok, step('browser_get_page', { ok: true })] })).toBe(true)
  })
  it('ordinary questions and read-only page questions can return without a finish tool', () => {
    for (const steps of [[], [step('web_search')], [step('browser_get_page')]]) {
      const check = createTaskCompletionCheck(() => ({ todos: [], steps }))
      expect(check.beforeComplete(79)).toBeUndefined()
      expect(check.outcome).toBeUndefined()
    }
  })
  it('pending steps block a plain reply and even an incorrectly accepted done receipt', () => {
    const check = createTaskCompletionCheck(() => ({ todos: pending(), steps: [finish()] }))
    expect(check.beforeComplete(79)).toContain('核对提交回执')
    expect(check.outcome).toBe('incomplete')
  })
  it('checking every box does not replace a browser completion receipt', () => {
    const check = createTaskCompletionCheck(() => ({ todos: pending().map(item => ({ ...item, status: 'done' })), steps: [step('browser_todo')] }))
    expect(check.beforeComplete(79)).toContain('browser_finish')
  })
  it('a rejected finish cannot be bypassed by switching to plain text or by using an older success', () => {
    const state = { todos: [], steps: [finish(), step('browser_finish', { ok: false, finished: false }, 'rejected')] }
    expect(currentTaskFinish(state)).toBeUndefined()
    expect(createTaskCompletionCheck(() => state).beforeComplete(5)).toContain('收尾被拒绝')
  })
  it('new browser work, reopened todo, or a running tool invalidate a previous receipt', () => {
    for (const next of [step('browser_click'), step('browser_todo'), { ...step('browser_get_page'), status: 'running' }]) {
      expect(currentTaskFinish({ todos: [], steps: [finish(), next] })).toBeUndefined()
    }
  })
  it('allows valid completion or an explicit blocked outcome while preserving pending steps', () => {
    for (const status of ['done', 'blocked']) {
      const state = { todos: status === 'done' ? [] : pending(), steps: [finish(status)] }
      const check = createTaskCompletionCheck(() => state)
      expect(check.beforeComplete(0)).toBeUndefined()
      expect(check.outcome).toBe(status === 'done' ? 'completed' : 'blocked')
    }
  })
  it('limits repeated prose without progress and respects the model-round budget', () => {
    const state = { todos: pending(), steps: [] as CompletionStep[] }
    const check = createTaskCompletionCheck(() => state)
    expect(check.beforeComplete(4)).toBeTruthy()
    expect(check.beforeComplete(3)).toBeTruthy()
    expect(() => check.beforeComplete(2)).toThrow(/连续只输出说明/)
    expect(() => createTaskCompletionCheck(() => state).beforeComplete(0)).toThrow(/次数上限/)
    expect(state.todos[0].status).toBe('pending')
  })
  it('resets the no-progress counter after actual tool execution', () => {
    const state = { todos: pending(), steps: [] as CompletionStep[] }
    const check = createTaskCompletionCheck(() => state)
    check.beforeComplete(10); check.beforeComplete(9)
    state.steps.push(step('browser_get_page'))
    expect(check.beforeComplete(8)).toBeTruthy()
    expect(check.beforeComplete(7)).toBeTruthy()
    state.todos[0].status = 'done'; state.steps.push(finish())
    expect(check.beforeComplete(0)).toBeUndefined()
  })
  it('applies the same no-progress limit to monitor-loss continuation hints', () => {
    const check = createTaskCompletionCheck(() => ({ todos: [], steps: [step('browser_watch')] }))
    expect(check.beforeComplete(8, '监控已丢失，先处理')).toContain('监控已丢失')
    check.beforeComplete(7, '监控已丢失，先处理')
    expect(() => check.beforeComplete(6, '监控已丢失，先处理')).toThrow(/未继续执行/)
  })
})

describe('task list integrity', () => {
  it('never falls back to another pending item for an incorrect explicit target or status', () => {
    for (const args of [{ id: 'missing' }, { index: 99 }, { index: 1.5 }, { text: '提交' }, { status: 'finished' }]) {
      const result = applyBrowserTodo(pending(), { action: 'check', ...args })
      expect(result.ok).toBe(false)
      expect(result.todos[0].status).toBe('pending')
    }
  })
  it('requires a reason when cancelling or replacing unfinished work', () => {
    for (const args of [{ action: 'clear' }, { action: 'set', items: ['跳过原目标'] }, { action: 'check', status: 'cancelled' }]) {
      expect(applyBrowserTodo(pending(), args).ok).toBe(false)
    }
    expect(applyBrowserTodo(pending(), { action: 'check', status: 'cancelled', reason: '用户已取消提交，只需保存' }).todos[0])
      .toMatchObject({ status: 'cancelled', reason: '用户已取消提交，只需保存' })
  })
  it('does not drop earlier or later tasks when the list reaches its limit', () => {
    const todos = Array.from({ length: 12 }, (_, index) => ({ id: String(index), text: `任务${index}`, status: 'pending' as const }))
    const added = applyBrowserTodo(todos, { action: 'add', text: '第13项' })
    expect(added).toMatchObject({ ok: false, todos })
    expect(applyBrowserTodo([], { action: 'set', items: [...todos.map(item => item.text), '第13项'] }).ok).toBe(false)
  })
  it('assigns distinct ids to rapid additions so checking one cannot complete another', () => {
    const one = applyBrowserTodo([], { action: 'add', text: '第一项' })
    const two = applyBrowserTodo(one.todos, { action: 'add', text: '第二项' })
    expect(new Set(two.todos.map(item => item.id)).size).toBe(2)
    const checked = applyBrowserTodo(two.todos, { action: 'check', id: two.todos[0].id })
    expect(checked.todos.map(item => item.status)).toEqual(['done', 'pending'])
  })
})

it('续传成功只解除相同解析批次的失败，其他工具的成功不能覆盖', () => {
  const state = { todos: [], steps: [step('save_questions', { result_id: 'a', remaining: 2, complete: false })] }
  const check = createTaskCompletionCheck(() => state)
  state.steps.push(step('save_questions', { result_id: 'b', remaining: 0, complete: true }), finish())
  check.beforeComplete(10)
  expect(check.outcome).toBe('incomplete')
  state.steps.push(step('save_questions', { result_id: 'a', remaining: 0, complete: true }))
  check.beforeComplete(10)
  expect(check.outcome).toBe('completed')
})

it('另一个网站的登录成功不能覆盖本站的失败，同站重试成功后才允许结束', () => {
  const login = (site: string, loggedIn: boolean) =>
    step('browser_site_' + site + '__login', { ok: true, repository: { id: site }, result: { loggedIn } })
  const state = { todos: [], steps: [login('school', false), login('other', true)] }
  expect(canReviewFinalReply(state)).toBe(false)
  state.steps.push(login('school', true))
  expect(canReviewFinalReply(state)).toBe(true)
})

it('只在用户明确替换目标时解除旧批次，补充方式、否定放弃均保留上下文', async () => {
  const { recoveryMode } = await import('../../src/services/agent/taskGoals')
  expect(recoveryMode('继续')).toBe('resume')
  expect(recoveryMode('改用逐题识别', true)).toBe('resume')
  expect(recoveryMode('继续，不要放弃第一份')).toBe('resume')
  expect(recoveryMode('继续，不要跳过任何章节')).toBe('resume')
  expect(recoveryMode('继续，不要只做第二个')).toBe('resume')
  expect(recoveryMode('继续，但第一份剩余题不用导入了，只导入第二份。')).toBe('replace')
  expect(recoveryMode('只做第二个', true)).toBe('replace')
  expect(recoveryMode('换个任务')).toBe('replace')
  expect(recoveryMode('你好')).toBe('new')
})

it.each(['帮我把作业做了', '把剩余作业全部搞定', '完成当前任务', '帮我把作业做完'])('负向回执不依赖用户的具体措辞 %s', goalText => {
  const result = step('browser_site_demo__work', { ok: true, observed: true, result: { complete: false } })
  expect(completionRequirements({ goalText, steps: [result] }).packagePending).toBe(true)
})
