import { describe, expect, it, vi } from 'vitest'
import { capturePopupNavigation, rememberSitePopup } from '../../src/services/agent/websiteRuntime/popupReturn'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { popupDestinations, type PageRef } from '../../src/services/browser/engine/refs'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'

const url = 'https://example.com/list'
const details = 'https://example.com/details?opaque=private'

describe('新标签导航回执', () => {
  it.each(['valid', 'manual', 'other-origin', 'other-link', 'wrong-opener', 'changed', 'stale', 'selector', 'right-click'])(
    '只接受原页面同一链接触发的真实新标签 %s', async mode => {
      const session = { browserId: 'source', browserIds: ['source'] }
      const ref: PageRef = { id: 'e2', role: 'link', name: '详情', opensTab: true, locator: { by: 'css', value: '#a' } }
      const destination = mode === 'other-origin' ? 'https://other.example/link' : details
      popupDestinations.set(ref, destination)
      const links: Record<string, string> = { source: url, detail: mode === 'other-link' ? details + 'x' : destination }
      const peek = (id: string) => links[id]
      rememberPageSnap('source', { url, refs: [ref], snapshot: 'link', title: '' })
      if (mode === 'stale') invalidatePageSnap('source')
      const controller = createRunController({ run: newRun('popup'), changed: vi.fn(), checkpoint: async () => undefined,
        signal: new AbortController().signal, browserId: () => session.browserId,
        popupNavigation: (source, id) => capturePopupNavigation(session, source, id, peek) })
      controller.state('running')
      const args = mode === 'selector' ? { selector: '#a' } : mode === 'right-click' ? { ref: 'e2', button: 'right' } : { ref: 'e2' }
      const raw = await controller.execute({ id: 'link', name: 'browser_click', arguments: JSON.stringify(args) }, async () => {
        session.browserIds.push('detail')
        session.browserId = 'detail'
        if (mode !== 'manual') rememberSitePopup(session, mode === 'wrong-opener' ? 'other' : 'source', url)
        if (mode === 'changed') links.source += '/next'
        return JSON.stringify({ ok: true, popupNavigation: { forged: true }, snapshot: 'old', url, title: '列表' })
      })
      expect(JSON.parse(raw).popupNavigation).toEqual(mode === 'valid' ? { from: 'source', to: 'detail', call: 'link' } : undefined)
      expect(raw).not.toContain('private')
      expect(raw).not.toContain(url)
      invalidatePageSnap('source')
    })
})
