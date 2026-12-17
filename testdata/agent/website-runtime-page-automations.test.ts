// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { BrowserLoadState } from '../../src/services/browser/appBrowser'
import type { AutomaticPage } from '../../src/services/agent/websiteRuntime/automationScheduler'

const source = vi.hoisted(() => ({
  revision: '',
  load: vi.fn(),
  changed: vi.fn(),
  ensure: vi.fn(),
  run: vi.fn(),
  clear: vi.fn(),
}))
vi.mock('../../src/services/browser/appBrowser', () => ({
  listenBrowserLoad: async (listener: (event: BrowserLoadState) => void) => {
    source.load.mockImplementation(listener)
    return () => source.load.mockReset()
  },
}))
vi.mock('../../src/services/agent/websiteRepository', () => ({
  installedExperienceHost: (host: string) => source.revision && /(^|\.)academy\.example$/.test(host) ? 'academy.example' : '',
  ensureWebsiteRepository: source.ensure,
  websiteRepositoryHosts: async () => source.revision ? ['academy.example'] : [],
  websitePageAutomationTools: (host: string) => host === 'academy.example' && source.revision
    ? [{ name: 'browser_site_academy__sync', revision: source.revision }] : [],
  onWebsiteRepositoryChanged: (listener: (host: string) => void) => {
    source.changed.mockImplementation(listener)
    return () => source.changed.mockReset()
  },
}))
vi.mock('../../src/services/agent/websiteRuntime/observations', () => ({ clearWebsiteObservation: source.clear }))
vi.mock('../../src/services/agent/websiteRuntime/installedTool', () => ({ executeInstalledWebsiteTool: source.run }))
vi.mock('../../src/services/agent/websiteRuntime/hostTools', () => ({ executeWebsiteHostTool: vi.fn() }))
import { startWebsitePageAutomations } from '../../src/services/agent/websiteRuntime/pageAutomations'

const page: AutomaticPage = { browserId: 'tab', sessionId: 'chat', url: 'https://course.academy.example/test' }
const pages = ref<AutomaticPage[]>([])
const update = (revision: string) => {
  source.revision = revision
  source.changed('academy.example')
}
const tick = () => vi.advanceTimersByTimeAsync(400)
let stop: () => void
beforeEach(async () => {
  vi.useFakeTimers()
  source.revision = ''
  source.run.mockResolvedValue('{"ok":true,"result":{}}')
  pages.value = [{ ...page }]
  stop = await startWebsitePageAutomations(() => pages.value.map(row => ({ ...row })))
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('当前标签的自动任务与仓库就绪事件', () => {
  it('页面先加载，仓库后安装，无需刷新就补跑一次，相同版本的通知不重放', async () => {
    source.load({ id: 'tab', phase: 'finished', url: page.url })
    await tick()
    expect(source.run).not.toHaveBeenCalled()
    update('v1')
    update('v1')
    await tick()
    expect(source.run).toHaveBeenCalledExactlyOnceWith('browser_site_academy__sync', {},
      expect.objectContaining({ sessionId: 'chat' }), 'tab', { background: true })
    update('v1')
    await tick()
    expect(source.run).toHaveBeenCalledTimes(1)
    update('v2')
    await tick()
    expect(source.run).toHaveBeenCalledTimes(2)
  })

  it('同站的已加载页面各补一次，未加载完、已关闭和已换站的标签不运行旧任务', async () => {
    pages.value.push({ ...page, browserId: 'same' }, { ...page, browserId: 'closed' },
      { ...page, browserId: 'changed' }, { ...page, browserId: 'loading' })
    await tick()
    source.load({ id: 'loading', phase: 'started', url: page.url })
    pages.value = pages.value.filter(row => row.browserId !== 'closed').map(row =>
      row.browserId === 'changed' ? { ...row, url: 'https://other.example' } : row)
    await nextTick()
    update('v1')
    await tick()
    expect(source.run.mock.calls.map(call => call[3]).sort()).toEqual(['same', 'tab'])
    source.load({ id: 'loading', phase: 'finished', url: page.url })
    await tick()
    expect(source.run.mock.calls.map(call => call[3]).sort()).toEqual(['loading', 'same', 'tab'])
  })

  it('安装事件与页面初始化同时到达不会重放，卸载中止旧任务并清理本页展示', async () => {
    update('v1')
    source.ensure.mockImplementationOnce(async () => update('v1'))
    await tick()
    expect(source.run).toHaveBeenCalledOnce()
    const signal = source.run.mock.calls[0][2].abort as AbortSignal
    source.clear.mockClear()
    update('')
    expect(signal.aborted).toBe(true)
    expect(source.clear).toHaveBeenCalledWith('tab')
    await tick()
    expect(source.run).toHaveBeenCalledOnce()
    update('v2')
    await tick()
    expect(source.run).toHaveBeenCalledTimes(2)
  })

  it('旧页面的仓库读取晚到，不能覆盖新对话已订阅的版本或再次触发任务', async () => {
    let release!: () => void
    source.ensure.mockImplementationOnce(() => new Promise<void>(done => { release = done }))
    update('v1')
    await tick()
    pages.value = [{ ...page, sessionId: 'other-chat', url: 'https://other.example' }]
    await tick()
    expect(source.run).not.toHaveBeenCalled()
    source.clear.mockClear()
    release()
    await tick()
    update('v2')
    await tick()
    expect(source.clear).not.toHaveBeenCalled()
    expect(source.run).not.toHaveBeenCalled()
  })
})
