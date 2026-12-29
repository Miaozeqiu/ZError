import { expect, it } from 'vitest'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'
import { projectToolResult } from '../../src/services/model/toolResultProjection'

const blocked = { ok: true, observed: false, read_only: true, document_list_only: true,
  result: { status: 'blocked', message: '请先从列表选择记录' } }

function setup() {
  let state = newRun('test')
  let revision = 1
  const controller = createRunController({
    run: state, browserId: () => 'tab', signal: new AbortController().signal,
    changed: next => { state = next }, checkpoint: async () => {}, browserReadScope: () => ({ revision, url: 'https://demo.test/list' }),
  })
  controller.state('running')
  let index = 0
  const send = async (value: object, name = 'browser_site_demo__catalog') => {
    const id = 'step' + ++index
    return JSON.parse(await controller.execute({ name, id, arguments: JSON.stringify({ open_id: 'private-' + id }) },
      async () => JSON.stringify(value)))
  }
  return { controller, send, state: () => state, navigate: () => revision++ }
}

it('counts a legacy blocked receipt once per tool and stops rotating targets after three blocked rounds', async () => {
  const { controller, send, state } = setup()
  for (let i = 1; i <= 3; i++) {
    controller.roundStart()
    await send({ ok: true }, 'browser_package_read')
    const reply = await send(blocked)
    expect(reply).toMatchObject({ ok: true, observed: false, result: { noProgress: true }, recovery: { code: 'no_progress' } })
    expect(reply.observation_id).toBeUndefined()
    expect(state().usage).toMatchObject({ noProgress: i, failures: 0 })
    expect(controller.repeatedReadLimit()).toBe(i === 3)
    const clipped = projectToolResult(JSON.stringify({ ...reply, extra: 'x'.repeat(3000) }), 1100)
    expect(JSON.parse(clipped).recovery.code).toBe('no_progress')
  }
  expect(JSON.stringify(state())).not.toMatch(/private-|请先从列表/)
  await send({ ok: true, read_only: true, observed: true, result: { status: 'listed', items: [] } })
  expect(controller.repeatedReadLimit()).toBe(false)
  expect(state().usage.noProgress).toBe(0)
  controller.dispose()
})

it.each(['revision', 'result', 'action', 'batch', 'repository', 'mixed', 'write', 'observed'])(
  'a different context, an action or a single batch cannot exhaust the blocked round budget (%s)', async mode => {
    const { controller, send, navigate } = setup()
    for (let i = 0; i < 5; i++) {
      if (!i || mode !== 'batch') controller.roundStart()
      if (mode === 'revision') navigate()
      if (mode === 'action') await send({ ok: true }, 'browser_wait')
      await send({ ...blocked, observed: mode === 'observed', read_only: mode !== 'write',
        repository: { revision: mode === 'repository' ? String(i) : 'r1' },
        result: { ...blocked.result, message: mode === 'result' ? String(i) : 'same' } })
      if (mode === 'mixed') await send({ ok: true, snapshot: 'new ' + i }, 'browser_get_page')
      expect(controller.repeatedReadLimit()).toBe(false)
    }
    controller.dispose()
  })

it.each([{ loading: true }, { workflowPending: true }, { challenge: true }, { retryAfterMs: 500 },
  { loginRequired: true }, { loggedIn: false }, { status: 'pending' }, { status: 'listed', items: [] }])(
  'does not infer a stall for login, pending work, a real wait or an empty list %o', async flags => {
    const { controller, send, state } = setup()
    const reply = await send({ ...blocked, result: { ...blocked.result, ...flags } })
    expect(reply.recovery).toBeUndefined()
    expect(state().usage.noProgress || 0).toBe(0)
    controller.dispose()
  })

it('distinguishes a missing page from a search with an observed negative result', async () => {
  const { controller, send } = setup()
  const row = { ...blocked, result: { status: 'not_found' } }
  expect((await send(row)).result.noProgress).toBe(true)
  expect((await send({ ...row, observed: true })).result.noProgress).toBeUndefined()
  expect((await send(row, 'browser_get_page')).result.noProgress).toBeUndefined()
  controller.dispose()
})
