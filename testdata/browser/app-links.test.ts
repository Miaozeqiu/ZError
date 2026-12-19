// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openUrl } from '@tauri-apps/plugin-opener'
import { openAppLink } from '../../src/services/app/openAppLink'

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }))

function click(target: string, href: string, init: MouseEventInit = {}, cancelled = false) {
  const link = document.createElement('a')
  link.target = target
  link.href = href
  const icon = link.appendChild(document.createElement('span'))
  const event = new MouseEvent('click', { button: 0, cancelable: true, ...init })
  vi.spyOn(event, 'composedPath').mockReturnValue([icon, link, window])
  if (cancelled) event.preventDefault()
  openAppLink(event)
  return event.defaultPrevented
}

describe('应用界面外链', () => {
  afterEach(() => { vi.clearAllMocks() })
  it('应用链接和组合键交给系统一次', () => {
    expect(click('_blank', 'https://example.org/docs')).toBe(true)
    expect(openUrl).toHaveBeenCalledWith('https://example.org/docs')
    expect(click('', 'http://example.org/', { ctrlKey: true })).toBe(true)
    expect(click('', 'https://example.org/', { shiftKey: true })).toBe(true)
    expect(openUrl).toHaveBeenCalledTimes(3)
  })
  it('保留普通点击、已处理点击和受限协议的行为', () => {
    expect(click('', 'https://example.org/')).toBe(false)
    expect(click('_blank', 'file:///C:/a')).toBe(false)
    expect(click('_blank', 'javascript:void(0)')).toBe(false)
    expect(click('_blank', 'https://example.org/', { button: 2 })).toBe(false)
    click('_blank', 'https://example.org/', {}, true)
    expect(openUrl).not.toHaveBeenCalled()
  })
})
