import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { formatAriaSnapshot, SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'
import { findInSnapshot } from '../../src/services/browser/engine/pageSnap'
import { createDeadlineReview } from '../../src/services/model/pageDeadlines'

function snapshotOf(body: string) {
  const dom = new JSDOM(body, { url: 'https://example.test', runScripts: 'outside-only' })
  try {
    dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 200, height: 40, left: 5, top: 5, right: 205, bottom: 45 }) as DOMRect
    const result = dom.window.eval(SNAPSHOT_SCRIPT)
    return formatAriaSnapshot(result.refs, [], result.lines)
  } finally {
    dom.window.close()
  }
}
const task = '请查看本页，录音练习截止到哪天几点？'
const deadline = '录音练习截止时间为 2026/11/12 20:15。'

it.each([false, true])('binds a deadline to its own visible header even in an isolated find result (%s)', search => {
  const snapshot = snapshotOf(
    '<table><thead><tr><th>序号</th><th>标题</th><th>开始时间</th><th>截止时间</th></tr></thead><tbody>' +
      '<tr><td>03</td><td>口语练习</td><td>2026/10/05 11:00</td><td>2026/10/20 19:30</td></tr>' +
      '<tr><td>07</td><td><span>录音练习</span></td><td>2026/10/09 07:15</td><td>2026/11/12 <span>20:15</span></td></tr></tbody></table>',
  )
  expect(snapshot).toContain('标题：录音练习 | 开始时间：2026/10/09 07:15 | 截止时间：2026/11/12 20:15')
  const result = search ? findInSnapshot(snapshot, '录音练习', false, { context: 0 }) : { snapshot }
  const review = createDeadlineReview(task)
  review.observe(search ? 'browser_find' : 'browser_get_page', JSON.stringify({ ok: true, ...result }))
  expect(review.active).toBe(true)
  expect(review.check(deadline)).toBe(deadline)
  expect(review.check('录音练习截止为 2026/10/20 19:30。')).not.toContain('19:30')
  expect(review.check('录音练习截止为 2026/10/09 07:15。')).not.toContain('07:15')
  expect(review.check('截止为 2026/10/09 07:15。')).not.toContain('07:15')
  expect(review.check('开始时间为 2026/10/09 07:15。')).toContain('07:15')
})

it('uses DOM column identity when a column is hidden, without exposing hidden text or borrowing another date', () => {
  const snapshot = snapshotOf(
    '<table><tr><th>标题</th><th hidden>内审</th><th>截止时间</th><th>发布时间</th></tr>' +
      '<tr><td>录音练习</td><td hidden>2030/01/01</td><td>待定</td><td>2026/11/12 20:15</td></tr></table>',
  )
  expect(snapshot).not.toMatch(/内审|2030/)
  expect(snapshot).toContain('截止时间：待定')
  const review = createDeadlineReview(task)
  review.observe('browser_get_page', JSON.stringify({ snapshot }))
  expect(review.check(deadline)).not.toContain('20:15')
})

it('keeps a single header in the original grid, including when another table follows', () => {
  const snapshot = snapshotOf(
    '<div role="grid"><div role="row"><div role="columnheader">项目</div><div role="columnheader">截止日期</div></div>' +
      '<div role="row"><div role="gridcell">录音练习</div><div role="gridcell">2026/11/12 20:15</div></div></div>' +
      '<table><tr><td>其他记录</td><td>2026/11/15</td></tr></table>',
  )
  expect(snapshot).toContain('项目：录音练习 | 截止日期：2026/11/12 20:15')
  expect(snapshot).toContain('其他记录 2026/11/15')
  expect(snapshot).not.toContain('截止日期：2026/11/15')
})

it.each(['colspan="2"', 'rowspan="2"', 'aria-colindex="3"', 'headers="manual"'])(
  'never guesses at ambiguous table layout %s',
  attr => {
    const snapshot = snapshotOf(
      '<table><tr><th>标题</th><th>截止日期</th></tr><tr><td ' +
        attr +
        '>录音练习</td><td>2026/11/12 20:15</td></tr></table>',
    )
    expect(snapshot).not.toContain('截止日期：')
  },
)
