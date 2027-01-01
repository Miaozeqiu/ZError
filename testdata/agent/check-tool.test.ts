import { beforeEach, describe, expect, it, vi } from 'vitest'
const { setChecked, resolveRef } = vi.hoisted(() => ({ setChecked: vi.fn(), resolveRef: vi.fn() }))
vi.mock('../../src/services/browser/engine/act', () => ({ setCheckedByLocator: setChecked }))
vi.mock('../../src/services/browser/engine/refs', () => ({ resolveRefLocator: resolveRef }))
import { handleCheckTool } from '../../src/services/agent/tools/check'
import { createRunController } from '../../src/services/agent/core/controller'
import { ApprovalAbortedError, newRun } from '../../src/services/agent/core/run'

const checkedBatch = () => {
  const run = newRun('check-test')
  const controller = createRunController({
    run, changed: () => {}, checkpoint: async () => {}, browserId: () => 'b', signal: new AbortController().signal,
  })
  controller.state('running')
  return async (count = 1, guard?: Parameters<typeof handleCheckTool>[2]) => {
    const args = { items: Array.from({ length: count }, (_, i) => ({ selector: '#q' + i, checked: true })) }
    return JSON.parse(await controller.execute({ id: 'batch', name: 'browser_set_checked', arguments: JSON.stringify(args) },
      async () => JSON.stringify(await handleCheckTool('b', args, guard))))
  }
}

describe('batch checked states', () => {
  beforeEach(() => { setChecked.mockReset(); resolveRef.mockReset() })
  it('validates the whole batch before acting', async () => {
    const result = await handleCheckTool('b', { items: [{ selector: '.q1 input', checked: true }, { selector: '.q2 input' }] })
    expect(result).toMatchObject({ ok: false, dispatched: false })
    expect(setChecked).not.toHaveBeenCalled()
  })
  it('stale refs prevent partial writes', async () => {
    resolveRef.mockResolvedValue(null)
    const result = await handleCheckTool('b', { items: [{ selector: '.q1 input', checked: true }, { ref: 'e2', checked: true }] })
    expect(result).toMatchObject({ ok: false, dispatched: false })
    expect(setChecked).not.toHaveBeenCalled()
  })
  it.each([1, 2])('does not require verification when all %i items explicitly report no dispatch', async count => {
    const check = checkedBatch()
    if (count === 2) setChecked.mockResolvedValueOnce({ ok: true, checked: true, dispatched: false })
    setChecked.mockResolvedValueOnce({ ok: false, dispatched: false, reason: 'not_found' })
    const result = await check(count)
    expect(result).toMatchObject({ ok: false, dispatched: false })
    expect(result.results.at(-1)).toMatchObject({ index: count, dispatched: false, reason: 'not_found' })
    expect(result.resultUncertain).toBeUndefined()
    setChecked.mockResolvedValueOnce({ ok: true, checked: true, dispatched: true })
    expect((await check()).ok).toBe(true)
    expect(setChecked).toHaveBeenCalledTimes(count + 1)
  })
  it.each([
    { ok: true, dispatched: true },
    { ok: true },
    { ok: true, dispatched: false, clickDispatched: true },
  ])('retains the verification gate on partial or unknown dispatch %o', async first => {
    const check = checkedBatch()
    setChecked.mockResolvedValueOnce(first).mockResolvedValueOnce({ ok: false, dispatched: false, reason: 'not_found' })
    expect(await check(2)).toMatchObject({ ok: false, resultUncertain: true })
    expect(await check()).toMatchObject({ ok: false, reason: 'verification_required' })
    expect(setChecked).toHaveBeenCalledTimes(2)
  })
  it('does not clear an earlier dispatch when the next item is denied', async () => {
    const check = checkedBatch()
    setChecked.mockResolvedValueOnce({ ok: true, dispatched: true })
    const guard = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      ok: false, denied: true, dispatched: false, reason: 'agreement_declined', error: '用户已取消登录',
    })
    expect(await check(2, guard)).toMatchObject({ ok: false, reason: 'agreement_declined', resultUncertain: true })
    expect(await check()).toMatchObject({ ok: false, reason: 'verification_required' })
    expect(setChecked).toHaveBeenCalledOnce()
  })
  it('中止确认仅在整批都未派发时解除核验', async () => {
    const check = checkedBatch()
    const cancel = new ApprovalAbortedError()
    await expect(check(1, async () => { throw cancel })).rejects.toBe(cancel)
    expect(setChecked).not.toHaveBeenCalled()
    setChecked.mockResolvedValueOnce({ ok: true, dispatched: true })
    const guard = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(cancel)
    expect(await check(2, guard)).toMatchObject({ ok: false, resultUncertain: true })
    expect(await check()).toMatchObject({ reason: 'verification_required' })
    expect(setChecked).toHaveBeenCalledOnce()
  })
  it('keeps a thrown timeout uncertain even after an earlier no-op', async () => {
    const check = checkedBatch()
    setChecked.mockResolvedValueOnce({ ok: true, dispatched: false }).mockRejectedValueOnce(new Error('timeout'))
    expect(await check(2)).toMatchObject({ ok: false, resultUncertain: true })
    expect(await check()).toMatchObject({ ok: false, reason: 'verification_required' })
    expect(setChecked).toHaveBeenCalledTimes(2)
  })
  it('executes sequentially and stops on the first unconfirmed state', async () => {
    setChecked.mockResolvedValueOnce({ ok: true, checked: true, already: true }).mockResolvedValueOnce({ ok: false, error: 'state unchanged' })
    const result = await handleCheckTool('b', { items: [1,2,3].map(nth => ({ selector: '.q1 label', nth, checked: true })) })
    expect(result.ok).toBe(false)
    expect(setChecked).toHaveBeenCalledTimes(2)
    expect(result.results?.[0]).toMatchObject({ already: true, checked: true })
  })
  it('preserves scoped selectors, frames and requested false states', async () => {
    setChecked.mockResolvedValue({ ok: true, checked: false })
    expect((await handleCheckTool('b', { items: [{ selector: '#question-2 label', frame: 'cards', nth: 2, checked: false }] })).ok).toBe(true)
    expect(setChecked).toHaveBeenCalledWith('b', { by: 'css', value: '#question-2 label', frame: 'cards', nth: 2 }, false)
  })
  it('stops before another click when cancelled between items', async () => {
    setChecked.mockResolvedValue({ ok: true, checked: true })
    const guard = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('已停止'))
    const result = await handleCheckTool('b', { items: [1, 2].map(nth => ({ selector: 'label', nth, checked: true })) }, guard)
    expect(result.ok).toBe(false)
    expect(setChecked).toHaveBeenCalledTimes(1)
    expect(result.results?.[1]).toMatchObject({ ok: false, error: expect.stringContaining('已停止') })
  })
})
