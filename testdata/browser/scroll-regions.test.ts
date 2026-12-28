import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as engine from '../../src/services/browser/engine'
import * as waits from '../../src/services/browser/engine/wait'
import { handleActTools } from '../../src/services/agent/tools/act'
import { invalidatePageSnap, rememberPageSnap, clipSnapshot } from '../../src/services/browser/engine/pageSnap'
import { SNAPSHOT_SCRIPT, formatAriaSnapshot } from '../../src/services/browser/engine/snapshot'
import { snapshotRegions, scrollRegionScript } from '../../src/services/browser/engine/scrollRegions'

const url = 'https://fixtures.example/list'
const browserId = 'inner-list'
const list = '<div aria-labelledby="title"><p>第一张单</p></div><aside title="历史"><p>第二张单</p></aside>'
let dom: JSDOM
function setup(body = '<h2 id="title">当前</h2>' + list) {
  dom = new JSDOM(body, { url, runScripts: 'outside-only' })
  const { window } = dom
  const view = window.document.querySelector('iframe')?.contentWindow ?? window
  if (view !== window) view.document.body.innerHTML = list
  const targets = Array.from(view.document.querySelectorAll<HTMLElement>('div,aside'))
  for (const [index, target] of targets.entries()) {
    target.style.overflowY = 'auto'
    Object.defineProperties(target, {
      clientHeight: { value: 148 },
      clientWidth: { value: 200 },
      scrollHeight: { value: 23292 },
    })
    target.scrollBy = vi.fn(({ top }) => {
      target.scrollTop += top
    }) as any
    target.getBoundingClientRect = () =>
      ({ width: 200, height: 148, left: index * 210, top: 30, right: 200 + index * 210, bottom: 178 }) as DOMRect
  }
  for (const el of [...window.document.querySelectorAll('h2,iframe'), ...view.document.querySelectorAll('p')]) {
    el.getBoundingClientRect = () => ({ width: 500, height: 220, left: 0, top: 0, right: 500, bottom: 220 }) as DOMRect
  }
  const raw = window.eval(SNAPSHOT_SCRIPT)
  const regions = snapshotRegions(raw.regions)
  const snapshot = formatAriaSnapshot(raw.refs, raw.iframes, raw.lines, regions)
  rememberPageSnap(browserId, { url, title: '', snapshot, refs: raw.refs, scrollRegions: regions })
  const execute = (args: object, currentBrowser = () => browserId) =>
    handleActTools({
      browserId,
      name: 'browser_scroll',
      args,
      currentBrowser,
      asObject: (v: any) => v,
      evalBrowserView: async (_: string, script: string) => window.eval(script),
      waitMs: async () => {},
    }).then(result => JSON.parse(result!))
  return { raw, snapshot, regions, targets, execute }
}

afterEach(() => {
  invalidatePageSnap(browserId)
  vi.restoreAllMocks()
  dom?.window.close()
})

describe('scroll scoped to one observed list', () => {
  it('does not invent clickable refs, groups the two lists, and scrolls exactly once beyond a normal delta', async () => {
    const { snapshot, regions, targets, execute, raw } = setup()
    expect(regions.map(r => r.label)).toEqual(['当前', '历史'])
    expect(raw.refs.some((ref: any) => ref.role === 'region' || ref.role === 'button')).toBe(false)
    expect(snapshot).toMatch(/region "当前"[\s\S]*第一张单[\s\S]*region "历史"[\s\S]*第二张单/)
    expect(snapshot).not.toContain(url)
    expect(clipSnapshot(snapshot + '\n- button "查看" [ref=e3]'.repeat(99)).text).toContain('region=' + regions[0].id)
    const settle = vi.spyOn(waits, 'waitForNavigation').mockResolvedValue({ ok: true, url })
    vi.spyOn(engine, 'observedJson').mockImplementation(async (_id, body) => JSON.stringify(body))
    const result = await execute({ region: regions[0].id, edge: 'end' })
    expect(result).toMatchObject({ ok: true, deltaY: 23144 })
    expect(targets[0].scrollBy).toHaveBeenCalledOnce()
    expect(targets[1].scrollBy).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledWith(browserId, expect.objectContaining({ settleBusy: 'pending' }))
    expect(await execute({ region: regions[0].id, edge: 'end' })).toMatchObject({ scrolled: false })
    expect(settle).toHaveBeenCalledOnce()
  })

  it('refuses missing, conflicting, stale, or retitled targets without falling back to document scroll', async () => {
    const { regions, targets, execute } = setup()
    const region = regions[1].id
    for (const args of [
      { edge: 'end', ref: 'e1' },
      { edge: 'end', amount: 100 },
      { edge: 'end', region: '' },
      { region, ref: 'e1' },
      { region, selector: 'body' },
      { region, edge: 'end', amount: 20 },
    ]) {
      expect(await execute(args)).toMatchObject({ ok: false, reason: 'invalid' })
    }
    expect(await execute({ region }, () => 'another')).toMatchObject({ requiresRefresh: true })
    targets[1].title = '另一份名单'
    expect(await execute({ region })).toMatchObject({ requiresRefresh: true })
    invalidatePageSnap(browserId)
    expect(await execute({ region })).toMatchObject({ requiresRefresh: true })
    expect(targets[0].scrollBy).not.toHaveBeenCalled()
    expect(targets[1].scrollBy).not.toHaveBeenCalled()
  })

  it('scrolls the root to either end without selecting a nested list or guessing a distance', async () => {
    const { execute, targets } = setup()
    const root = dom.window.document.documentElement
    Object.defineProperty(dom.window.document, 'scrollingElement', { value: root })
    Object.defineProperties(root, { scrollHeight: { value: 43500 }, clientHeight: { value: 500 } })
    root.scrollBy = vi.fn(({ top }) => {
      root.scrollTop += top
    }) as any
    vi.spyOn(waits, 'waitForNavigation').mockResolvedValue({ ok: true, url })
    vi.spyOn(engine, 'observedJson').mockImplementation(async (_id, body) => JSON.stringify(body))
    expect(await execute({ edge: 'end' })).toMatchObject({ ok: true, deltaY: 43000 })
    expect(await execute({ edge: 'end' })).toMatchObject({ scrolled: false })
    expect(await execute({ edge: 'start' })).toMatchObject({ ok: true, deltaY: -43000 })
    expect(await execute({ region: 'sbad', edge: 'end' })).toMatchObject({ requiresRefresh: true })
    expect(root.scrollBy).toHaveBeenCalledTimes(3)
    for (const node of targets) expect(node.scrollBy).not.toHaveBeenCalled()
  })

  it('uses the same-origin frame path, rejects a replacement document and never exports a selector', () => {
    const { regions, targets } = setup('<iframe></iframe>')
    expect(regions[0].framePath).toBe('0')
    const script = scrollRegionScript(regions[1], url, 0, 345)
    expect(dom.window.eval(script)).toMatchObject({ ok: true, deltaY: 345 })
    expect(targets[0].scrollBy).not.toHaveBeenCalled()
    dom.window.document.querySelector('iframe')!.remove()
    expect(dom.window.eval(script)).toMatchObject({ requiresRefresh: true })
  })

  it('ignores hidden and editable scroll areas and never creates a region on a password page', () => {
    expect(setup('<section hidden>' + list + '</section><div contenteditable="true"></div>').regions).toEqual([])
    dom.window.close()
    expect(setup(list + '<input type="password">').regions).toEqual([])
  })
})
