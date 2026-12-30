// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

vi.mock('../../src/App.vue', () => ({ default: { render: () => null } }))
vi.mock('../../src/composables/useTheme', () => ({ initGlobalTheme: async () => {} }))
vi.mock('../../src/services/ui/workspaceEvents', () => ({ installWorkspaceEventBuffer: () => () => {} }))
vi.mock('../../src/services/agent/runtime', () => ({ startAgentRuntime: () => () => {} }))
vi.mock('../../src/services/agent/cursorBridge', () => ({ startCursorBridge: () => {} }))

it('页面加载后才启动也能拦截默认右键，保留组件事件和其他文档的右键', async () => {
  document.body.innerHTML = '<div id="app"></div><table><tr><td>作业</td></tr></table><div class="context-menu"><div class="menu-item">复制</div></div><iframe></iframe>'
  // 模拟异步初始化跨过 DOMContentLoaded，后续不会再次触发该事件。
  document.dispatchEvent(new Event('DOMContentLoaded'))
  await import('../../src/main')
  const click = (target: Element) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const cell = document.querySelector('td')!
  expect(click(cell)).toBe(true)
  const customMenu = vi.fn((event: Event) => event.stopPropagation())
  cell.addEventListener('contextmenu', customMenu)
  expect(click(cell)).toBe(true)
  expect(customMenu).toHaveBeenCalledOnce()
  expect(click(document.querySelector('.menu-item')!)).toBe(true)
  expect(click(document.querySelector('iframe')!.contentDocument!.body)).toBe(false)
})
