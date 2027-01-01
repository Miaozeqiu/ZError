import { afterEach, describe, expect, it, vi } from 'vitest'
const { loginWritten, page } = vi.hoisted(() => ({ loginWritten: vi.fn(() => false), page: vi.fn() }))
vi.mock('../../src/services/browser/engine/loginFrame', () => ({ hasWrittenLogin: loginWritten }))
vi.mock('../../src/services/browser/engine/pageSnap', () => ({ cachedPageSnap: page }))
const { evaluate, current } = vi.hoisted(() => ({ evaluate: vi.fn(), current: { url: 'https://example.com' } }))
vi.mock('../../src/services/browser/eval', () => ({ evalBrowserViewMainIdle: evaluate, evalBrowserViewInFrame: evaluate, withSameFrames: (s: string) => s }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => current.url }))
vi.mock('../../src/services/browser/engine', () => ({ isWaitTruthy: Boolean, waitForResponse: vi.fn() }))
vi.mock('../../src/services/platform/panelAccess', () => ({ chapterStateFor: () => null, packAgentPanel: () => null, videoWatchFor: () => null }))
import { hasAgentWait, runAgentWait, wakeAgentWait } from '../../src/services/agent/agentWait'
afterEach(() => vi.restoreAllMocks())

describe('等待条件的真实结果', () => {
  it.each(['document.title = "changed"', 'document.querySelector("input").value = "draft"', 'window.unknown()'])('等待不执行写入或无法确认为只读的表达式 %s', async fn => {
    evaluate.mockClear().mockResolvedValue(true)
    const result = await runAgentWait({ sessionId: 'effect', browserId: 'tab', seconds: 1, until: 'fn', fn, wait: vi.fn() })
    expect(result).toMatchObject({ ok: false, reason: 'invalid' })
    expect(evaluate).not.toHaveBeenCalled()
    expect(hasAgentWait('effect')).toBe(false)
  })

  it('等待期间进入受保护登录页，在下一次执行前停止脚本轮询', async () => {
    evaluate.mockClear().mockResolvedValueOnce(false).mockResolvedValue(true)
    const wait = vi.fn(async () => { loginWritten.mockReturnValueOnce(true) })
    const result = await runAgentWait({ sessionId: 'turned', browserId: 'tab', seconds: 1, until: 'fn', frame: 'sub', fn: 'document.title', wait })
    expect(result).toMatchObject({ ok: false, reason: 'invalid', hint: expect.stringContaining('登录') })
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(hasAgentWait('turned')).toBe(false)
  })

  it('受保护快照禁止脚本等待，允许普通 URL 等待', async () => {
    evaluate.mockClear().mockResolvedValue(true)
    page.mockReturnValueOnce({ protectedSnapshot: true, url: current.url })
    const input = { sessionId: 'protected', browserId: 'tab', seconds: 1, wait: vi.fn() }
    expect(await runAgentWait({ ...input, until: 'fn', fn: 'document.title' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(await runAgentWait({ ...input, until: 'url', url: current.url })).toMatchObject({ ok: true, reason: 'url' })
    expect(evaluate).not.toHaveBeenCalled()
  })
  it.each([
    ['https://example.com/search?q=a+b', 'q=a+b', true],
    ['https://example.com/search?q=aaab', 'q=a+b', false],
    ['https://example.com/[2]/view', '[2]/view', true],
    ['https://example.com/2/view', '[2]/view', false],
    ['https://example.com/books/5$?a=1', '5$', true],
    ['https://else.example/?next=https://example.com/books', 'https://example.com/books', false],
    ['https://example.com/books?item=11', 'https://example.com/books?item=1', false],
    ['https://example.com/books?page=2#item', 'https://example.com/books', true],
  ])('等待网址按明确的地址或字面片段匹配 %s %s', async (url, want, ok) => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    current.url = url
    const result = await runAgentWait({ sessionId: 'url', browserId: 'tab', seconds: 1, until: 'url', url: want, wait: async ms => { now += ms } })
    expect(result).toMatchObject({ ok, reason: ok ? 'url' : 'timeout' })
  })

  it('只变更 hash 的实际跳转能够结束等待', async () => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    current.url = 'https://example.com/#/home'
    const result = await runAgentWait({ sessionId: 'spa', browserId: 'tab', seconds: 2, until: 'url', url: '#/list',
      wait: async ms => { now += ms; current.url = 'https://example.com/#/list' } })
    expect(result).toMatchObject({ ok: true, reason: 'url', url: current.url })
    expect(result.already).not.toBe(true)
  })

  it.each(['url', 'selector', 'fn', 'response'])('遗漏 %s 的必填条件时不空等', async until => {
    const wait = vi.fn(async () => { throw new Error('不应轮询') })
    const result = await runAgentWait({ sessionId: 'missing', browserId: 'tab', seconds: 1, until, wait })
    expect(result).toMatchObject({ ok: false, reason: 'invalid', waited: 0, hint: expect.stringContaining(until) })
    expect(wait).not.toHaveBeenCalled()
    expect(hasAgentWait('missing')).toBe(false)
  })

  it('用户中止等待时保留失败状态和终止原因', async () => {
    const result = await runAgentWait({ sessionId: 'cancel', browserId: 'tab', until: 'panel', seconds: 2,
      wait: async () => { wakeAgentWait('cancel', { reason: 'timeout', hint: '已终止' }) } })
    expect(result).toMatchObject({ ok: false, reason: 'timeout', hint: '已终止' })
    expect(hasAgentWait('cancel')).toBe(false)
  })

  it('到达超时不再回报成功，且清理等待记录', async () => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    evaluate.mockResolvedValue(false)
    const result = await runAgentWait({ sessionId: 'timeout', browserId: 'tab', seconds: 1, until: 'idle', wait: async ms => { now += ms } })
    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
    expect(hasAgentWait('timeout')).toBe(false)
  })
  it('已满足条件仍正常返回成功', async () => {
    evaluate.mockResolvedValue(true)
    const result = await runAgentWait({ sessionId: 'ready', browserId: 'tab', seconds: 1, until: 'fn', fn: 'true', wait: async () => {} })
    expect(result).toMatchObject({ ok: true, reason: 'fn' })
  })
})
