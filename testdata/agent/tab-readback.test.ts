import { describe, expect, it, vi } from 'vitest'
import { createTabReadback, verifiedPopupReturn } from '../../src/services/agent/tabReadback'
import { canReviewFinalReply } from '../../src/services/agent/taskCompletion'
import { createHostToolRunner } from '../../src/services/agent/hostToolRunner'
import { pageExcerpts } from '../../src/services/model/browserEvidence'

const url = 'https://fixtures.example/list'
const detail = 'https://fixtures.example/event'
const active = () => ({ id: 'child', url: detail, revision: 4 })
const urlOf = (id: string) => (id === 'child' ? detail : url)
const click = { name: 'browser_click', id: 'open' }
const receipt = { ok: true, tabChanged: true, popupNavigation: { call: 'open', from: 'origin', to: 'child' } }
const back = { name: 'browser_select_tab', id: 'back' }
const selected = { ok: true, browser_id: 'origin' }
const read = (id: string) => ({
  snapshot: '- text "新数据 ' + id + '"',
  observed_browser_id: id,
  observed_at: Date.now(),
  observation_id: id + '-read',
  url: urlOf(id),
})
const step = (name: string, id: string, result: object) => ({ name, id, status: 'done', result: JSON.stringify(result) })

describe('宿主跨标签读取', () => {
  it('仅附带新标签的公开正文，回到来源后重新获取最新内容', async () => {
    const tab = active()
    const follow = createTabReadback(() => tab, urlOf)
    const load = vi.fn(async id => ({
      ...read(id),
      refs: ['locator'],
      frames: [{ url: 'discard' }],
      snapshot: read(id).snapshot + '\n- textbox "关键词" [ref=e4] value="输入内容"',
    }))
    const first = JSON.parse((await follow(click, receipt, load))!)
    expect(first).toMatchObject({ tabChanged: true, selectedPage: { url: detail, observed_browser_id: 'child' } })
    expect(first.selectedPage).not.toHaveProperty('refs')
    expect(first.selectedPage).not.toHaveProperty('frames')
    expect(first.selectedPage.snapshot).toContain('[ref=e4]')
    expect(first.selectedPage.snapshot).not.toContain('输入内容')
    expect(pageExcerpts(first).map(o => o.text)).toEqual(['新数据 child'])
    Object.assign(tab, { id: 'origin', url })
    const next = JSON.parse((await follow(back, selected, load))!)
    expect(pageExcerpts(next).map(o => o.text)).toEqual(['新数据 origin'])
    expect(await follow(back, selected, load)).toBeUndefined()
    expect(load.mock.calls).toEqual([['child'], ['origin']])
  })

  it.each([
    'unknown',
    'different origin',
    'wrong target',
    'denied',
    'revision',
    'switched',
    'stale',
    'busy',
    'sensitive',
    'unverified',
  ])('不在 %s 时附带页面', async mode => {
    const tab = active()
    const follow = createTabReadback(() => tab, urlOf)
    if (mode === 'different origin') tab.url = 'https://other.example/'
    const load = vi.fn(async id => {
      if (mode === 'revision') tab.revision++
      if (mode === 'switched') tab.id = 'changed'
      return {
        ...read(id),
        snapshotStale: mode === 'stale',
        busy: mode === 'busy',
        sensitive: mode === 'sensitive',
        observation_id: mode === 'unverified' ? undefined : 'approved',
      }
    })
    expect(
      await follow(
        click,
        {
          ...receipt,
          denied: mode === 'denied',
          popupNavigation:
            mode === 'unknown' ? undefined : { ...receipt.popupNavigation, to: mode === 'wrong target' ? 'other' : 'child' },
        },
        load,
      ),
    ).toBeUndefined()
    if (['unknown', 'different origin', 'wrong target', 'denied'].includes(mode)) expect(load).not.toHaveBeenCalled()
  })

  it('宿主补读和普通工具共用执行、工具定义与记录，外层回执只写入一次模型历史', async () => {
    const executeTool = vi.fn(async () => JSON.stringify(read('child')))
    const onTurnTranscript = vi.fn(),
      onEvent = vi.fn()
    const run = createHostToolRunner(
      {
        executeTool,
        onTurnTranscript,
        onEvent,
        tools: [
          { type: 'function', function: { name: 'browser_get_page', parameters: { type: 'object', properties: {} } } },
        ],
      },
      'answer',
    )
    await run('browser_get_page', {}, 'child')
    expect(executeTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'browser_get_page', hostReadTab: 'child' }))
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['tool_start', 'tool_end'])
    expect(onTurnTranscript).not.toHaveBeenCalled()
    await run('browser_get_page', {})
    expect(onTurnTranscript).toHaveBeenCalledOnce()
    executeTool.mockRejectedValueOnce(new Error('network'))
    expect(await run('browser_get_page', {}, 'child')).toMatchObject({ ok: false, requiresRefresh: true })
    expect(onEvent.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'tool_end',
      name: 'browser_get_page',
      error: expect.any(String),
    })
    expect(onTurnTranscript).toHaveBeenCalledOnce()
  })

  it('自然语言回答通过普通收尾门槛仍须新标签和来源标签的本轮证据', () => {
    const steps = [
      step(click.name, click.id, receipt),
      step('browser_get_page', 'child-read', read('child')),
      step(back.name, back.id, selected),
      step('browser_get_page', 'origin-read', read('origin')),
    ]
    const state = { steps, todos: [], browserId: 'origin', url, goalText: '看看通知里的人名，回到原标签告诉我还剩几条。' }
    expect(canReviewFinalReply(state)).toBe(true)
    expect(canReviewFinalReply({ ...state, reviewRequested: true })).toBe(false)
    expect(verifiedPopupReturn(steps, 'origin', url, Date.now() + 130000)).toBe(false)
    for (const args of [
      { observed_browser_id: 'origin' },
      { observation_id: 'fake' },
      { url: 'https://other.example/detail' },
      { busy: true },
      { snapshotStale: true },
      { resultUncertain: true },
      { protectedSnapshot: true },
      { pendingOperations: [{ id: 'write' }] },
    ]) {
      const bad = steps.slice()
      bad[1] = step('browser_get_page', 'child-read', { ...read('child'), ...args })
      expect(canReviewFinalReply({ ...state, steps: bad })).toBe(false)
    }
    expect(canReviewFinalReply({ ...state, steps: steps.slice(0, -1) })).toBe(false)
    expect(canReviewFinalReply({ ...state, steps: [steps[0], ...steps.slice(2)] })).toBe(false)
    expect(canReviewFinalReply({ ...state, steps: [...steps, step('browser_eval', 'eval', {})] })).toBe(false)
  })
})
