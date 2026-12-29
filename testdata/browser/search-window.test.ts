import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { handleNavTools } from '../../src/services/agent/tools/nav'
import {
  cachedPageSnap,
  findInSnapshot,
  invalidatePageSnap,
  rememberPageSnap,
} from '../../src/services/browser/engine/pageSnap'
import * as browserEval from '../../src/services/browser/eval'
import {
  readPageSnapshot,
  formatAriaSnapshot,
  SNAPSHOT_SCRIPT,
  SEARCH_SNAPSHOT_SCRIPT,
} from '../../src/services/browser/engine/snapshot'

const url = 'https://example.test/list'

it('counts source rows once even with multiple buttons or identical text, and does not extrapolate mixed hits', async () => {
  const dom = new JSDOM(
    '<h1>需复查</h1><ul>' +
      '<li>第一组 待核对 需复查<button>检查</button><button>复核</button></li>'.repeat(7) +
      '<li hidden>另一组 待核对 需复查<button>复核</button></li>' +
      '<li>第三组 待核对 需复查<button>检查</button></li></ul>',
    { url, runScripts: 'outside-only' },
  )
  dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
    ({ width: 200, height: 40, left: 5, top: 5, right: 205, bottom: 45 }) as DOMRect
  const browserId = 'paired-rows'
  const read = vi.spyOn(browserEval, 'evalBrowserView').mockImplementation(async (_id, script) => dom.window.eval(script))
  try {
    const page = await readPageSnapshot(browserId)
    expect(JSON.stringify(page)).not.toMatch(/rowIndex|sourceRows/)
    const find = async (query: string) =>
      JSON.parse(
        (await handleNavTools({
          browserId,
          name: 'browser_find',
          args: { query },
          currentUrl: async () => url,
        }))!,
      )
    const result = await find('待核对')
    expect(result).toMatchObject({ matchCount: 15, rowCount: 8, lastRow: '第三组 待核对 需复查' })
    expect(result.hint).toContain('同一行')
    expect((await find('需复查')).rowCount).toBeUndefined()
    expect((await find('检查')).rowCount).toBeUndefined()
    expect(read).toHaveBeenCalledOnce()
  } finally {
    read.mockRestore()
    invalidatePageSnap(browserId)
    dom.window.close()
  }
})
const lines = Array.from({ length: 29 }, (_, i) => '- row "表项 ' + (i + 1) + '"').join('\n')

describe('browser_find windows', () => {
  it('returns counts and a bounded last match, and never drops a match between pages', () => {
    const first = findInSnapshot(lines, '表项')
    expect(first.hits).toHaveLength(8)
    expect(first).toMatchObject({ matchCount: 29, nextOffset: 8, lastMatch: { line: 29, text: '- row "表项 29"' } })
    const next = findInSnapshot(lines, '表项', false, { offset: 8, limit: 24, context: 0 })
    expect(next.nextOffset).toBeUndefined()
    expect(next.hits[0].context).toBe(next.hits[0].text)
    expect([...first.hits, ...next.hits].map(t => t.line)).toEqual(Array.from({ length: 29 }, (_, i) => i + 1))
    expect(findInSnapshot(lines, '表项', false, { offset: 29 }).hits).toEqual([])
    const alternatives = findInSnapshot(lines + '\n- row "other"', '表项|other|missing', true)
    expect(alternatives).toMatchObject({ matchCount: 30, unmatchedInSnapshot: ['missing'] })
    expect(alternatives.hits.at(-1)?.text).toContain('other')
    const page2 = findInSnapshot(lines + '\n- row "other"', '表项|other|missing', true, { offset: 8, limit: 24 })
    expect([...alternatives.hits, ...page2.hits].map(r => r.line).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, i) => i + 1),
    )
  })

  it('uses an extended bounded text walk only on demand, without including hidden rows or field values', async () => {
    const dom = new JSDOM(
      '<table>' +
        Array.from({ length: 380 }, (_, i) => '<tr><td>机位-' + i + '</td><td>工区 ' + (8000 - i) + '</td></tr>').join('') +
        '<tr hidden><td>机位-377 过期</td></tr></table><input value="机位-377 旧值"><div hidden>秘密</div>',
      { url, runScripts: 'outside-only' },
    )
    const browserId = 'long-table'
    try {
      dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
        ({ width: 200, height: 40, left: 5, top: 5, right: 205, bottom: 45 }) as DOMRect
      const scan = (expanded: boolean) => {
        const raw = dom.window.eval(expanded ? SEARCH_SNAPSHOT_SCRIPT : SNAPSHOT_SCRIPT)
        const snapshot = formatAriaSnapshot(raw.refs, [], raw.lines)
        rememberPageSnap(browserId, { url, title: '', snapshot, refs: raw.refs, textTruncated: raw.textTruncated })
        return raw
      }
      expect(scan(false).textTruncated).toBe(true)
      expect(cachedPageSnap(browserId)?.snapshot).not.toContain('工区 7623')
      const reader = vi.fn(async (_id, options) => scan(options.search === true))
      const result = JSON.parse(
        (await handleNavTools({
          browserId,
          name: 'browser_find',
          args: { query: '机位-377' },
          readBrowserPage: reader,
          currentUrl: async () => url,
          evalBrowserView: vi.fn(),
        }))!,
      )
      expect(result.matchCount).toBe(1)
      expect(result.hits[0].text).toContain('工区 7623')
      expect(result.hits[0].context).not.toMatch(/旧值|过期|秘密/)
      expect(reader).toHaveBeenCalledTimes(1)
    } finally {
      invalidatePageSnap(browserId)
      dom.window.close()
    }
  }, 15000)

  it.each(['same', 'inserted', 'navigated', 'replaced', 'new query'])(
    'keeps the next search page tied to the window which returned it (%s)',
    async change => {
      const browserId = 'window-' + change
      const save = (snapshot = lines, documentStamp = 555) =>
        rememberPageSnap(browserId, { url, title: '', snapshot, refs: [], documentStamp })
      save()
      try {
        const find = async (offset: number, query = '表项') =>
          JSON.parse(
            (await handleNavTools({
              browserId,
              name: 'browser_find',
              args: { query, offset },
              currentUrl: async () => url,
              readBrowserPage: async () => {
                save(change === 'inserted' ? '- row "表项 0"\n' + lines : lines, change === 'navigated' ? 556 : 555)
                return { url }
              },
            }))!,
          )
        const first = await find(0)
        expect(first.nextOffset).toBe(8)
        expect(first.observation_id).toBeUndefined()
        if (change === 'replaced') save(lines + '\n- row "表项 30"')
        cachedPageSnap(browserId)!.at -= 5000
        const next = await find(first.nextOffset, change === 'new query' ? '项' : '表项')
        if (change === 'same') {
          expect(next).toMatchObject({ ok: true, browser_id: browserId, nextOffset: 16 })
          expect(next.hits[0].line).toBe(9)
        } else {
          expect(next).toMatchObject({ ok: false, requiresRefresh: true })
          expect(next.hits).toBeUndefined()
          expect(next.error).toContain('offset=0')
          expect((await find(0)).ok).toBe(true)
        }
      } finally {
        invalidatePageSnap(browserId)
      }
    },
  )

  it('does not return an expired cache when refreshing fails or use a new tab to fill in unverifiable data', async () => {
    for (const fail of ['timeout', 'superseded', 'url', 'tab']) {
      const browserId = 'stale-' + fail
      rememberPageSnap(browserId, { url, title: '', snapshot: lines, refs: [] })
      cachedPageSnap(browserId)!.at -= 8000
      const reader = vi.fn(async () => {
        if (fail === 'timeout') throw Error('network')
        if (fail === 'superseded') return { error: 'out of date', snapshotStale: true }
        rememberPageSnap(browserId, { url, title: '', snapshot: lines, refs: [] })
        return { url, snapshot: lines }
      })
      const result = JSON.parse(
        (await handleNavTools({
          browserId,
          name: 'browser_find',
          args: { query: '表项' },
          currentBrowser: () => (fail === 'tab' ? 'other' : browserId),
          currentUrl: async () => (fail === 'url' ? url + '/new' : url),
          readBrowserPage: reader,
        }))!,
      )
      invalidatePageSnap(browserId)
      expect(result).toMatchObject({ ok: false, requiresRefresh: true })
      expect(result.hits).toBeUndefined()
    }
  })

  it('does not run a fallback script on protected or loading pages and reports incomplete coverage', async () => {
    for (const flags of [
      { sensitive: true },
      { captcha: true },
      { protectedSnapshot: true },
      { busy: true },
      { httpStatus: 403 as const },
    ]) {
      const browserId = 'sensitive'
      rememberPageSnap(browserId, { url, title: '', snapshot: lines, refs: [], textTruncated: true, ...flags })
      const readBrowserPage = vi.fn(),
        evalBrowserView = vi.fn()
      const result = JSON.parse(
        (await handleNavTools({
          browserId,
          name: 'browser_find',
          args: { query: '其他内容' },
          readBrowserPage,
          evalBrowserView,
        }))!,
      )
      invalidatePageSnap(browserId)
      expect(readBrowserPage).not.toHaveBeenCalled()
      expect(evalBrowserView).not.toHaveBeenCalled()
      expect(result).toMatchObject({ partial: true, ...flags })
      expect(result.hint).not.toContain('完整快照')
    }
  })
})
