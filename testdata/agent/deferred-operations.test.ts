import { expect, it, vi } from 'vitest'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun, type RunCheckpoint } from '../../src/services/agent/core/run'
import { startTurnRun, turnRecovery } from '../../src/services/agent/turnContext'
import { recoveryMode } from '../../src/services/agent/taskGoals'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'

const call = (id: string, name: string, args = {}) => ({ id, name, arguments: JSON.stringify(args) })
const message = (run: RunCheckpoint): AgentChatMessage => ({
  id: run.id, role: 'assistant', status: run.status === 'completed' ? 'done' : 'stopped', content: '', steps: [], run,
})
function fixture(initial: RunCheckpoint, tab = 'source') {
  let current = initial
  const controller = createRunController({
    run: initial, changed: run => { current = run }, browserId: () => tab,
    signal: new AbortController().signal, checkpoint: async () => {},
  })
  controller.state('running')
  return { controller, current: () => current, select: (id: string) => { tab = id } }
}

async function interrupted() {
  const first = fixture({ ...newRun('first'), goalMessageId: 'original' })
  await first.controller.execute(call('lost', 'browser_click'), async () => '{"ok":false,"dispatched":true,"error":"network"}')
  first.controller.state('blocked')
  const run = first.current()
  expect(run.operations[0].state).toBe('uncertain')
  return run
}

it('一轮本地提问及重启后，不说“继续”直接重发也须核实原标签回执', async () => {
  const first = await interrupted()
  const local = fixture(startTurnRun('local', 'question', turnRecovery([message(first)], recoveryMode('本地有哪些目录'))))
  expect(local.current().recoveredFrom).toBeUndefined()
  expect(local.current().goalMessageId).toBe('question')
  await local.controller.execute(call('dirs', 'list_folders'), async () => '{"ok":true}')
  expect(local.controller.beforeComplete()).toBeUndefined()
  await local.controller.finish('completed')
  const restored = JSON.parse(JSON.stringify(message(local.current())))
  const next = fixture(startTurnRun('next', 'u3', turnRecovery([restored], recoveryMode('保存这份草稿'))))
  const send = vi.fn(async () => '{"ok":true}')
  const click = () => next.controller.execute(call('repeat', 'browser_click'), send)
  expect(JSON.parse(await click())).toMatchObject({ ok: false, dispatched: false })
  expect(next.current().operations).toMatchObject([{ id: first.operations[0].id, state: 'uncertain' }])
  expect(next.current().deferredOperations).toBeUndefined()
  await next.controller.execute(call('page', 'browser_get_page'), async () =>
    JSON.stringify({ url: 'https://example.org/edit', snapshot: '草稿尚未保存' }))
  expect(JSON.parse(await click()).ok).toBe(false)
  expect(send).not.toHaveBeenCalled()
  const verify = await next.controller.execute(call('verify', 'browser_verify_operation', {
    operation_id: first.operations[0].id, observation_id: 'page', outcome: 'not_completed', evidence: '草稿尚未保存',
  }), send)
  expect(JSON.parse(verify).ok).toBe(true)
  await click()
  expect(send).toHaveBeenCalledOnce()
  expect(first.operations[0].state).toBe('uncertain')
})

it('只拦原标签，切换目标不继承旧的业务身份，同一任务恢复仍按原检查点核对', async () => {
  const first = await interrupted()
  const start = (text: string) => startTurnRun('next', 'new', turnRecovery([message(first)], recoveryMode(text)))
  const changed = start('换个任务')
  expect(changed).toMatchObject({ goalMessageId: 'new', needsObservation: true, operations: [{ state: 'uncertain' }] })
  expect(changed.recoveredFrom).toBeUndefined()
  const resumed = start('继续，快点')
  expect(resumed).toMatchObject({ goalMessageId: 'original', recoveredFrom: 'first', operations: [{ state: 'uncertain' }] })
  expect(resumed.deferredOperations).toBeUndefined()
  const other = fixture(start('查看另外一个页面'), 'other')
  await other.controller.execute(call('read', 'browser_get_page'), async () => '{"snapshot":"新任务"}')
  expect(other.controller.beforeComplete()).toBeUndefined()
  expect(other.current().deferredOperations).toHaveLength(1)
  other.select('source')
  const send = vi.fn(async () => '{"ok":true}')
  await other.controller.execute(call('replay', 'browser_click'), send)
  expect(send).not.toHaveBeenCalled()
  expect(other.current().observation).toBeUndefined()
})
