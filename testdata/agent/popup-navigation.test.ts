import { describe, expect, it, vi } from 'vitest'
import { capturePopupNavigation, rememberSitePopup } from '../../src/services/agent/websiteRuntime/popupReturn'
import { cachedPageSnap, invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { popupDestinations, type PageRef } from '../../src/services/browser/engine/refs'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'

const url = 'https://example.com/list'
const details = 'https://example.com/details?opaque=private'

describe('新标签导航回执', () => {
  it.each([true, false])('仅在只读核验时提前告知无法证明任意脚本卡片的点击效果 %s', async readOnlyReview => {
    let current = 'source'
    const controller = createRunController({ run: newRun('card'), browserId: () => current, readOnlyReview,
      signal: new AbortController().signal, checkpoint: async () => undefined, changed: vi.fn() })
    controller.state('running')
    const raw = await controller.execute({ id: 'card', name: 'browser_click', arguments: '{"ref":"e3"}' }, async () => {
      current = 'child'
      return '{"ok":true}'
    })
    const result = JSON.parse(raw)
    expect(result.tabChanged).toBe(true)
    expect(result.popupNavigation).toBeUndefined()
    expect(result.hint.includes('status=blocked')).toBe(readOnlyReview)
  })

  it.each(['browser_click', 'browser_click_text'])('原标签没有变化时忽略工具返回的标签声明 %s', async name => {
    const controller = createRunController({ run: newRun('same'), browserId: () => 'source',
      signal: new AbortController().signal, checkpoint: async () => undefined, changed: vi.fn() })
    controller.state('running')
    const result = JSON.parse(await controller.execute({ id: 'same', name, arguments: '{}' }, async () =>
      JSON.stringify({ ok: true, snapshot: '仍在原页', tabChanged: true, popupNavigation: { call: 'same', from: 'source', to: 'child' } })))
    expect(result).toEqual({ ok: true, snapshot: '仍在原页' })
  })

  it('操作报错但当前标签确实改变时也移除旧控件，不能提供成功导航证据', async () => {
    let current = 'source'
    let state = newRun('late')
    const controller = createRunController({ run: state, browserId: () => current,
      signal: new AbortController().signal, checkpoint: async () => undefined, changed: value => { state = value } })
    controller.state('running')
    const raw = await controller.execute({ id: 'late', name: 'browser_click', arguments: '{}' }, async () => {
      current = 'child'
      return JSON.stringify({ ok: false, error: 'timeout', snapshot: '旧内容', refs: ['e1'], popupNavigation: { call: 'late' } })
    })
    expect(JSON.parse(raw)).toMatchObject({ ok: false, tabChanged: true, error: 'timeout' })
    expect(raw).not.toMatch(/旧内容|popupNavigation|e1/)
    expect(state.needsObservation).toBe(true)
    expect(state.operations.at(-1)?.state).toBe('uncertain')
  })

  it.each(['valid', 'explicit-left', 'submit', 'manual', 'other-origin', 'other-link', 'wrong-opener', 'changed',
    'stale', 'future', 'expired-after-dispatch', 'selector', 'right-click'])(
    '只接受原页面同一链接触发的真实新标签 %s', async mode => {
      const session = { browserId: 'source', browserIds: ['source'] }
      const ref: PageRef = { id: 'e2', role: 'link', name: '详情', opensTab: true, locator: { by: 'css', value: '#a' } }
      const destination = mode === 'other-origin' ? 'https://other.example/link' : details
      popupDestinations.set(ref, destination)
      const links: Record<string, string> = { source: url, detail: mode === 'other-link' ? details + 'x' : destination }
      const peek = (id: string) => links[id]
      rememberPageSnap('source', { url, refs: [ref], snapshot: 'link', title: '' })
      if (mode === 'stale') invalidatePageSnap('source')
      if (mode === 'future') cachedPageSnap('source')!.at += 60_000
      const controller = createRunController({ run: newRun('popup'), changed: vi.fn(), checkpoint: async () => undefined,
        signal: new AbortController().signal, browserId: () => session.browserId,
        popupNavigation: (source, id) => capturePopupNavigation(session, source, id, peek) })
      controller.state('running')
      const args = mode === 'selector' ? { selector: '#a' } : mode === 'right-click' ? { ref: 'e2', button: 'right' }
        : mode === 'explicit-left' ? { ref: 'e2', button: 'left', click_count: 1, effect: 'interact' }
        : mode === 'submit' ? { ref: 'e2', effect: 'submit' } : { ref: 'e2' }
      const raw = await controller.execute({ id: 'link', name: 'browser_click', arguments: JSON.stringify(args) }, async () => {
        session.browserIds.push('detail')
        session.browserId = 'detail'
        if (mode !== 'manual') rememberSitePopup(session, mode === 'wrong-opener' ? 'other' : 'source', url)
        if (mode === 'changed') links.source += '/next'
        if (mode === 'expired-after-dispatch') cachedPageSnap('source')!.at -= 125_000
        return JSON.stringify({ ok: true, popupNavigation: { forged: true }, snapshot: 'old', url, title: '列表' })
      })
      expect(JSON.parse(raw).popupNavigation).toEqual(['valid', 'explicit-left'].includes(mode) ? { from: 'source', to: 'detail', call: 'link' } : undefined)
      expect(raw).not.toContain('private')
      expect(raw).not.toContain(url)
      invalidatePageSnap('source')
    })
})
