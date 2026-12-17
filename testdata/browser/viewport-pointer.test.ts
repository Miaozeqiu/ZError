import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hoverScreenshotPoint, rememberPointerScreenshot } from '../../src/services/browser/engine/pointer'
import { rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { withBrowserAutomation } from '../../src/services/browser/control'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const viewport = {
  url: 'https://example.org/', document: '42', width: 1920, height: 1080,
  scrollX: 0, scrollY: 20, dpr: 2, scale: 1, offsetX: 0, offsetY: 0,
}

describe('按截图移动浏览器鼠标', () => {
  beforeEach(() => invoke.mockReset())

  it('只向选中的标签发送一次原生移动，保留操作权代次', async () => {
    invoke.mockResolvedValue({ ok: true, input: 'native' })
    await withBrowserAutomation('pointer-tab', 7, async () => {
      const id = rememberPointerScreenshot('pointer-tab', 'task', viewport)
      const point = { screenshot_id: id, x: 900, y: 20 }
      expect(await hoverScreenshotPoint('pointer-tab', 'task', point)).toMatchObject({ ok: true, input: 'native' })
      expect(await hoverScreenshotPoint('pointer-tab', 'task', point)).toMatchObject({ reason: 'stale', dispatched: false })
      expect(invoke).toHaveBeenCalledExactlyOnceWith('browser_protocol', {
        id: 'pointer-tab', op: 'hover_at', args: { x: 900, y: 20, viewport }, expectedEpoch: 7,
      })
    })
  })

  it('拒绝其他会话、过期观察、越界坐标和已经接管的截图', async () => {
    const id = rememberPointerScreenshot('stale-tab', 'task', viewport)
    const point = { screenshot_id: id, x: 500, y: 500 }
    expect(await hoverScreenshotPoint('other-tab', 'task', point)).toMatchObject({ reason: 'stale' })
    expect(await hoverScreenshotPoint('stale-tab', 'other-task', point)).toMatchObject({ reason: 'stale' })
    expect(await hoverScreenshotPoint('stale-tab', 'task', { ...point, x: 1000 })).toMatchObject({ reason: 'invalid' })
    expect(await withBrowserAutomation('stale-tab', 8, () => hoverScreenshotPoint('stale-tab', 'task', point))).toMatchObject({ reason: 'stale' })
    rememberPageSnap('stale-tab', { url: viewport.url, title: '', snapshot: '', refs: [] })
    expect(await hoverScreenshotPoint('stale-tab', 'task', point)).toMatchObject({ reason: 'stale' })
    expect(rememberPointerScreenshot('zoomed-tab', 'task', { ...viewport, scale: 2 })).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
  })
})
