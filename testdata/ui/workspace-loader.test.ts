// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App } from 'vue'
import { defineWorkspace, warmWorkspaces } from '../../src/services/ui/workspaceLoader'

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('workspace preloading', () => {
  it('shares an in-flight preload with navigation, without mounting before a visit', async () => {
    const mounted = vi.fn()
    const page = { mounted, render: () => h('p', 'ready') }
    let resolve!: (value: { default: typeof page }) => void
    const load = vi.fn(() => new Promise<{ default: typeof page }>(done => { resolve = done }))
    const view = defineWorkspace(load)
    const warm = view.preload()
    const root = document.createElement('div')
    app = createApp({ render: () => h(view) })
    app.mount(root)
    expect(mounted).not.toHaveBeenCalled()
    resolve({ default: page })
    await warm
    await vi.waitFor(() => expect(root.textContent).toBe('ready'))
    expect(load).toHaveBeenCalledTimes(1)
    expect(mounted).toHaveBeenCalledTimes(1)
  })

  it('does not mount a warmed page and retries a failed preload on demand', async () => {
    const mounted = vi.fn()
    const load = vi.fn(async () => ({ default: { mounted, render: () => h('div') } }))
      .mockRejectedValueOnce(new Error('offline'))
    const view = defineWorkspace(load)
    await view.preload()
    await view.preload()
    await view.preload()
    expect(load).toHaveBeenCalledTimes(2)
    expect(mounted).not.toHaveBeenCalled()
    app = createApp({ render: () => h(view) })
    app.mount(document.createElement('div'))
    await vi.waitFor(() => expect(mounted).toHaveBeenCalledTimes(1))
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('loads one module per idle period and stops when disposed during a load', async () => {
    const idle = vi.fn()
    vi.stubGlobal('requestIdleCallback', idle)
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    const first = vi.fn(async () => {})
    const second = vi.fn(async () => {})
    const stop = warmWorkspaces([{ preload: first }, { preload: second }])
    expect(first).not.toHaveBeenCalled()
    idle.mock.calls[0][0]()
    expect(first).toHaveBeenCalledOnce()
    stop()
    await Promise.resolve()
    expect(second).not.toHaveBeenCalled()
    expect(idle).toHaveBeenCalledOnce()
  })

  it('yields between imports on browsers without idle callbacks', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestIdleCallback', undefined)
    const preload = vi.fn(async () => {})
    const stop = warmWorkspaces([{ preload }, { preload }, { preload }])
    await vi.advanceTimersToNextTimerAsync()
    expect(preload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersToNextTimerAsync()
    expect(preload).toHaveBeenCalledTimes(2)
    stop()
    await vi.runAllTimersAsync()
    expect(preload).toHaveBeenCalledTimes(2)
  })
})
