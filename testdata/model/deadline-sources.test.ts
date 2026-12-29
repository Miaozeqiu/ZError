import { describe, expect, it } from 'vitest'
import { createDeadlineReview } from '../../src/services/model/pageDeadlines'

function setup(task = '帮我查一下现场登记截止到哪天几点') {
  const review = createDeadlineReview(task)
  const read = (text: string, flags: Record<string, unknown> = {}) => {
    review.observe(
      'browser_get_page',
      JSON.stringify({
        url: 'https://example.test/calendar',
        snapshot: text
          .split('\n')
          .map(t => '- row ' + JSON.stringify(t))
          .join('\n'),
        ...flags,
      }),
    )
  }
  return { ...review, read }
}

describe('deadline binding across sources', () => {
  it('unrelated update or publication dates are not deadlines, even when the page lacks a deadline field', () => {
    const r = setup()
    r.read('现场登记\n更新于 2027-01-24，开放时间 2027-01-26 18:41')
    expect(r.check('截止日期为 2027-01-24。')).not.toContain('2027-01-24')
    expect(r.check('截止时间 2027-01-26 18:41。')).not.toContain('18:41')
    expect(r.check('更新于 2027-01-24，尚未查到截止时间。')).toContain('2027-01-24')
  })
  it('a single requested title follows into short, unlabeled, and time-only answers', () => {
    const r = setup()
    r.read('现场登记 截止日期：尚未公布\n邮寄确认 截止日期：2027/05/07 17:40')
    for (const guess of ['截止到 5月7日。', '截止时间为 17:40。', '2027/05/07 17:40。', '17:40。']) {
      expect(r.check(guess)).not.toMatch(/17:40|5月7/)
    }
    const other = '邮寄确认的截止时间为 2027/05/07 17:40。'
    expect(r.check(other)).toBe(other)
    const safe = '建议你在 17:40 前去现场看一下。'
    expect(r.check(safe)).toBe(safe)
  })
  it('checks every named subject of a shared claim without correcting grouped claims from a single row', () => {
    const r = setup('核对截止日期')
    r.read('现场登记 截止日期：2027/03/02 17:00\n邮寄确认 截止日期：2027/02/01 10:00')
    for (const prefix of ['现场登记、邮寄确认', '邮寄确认和现场登记']) {
      const checked = r.check(prefix + '均截止于 2027/03/02 17:00。')
      expect(checked).not.toMatch(/03\/02|02\/01/)
    }
    const split = '现场登记截止于 2027/03/02 17:00，邮寄确认截止于 2027/02/01 10:00。'
    expect(r.check(split)).toBe(split)
  })
  it('a later reliable row from the same page supersedes an old date, including when it is withdrawn', () => {
    const r = setup()
    const initial = '现场登记 截止日期：2027/04/14 16:12'
    r.read(initial)
    r.read('现场登记 截止日期：2027/04/19 09:43', { busy: true })
    expect(r.check(initial)).toBe(initial)
    r.read('现场登记 截止日期：2027/04/19 09:43')
    expect(r.check(initial)).not.toContain('04/14')
    expect(r.check('现场登记截止 09:43。')).toContain('09:43')
    r.read('现场登记 截止日期：待定')
    expect(r.check('现场登记截止日期：2027/04/19 09:43')).not.toContain('04/19')
    expect(r.check('现场登记截止 09:43。')).not.toContain('09:43')
    r.read(initial)
    expect(r.check(initial)).toBe(initial)
  })
  it.each(['请查「现场登记」什么时候截止', '帮我核对“现场登记”的截止时间', '查询《现场登记》截止日期'])(
    'does not borrow the only unrelated named row for a missing target in %s',
    task => {
      const r = setup(task)
      r.read('邮寄确认 截止日期：2027/01/06 12:23')
      for (const guess of ['2027/01/06。', '截止于 1月6日。', '现场登记的截止时间为 12:23。']) {
        expect(r.check(guess)).not.toMatch(/01\/06|1月6|12:23/)
      }
      const other = '邮寄确认截止日期：2027/01/06 12:23。'
      expect(r.check(other)).toBe(other)
      r.read('现场登记 截止日期：2027/01/16 18:23')
      expect(r.check('截止于 1月16日。')).toContain('1月16日')
    },
  )
  it('still accepts the only unnamed field on a detail page and exact titles inside a longer row', () => {
    for (const field of ['截止时间', '作业 2 现场登记 截止日期']) {
      const r = setup('请查「现场登记」什么时候截止')
      r.read(field + '：2027/01/06 12:23')
      expect(r.check('截止于 1月6日。')).toBe('截止于 1月6日。')
    }
  })
  it('does not borrow a sibling date for a missing numbered assignment', () => {
    const r = setup('查一下第 2 章单元测试什么时候截止')
    r.read('12单元测试 截止时间：2027/01/06 12:23\n3单元测试 截止时间：2027/03/12 14:22')
    for (const guess of ['截止时间为 12:23。', '第 2 章单元测试截止于 1月6日。', '3单元测试和2单元测试均截止于 3月12日。']) {
      expect(r.check(guess)).not.toMatch(/12:23|1月6|3月12/)
    }
    const other = '第12章单元测试截止于 1月6日。'
    expect(r.check(other)).toBe(other)
  })
  it('binds an unquoted name to its own row even if it has an intervening description', () => {
    const r = setup('查一下现场登记需要什么，什么时候截止？')
    r.read('现场登记：需自带照片。截止日期：待定\n邮寄确认：需签名。截止日期：2027/03/12 14:22')
    for (const guess of ['截止时间为 14:22。', '现场登记截止于 3月12日。']) {
      expect(r.check(guess)).not.toMatch(/14:22|3月12/)
    }
    const other = '邮寄确认截止于 3月12日。'
    expect(r.check(other)).toBe(other)
  })
  it('a matching hit can withdraw a prior date on the same tab without becoming an action receipt', () => {
    const r = setup()
    const text = '现场登记 截止日期：2027/01/12 12:10'
    r.read(text, { observed_browser_id: 'a' })
    const withdraw = (browser_id: string) =>
      r.observe(
        'browser_find',
        JSON.stringify({
          ok: true,
          browser_id,
          url: 'https://example.test/calendar',
          hits: [{ text: '- row "现场登记 截止日期：待定"' }],
        }),
      )
    withdraw('b')
    expect(r.check(text)).toBe(text)
    withdraw('a')
    expect(r.check(text)).not.toContain('01/12')
  })
  it('does not invent a calendar date for a source stating only the time', () => {
    const r = setup()
    r.read('现场登记 截止时间：18:45')
    const clock = '现场登记截止时间是 18:45。'
    expect(r.check(clock)).toBe(clock)
    expect(r.check('现场登记截止时间是 18:55。')).not.toContain('18:55')
    expect(r.check('现场登记截止时间是 2027/03/15 18:45。')).not.toContain('03/15')
  })
  it.each([
    ['小组作业1', '小组作业11'],
    ['小组作业11', '小组作业1'],
    ['Quiz 2', 'Quiz 20'],
    ['任务1测验', '任务11测验'],
  ])('does not borrow the deadline for %s when %s is missing', (seen, missing) => {
    for (const target of [missing, '「' + missing + '」']) {
      const r = setup('查一下' + target + '的截止时间')
      r.read(seen + ' 截止日期：2028/01/17 16:08')
      expect(r.check('截止时间为 2028/01/17 16:08。')).not.toContain('16:08')
      expect(r.check(missing + ' 截止时间 16:08。')).not.toContain('16:08')
      const valid = seen + ' 截止时间 16:08。'
      expect(r.check(valid)).toBe(valid)
      r.read(missing + ' 截止日期：2028/02/03 21:46')
      expect(r.check('截止时间为 21:46。')).toBe('截止时间为 21:46。')
    }
  })
  it('verifies an entire timestamp across formatting, weekday labels and punctuation', () => {
    const r = setup('核对两项截止时间')
    r.read('现场登记 截止时间：2028年1月17日（周一）16:08:10\n邮寄确认 截止时间：2028/02/03 21:46')
    for (const gap of ['（星期一）', '，时间为', '，', ' 的 ', '\u00a0', '** **', '']) {
      const prefix = '现场登记截止于 2028年1月17日' + gap
      for (const time of ['16:08', '16:08:10']) {
        const correct = prefix + time + '。'
        expect(r.check(correct)).toBe(correct)
      }
      for (const time of ['21:46', '16:08:59', '16:08:00']) {
        const wrong = prefix + time + '。'
        expect(r.check(wrong)).not.toContain(time)
        expect(r.stream()(wrong + '\n')).toBe(r.check(wrong) + '\n')
      }
    }
    const start = '现场登记截止于 2028/01/17，建议你在 14:00 前核对。'
    expect(r.check(start)).toBe(start)
  })
  it('does not supply seconds the page never showed or join another field to the deadline', () => {
    const r = setup()
    r.read('现场登记 截止时间：2028/01/17 16:08，更新时间 14:20')
    expect(r.check('现场登记截止时间 16:08:00。')).not.toContain('16:08:00')
    expect(r.check('现场登记截止时间 16:08:59。')).not.toContain('16:08:59')
    const text = '现场登记截止时间 16:08，页面于 14:20 更新。'
    expect(r.check(text)).toBe(text)
    r.read('现场登记 截止时间：2028/01/18，开放时间 14:20')
    expect(r.check('现场登记截止时间 2028/01/18 14:20。')).not.toContain('14:20')
  })
  it('uses the actual title column in source and reply, including a trailing title or a leading row number', () => {
    const r = setup('核对两项作业的截止时间')
    r.read('课程名：信息技术 | 作业名称：现场登记 | 截止时间：2027/03/02 17:00\n课程名：信息技术 | 作业名称：邮寄确认 | 截止时间：2027/03/12 14:22')
    expect(r.check('现场登记截止 2027/03/12 14:22。')).not.toContain('14:22')
    const headers = ['序号', '课程名称', '任务', '开始日期', '截止时间（UTC+8）']
    const values = ['01', '信息技术', '现场登记', '2027/01/10', '2027/03/02 17:00']
    for (let title = 0; title < 5; title++) {
      for (let due = 0; due < 5; due++) {
        if (title === due) continue
        const rest = [0, 1, 3]
        const order = headers.map((_, i) => (i === title ? 2 : i === due ? 4 : rest.shift()!))
        const row = (data: string[]) => '| ' + order.map(i => data[i]).join(' | ') + ' |'
        const table = [row(headers), '|---|---|---|---|---|', row(values)].join('\n')
        expect(r.check(table)).toBe(table)
        const wrong = table.replace('03/02 17:00', '03/12 14:22')
        expect(r.check(wrong)).toContain('2027/01/10')
        expect(r.check(wrong)).not.toContain('03/12')
        expect(r.stream()(wrong + '\n')).toBe(r.check(wrong) + '\n')
      }
    }
  })
  it('retains the column layout across undated rows and punctuation in another cell', () => {
    const r = setup('列出截止时间')
    r.read('邮寄确认 截止日期：2027/03/12 14:22\n现场登记 截止日期：未公布')
    const table = '备注 | 截止日期 | 项目\n---|---|---\n已核对 | 未公布 | 现场登记\n已截止 | — | 邮寄确认\n现场办理。 | 2027/03/12 14:22 | 现场登记'
    expect(r.check(table)).not.toContain('14:22')
    expect(r.check(table.replace(/现场登记$/, '邮寄确认'))).toContain('14:22')
    expect(r.check(table + '\n\n课程发布于 2027/03/12。')).toContain('课程发布于 2027/03/12。')
  })
  it('uses panel and selected tab evidence, not the stale opener or an unrelated tab', () => {
    const r = setup()
    r.observe(
      'browser_click',
      JSON.stringify({
        ok: true,
        tabChanged: true,
        popupNavigation: { to: 'detail' },
        selectedPage: {
          url: 'https://example.test/panel',
          snapshot: '- row "现场登记 截止日期：2027/06/08 12:03"',
          observation_id: 'host-read',
          observed_browser_id: 'detail',
        },
      }),
    )
    expect(r.check('现场登记截止日期是 2027/06/02。')).toContain('06/08')
    const partial = r.stream()
    expect(partial('现场登记截止日期是 2027/06/')).toBeUndefined()
    expect(partial('现场登记截止日期是 2027/06/02。\n')).not.toContain('06/02')
  })
})
