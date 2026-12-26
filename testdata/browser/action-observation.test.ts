import { afterEach, describe, expect, it, vi } from 'vitest'
const { read, evaluate, invoke } = vi.hoisted(() => ({ read: vi.fn(), evaluate: vi.fn(), invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../src/services/browser/appBrowser', () => ({ readBrowserPage: read }))
vi.mock('../../src/services/browser/eval', async () => ({
  ...await vi.importActual('../../src/services/browser/eval'), evalBrowserView: evaluate, waitMs: async () => {},
}))
import { attachActionSnapshot, observeAfterClick } from '../../src/services/browser/engine/wait'
import { rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

afterEach(() => vi.restoreAllMocks())
const prepare = () => {
  vi.clearAllMocks()
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now += 150)
  invoke.mockResolvedValue({ url: 'https://example.com' })
  evaluate.mockImplementation(async (_id: string, script: string) => script.includes('activeElement') ? '' : { ready: true, url: 'https://example.com' })
  rememberPageSnap('observation', { url: 'https://example.com', title: '', snapshot: '- checkbox "A" [ref=e1] [checked=false]', refs: [] })
}

describe('动作回执的实际观测', () => {
  it('同页点击后的加载状态消失后才读取一次正文，不重放点击', async () => {
    prepare()
    let checks = 0
    evaluate.mockImplementation(async (_id: string, script: string) => {
      if (script.includes('activeElement')) return ''
      expect(script).toContain('aria-busy')
      return { url: 'https://example.com', ready: true, busy: ++checks <= 9 }
    })
    read.mockImplementation(async () => ({ url: 'https://example.com', snapshot: checks > 9 ? '- item "新待办"' : '加载中' }))
    const seen = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(seen.snapshot).toContain('新待办')
    expect(seen).toMatchObject({ busyCleared: true, navigated: false, domChanged: true })
    expect(seen.hint).toContain('加载标记已消失')
    expect(seen.hint).toContain('只读')
    expect(checks).toBe(10)
    expect(read).toHaveBeenCalledTimes(1)
  })
  it.each([
    { url: 'https://example.com', busy: true, snapshot: '- status "更新中" [busy]' },
    { url: 'https://example.com', error: '快照已过期' },
    { url: 'https://example.com/profile', snapshot: '- heading "个人中心"' },
    { url: 'https://example.com', snapshot: '' },
  ])('加载标记消失后重新繁忙、读取失效、换页或无正文时不声称同页更新', async page => {
    prepare()
    let checks = 0
    evaluate.mockImplementation(async (_id: string, script: string) => script.includes('activeElement') ? ''
      : { url: 'https://example.com', ready: true, busy: ++checks === 1 })
    read.mockResolvedValue(page)
    const seen = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(seen.busyCleared).toBeUndefined()
    expect(seen.hint || '').not.toContain('加载标记已消失')
  })
  it('永久忙碌时给出只读提示，原来已忙的页面不重复延长等待', async () => {
    prepare()
    evaluate.mockResolvedValue({ url: 'https://example.com', ready: true, busy: true })
    const page = { url: 'https://example.com', title: '', snapshot: '- status "还在加载" [busy]', busy: true, refs: [] }
    read.mockResolvedValue(page)
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(result.busy).toBe(true)
    expect(result.busyCleared).toBeUndefined()
    expect(result.hint).toContain('不要重复点击')
    expect(evaluate.mock.calls.length).toBeLessThan(44)
    rememberPageSnap('observation', page)
    evaluate.mockClear()
    await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(evaluate.mock.calls.length).toBeLessThan(8)
  })
  it('等待时取消后不再读取或恢复引用', async () => {
    prepare()
    const controller = new AbortController()
    evaluate.mockImplementation(async () => {
      controller.abort()
      return { ready: true, url: 'https://example.com', busy: true }
    })
    await expect(observeAfterClick('observation', { ok: true }, 'https://example.com', undefined, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
  })
  it('重新编号但内容相同，不能报告 DOM 已改变', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- checkbox "A" [ref=e999] [checked=false]' })
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(result.domChanged).toBe(false)
    expect(result.busyCleared).toBeUndefined()
    expect(result.hint).toContain('最新 ref')
    expect(result.hint).not.toContain('已更新')
  })
  it('checked 的真实变化仍能被识别', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- checkbox "A" [ref=e999] [checked=true]' })
    expect((await observeAfterClick('observation', { ok: true }, 'https://example.com')).domChanged).toBe(true)
  })
  it('动作成功但读取失败，两种结果分开报告', async () => {
    prepare()
    read.mockResolvedValue({ error: 'CDP 绑定失败' })
    expect(await attachActionSnapshot('observation', { ok: true })).toMatchObject({ ok: true, snapshotError: 'CDP 绑定失败', snapshotStale: true })
  })
  it('文档失效后读取完整新页面，不再限定已经失效的旧 frame', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- iframe "新课程"\n  - button "章节" [ref=e1001]' })
    const result = await attachActionSnapshot('observation', { ok: false, requiresRefresh: true }, 'old-frame')
    expect(read).toHaveBeenLastCalledWith('observation', expect.objectContaining({ frame: undefined, acted: false, maxFrames: 8 }))
    expect(result.snapshot).toContain('e1001')
    expect(result.ok).toBe(false)
  })
})
