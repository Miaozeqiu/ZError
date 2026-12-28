import { expect, it } from 'vitest'
import { compactAgentRequestMessages } from '../../src/services/model/agentRequestContext'
import { projectToolResult } from '../../src/services/model/toolResultProjection'
import { pageExcerpts, selectedObservation, usablePage } from '../../src/services/model/browserEvidence'
import { findInSnapshot } from '../../src/services/browser/engine/pageSnap'

const jump = { ok: true, tabChanged: true, popupNavigation: { from: 'list', to: 'item', call: 'c' } }
const line = '- row "场地 8 号厅"'
const selectedPage = {
  snapshot: line + '\n' + '- row "多余"\n'.repeat(800),
  url: 'https://example.test/child',
  observation_id: 'read',
  observed_browser_id: 'item',
  observed_at: 215,
}
const project = (data: any, limit = 800) => {
  const raw = projectToolResult(JSON.stringify(data), limit, 'to-history')
  expect(raw.length).toBeLessThanOrEqual(limit)
  return JSON.parse(raw)
}

it('keeps the selected tab and whole lines after oversized popup receipts, never the opener controls', () => {
  const popup = project({ ...jump, selectedPage, snapshot: '- button "来源页特有内容" [ref=e5]' })
  expect(popup).toMatchObject({
    ...jump,
    history_ref: 'to-history',
    selectedPage: { observation_id: 'read', observed_browser_id: 'item', snapshotTruncated: true },
  })
  expect(selectedObservation(popup).snapshot.startsWith(line)).toBe(true)
  expect(JSON.stringify(popup)).not.toContain('来源页特有内容')
  const switched = project({ ok: true, browser_id: 'item', selectedPage })
  expect(selectedObservation(switched).snapshot.startsWith(line)).toBe(true)
  const mismatch = project({ ...jump, selectedPage: { ...selectedPage, observed_browser_id: 'stranger' } })
  expect(pageExcerpts(mismatch)).toEqual([])
  expect(mismatch.selectedPage).toBeUndefined()
})

it.each([
  { sensitive: true },
  { captcha: true },
  { protectedSnapshot: true },
  { httpStatus: 403 },
  { loading: true },
  { snapshotError: true },
  { snapshotStale: true },
  { loginRequired: true },
  { busy: true },
])('clipping must not convert an unusable page into evidence %o', flags => {
  const page = project({ ...selectedPage, ...flags })
  expect(usablePage(page)).toBe(false)
  expect(pageExcerpts(page)).toEqual([])
  expect(pageExcerpts(project({ ...jump, selectedPage: { ...selectedPage, ...flags } }))).toEqual([])
})

it('preserves match counts, partial coverage, last result and a history reference when contexts are too large', () => {
  const hits = Array.from({ length: 9 }, (_, index) => ({
    line: index + 1,
    text: '- row "命中 ' + index + '"',
    context: 'a'.repeat(2600),
  }))
  const lastMatch = { text: '- row "终点：雨花台"', line: 46 }
  const counts = { rowCount: 19, lastRow: '终点：雨花台' }
  const result = project(
    { ok: true, partial: true, hits, lastMatch, ...counts, matchCount: 38, nextOffset: 9, query: '命中' },
    650,
  )
  expect(result).toMatchObject({
    partial: true,
    truncated: true,
    lastMatch,
    ...counts,
    matchCount: 38,
    nextOffset: 9,
    history_ref: 'to-history',
  })
  expect(result.hits[0].text).toBe(hits[0].text)
  expect(result.hits[0].context).toBeUndefined()
  expect(pageExcerpts(result).some(row => row.text.includes('雨花台'))).toBe(true)
})

it('searches actual labels without counting host coordinates, generated ids or coverage notes', () => {
  const body = [
    '- region "上期" [region=s3] x=712 y=36 纵向=0/222 browser_scroll(region, edge=end 或 amount)',
    '- button "楼层 712" [ref=e3]',
    '- /region',
    '部分正文已省略，用 browser_find 按关键词查找。',
    '- iframe "内容" [frame=712]',
  ].join('\n')
  expect(findInSnapshot(body, '712').matchCount).toBe(1)
  expect(findInSnapshot(body, '3').matchCount).toBe(0)
  expect(findInSnapshot(body, '上期').hits[0].text).toContain('region=s3')
  expect(findInSnapshot(body, 'browser_find').matchCount).toBe(0)
  expect(findInSnapshot(body, 'ref=e3').hits[0].ref).toBe('e3')
  expect(pageExcerpts({ hits: [{ text: body, context: body }] }).map(e => e.text)).toEqual(['楼层 712'])
})

it('retires old result locators in hits and contexts without rewriting tool logs', () => {
  const hit = '- textbox "编号" [ref=e6] value="旧输入"'
  const row = (name: string, content: object) => ({
    role: 'tool',
    name,
    tool_call_id: name,
    content: JSON.stringify({ ok: true, ...content }),
  })
  const messages = [
    row('browser_find', {
      hits: [{ text: hit, context: hit + '\n' + line, ref: 'e6', line: 2 }],
      lastMatch: { text: line + ' [ref=e9]', line: 9 },
    }),
    row('browser_get_page', { snapshot: '- button "删除" [ref=e6]' }),
  ]
  const [retired, active] = compactAgentRequestMessages(messages)
  expect(retired.content).not.toMatch(/旧输入|e6|e9/)
  expect(retired.content).toContain('场地')
  expect(active.content).toContain('e6')
  expect(messages[0].content).toContain('旧输入')
})
