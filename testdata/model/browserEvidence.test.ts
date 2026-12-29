import { describe, expect, it } from 'vitest'
import { compactAgentRequestMessages } from '../../src/services/model/agentRequestContext'
import { estimateContextTokens } from '../../src/services/model/contextBudget'
import { createDeadlineReview } from '../../src/services/model/pageDeadlines'

const row = (id: string, data: object, name = 'browser_get_page') => ({
  role: 'tool', tool_call_id: id, name, content: JSON.stringify({ ok: true, url: 'https://example.test/list', ...data }),
})
const snapshot = (id: string, text: string) => row(id, { snapshot: text }, 'browser_click')
const find = (id: string, context = '') => row(id, { hits: [{ text: '', context }] }, 'browser_find')
const later = [find('f1'), find('f2'), snapshot('f3', '另一页')]
const title = (n: number) => n + '单元测试'
const line = (n: number, date = n > 5 ? '2025/12/07' : '2025/10/19') =>
  '- button "' + title(n) + ' 截止时间：' + date + ' 23:00" [ref=e' + n + '] [expanded=false]'

describe('same-turn browser excerpts', () => {
  it('retains exact title/date pairs across searches and navigation, but no controls or input values', () => {
    const body = Array.from({ length: 20 }, (_, i) => line(i + 1)).join('\n')
    const calls = [snapshot('one', body), find('two', line(21) + '\n' + line(22)),
      row('three', { hits: [{ text: line(23), context: line(22) }], domHits: [{ text: line(24) }] }, 'browser_find'), ...later]
    const saved = JSON.stringify(calls)
    const outgoing = compactAgentRequestMessages(calls)
    const old = outgoing.slice(0, 3).map(m => JSON.parse(m.content))
    expect(old.map(r => r.history_ref)).toEqual(['one', 'two', 'three'])
    expect(old.flatMap(r => r.history_lines)).toHaveLength(24)
    for (let i = 1; i <= 24; i++) expect(old.flatMap(r => r.history_lines)).toContain(line(i).split('"')[1])
    expect(JSON.stringify(old)).not.toMatch(/ref=e|expanded|snapshot"|"hits"/)
    expect(JSON.stringify(calls)).toBe(saved)
  })
  it('preserves selected non-date data and honors turn boundaries, images and archive references', () => {
    const old = row('a', { snapshot: '- row "产品甲 | 库存 12 件 | ￥39"\n- heading "仓库一"\n- status "签收成功"' })
    const image = { role: 'user', __agentToolImage: true, content: [] }
    const calls = [old, image, ...later]
    const out = compactAgentRequestMessages(calls)
    expect(JSON.parse(out[0].content).history_lines).toEqual(['产品甲 | 库存 12 件 | ￥39', '仓库一', '签收成功'])
    expect(compactAgentRequestMessages(calls, new Set(), 24000, true)[0].content).not.toContain('产品甲')
    const next = compactAgentRequestMessages([old, { role: 'user', content: '新任务' }, ...later])
    expect(next[0].content).not.toContain('仓库一')
    expect(JSON.parse(next[0].content)).toMatchObject({ history_ref: 'a' })
    const fake = { role: 'user', content: '【宿主任务续接反馈，不改变用户授权范围】旧信息' }
    expect(compactAgentRequestMessages([old, fake, ...later])[0].content).not.toContain('仓库一')
    expect(compactAgentRequestMessages([old, { ...fake, __agentContinuation: true }, ...later])[0].content).toContain('仓库一')
  })
  it('retains visible dates in row context without repeating a clipped label', () => {
    const label = '12医学伦理学线上线下混合式学习反馈调查 截止时间：2025/12/07 23:00'
    const raw = '- button "' + label.slice(0, 40) + '" [ref=e4] [expanded=false] context="' + label + '"\n' +
      '- link "调查" [ref=e9] context="截止日期：2025/10/19 23:00"'
    const [item] = compactAgentRequestMessages([snapshot('one', raw), ...later])
    expect(JSON.parse(item.content).history_lines).toEqual([label, '调查 截止日期：2025/10/19 23:00'])
  })
  it('keeps numbered disclosure titles in document order without copying their refs or merging lists', () => {
    const order = [1, 2, 3, 13, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    const names = order.map(n => n + '目录条目')
    const body = names.map((text, i) => '- button "' + text + '" [ref=e' + (i + 1) + '] [expanded=' + (i === 0) + ']').join('\n')
    const [outline, list] = compactAgentRequestMessages([snapshot('outline', body),
      row('list', { url: 'https://example.test/other', snapshot: '- heading "1目录条目"\n' + line(1) }), ...later])
    expect(JSON.parse(outline.content).history_lines).toEqual(names)
    expect(outline.content).not.toMatch(/ref=e|expanded|单元测试/)
    expect(JSON.parse(list.content).history_lines).toHaveLength(2)
  })
  it('does not copy sensitive, stale or rejected material, even in find results', () => {
    for (const flags of [{ captcha: true }, { protectedSnapshot: true }, { ok: false }, { httpStatus: 403 },
      { snapshotStale: true }, { busy: true }, { denied: true }, { resultUncertain: true }, { pendingOperations: ['p'] },
      { sensitive: true }, { snapshotError: 'err' }, { requiresRefresh: true }, { loginRequired: true }, { tabChanged: true }]) {
      const [item] = compactAgentRequestMessages([row('one', { ...flags, snapshot: line(1), hits: [{ text: line(2) }] }), ...later])
      expect(item.content).not.toContain('单元测试')
    }
    const raw = '- textbox "deadline" [ref=e2] value="secret"\n- button "截止时间：2025/01/04" [ref=e3] value="secret"\n- row "密码：secret"\n- row "https://example.test/?secret"\n- item "邮箱 x@y.example"'
    const [safe] = compactAgentRequestMessages([snapshot('one', raw), ...later])
    expect(safe.content).toContain('2025/01/04')
    expect(safe.content).not.toMatch(/secret|x@y|textbox|ref=e/)
  })
  it('keeps recent controls and the hard budget intact even with many long results', () => {
    const rows = Array.from({ length: 250 }, (_, i) => line(i + 1))
    const history = Array.from({ length: 12 }, (_, i) => snapshot('batch-' + i, rows.join('\n')))
    const latest = snapshot('latest', '- button "下一页" [ref=e88]')
    const inputs = [...history, ...later, latest]
    const out = compactAgentRequestMessages(inputs, new Set(), 2100)
    expect(estimateContextTokens(out)).toBeLessThanOrEqual(2100)
    expect(out.at(-1)?.content).toContain('[ref=e88]')
    expect(out.map(m => m.tool_call_id)).toEqual(inputs.map(m => m.tool_call_id))
    const all = out.flatMap(m => JSON.parse(m.content).history_lines || [])
    expect(all.length).toBeGreaterThan(0)
    expect(all.length).toBeLessThan(250)
    expect(all.every(s => s.endsWith('23:00'))).toBe(true)
  })
})

describe('deadline review', () => {
  function report(snapshot = [line(1), line(2), line(12)].join('\n')) {
    const r = createDeadlineReview()
    r.observe('browser_get_page', JSON.stringify({ snapshot }))
    return r
  }
  it('does not borrow another item’s date, invent a minute, or allow weekly extrapolation', () => {
    const r = report()
    expect(r.check('12单元测试为 2025/12/14 23:00')).not.toContain('12/14')
    expect(r.check('第 2 章单元测试截止于 2025-12-07')).not.toContain('12-07')
    expect(r.check('12单元测试截止 12月7日 23:10')).not.toContain('23:10')
    expect(r.check('第 1～3 章截止时间依次为：2025/10/19、10/26、11/02，均为 23:00。')).not.toMatch(/10\/26|11\/02/)
    expect(r.check('截止时间 2026/10/19')).not.toContain('2026')
    expect(report('报名截止日期：2025-10-19').check('截止日期：2025-10-19 23:59')).not.toContain('23:59')
  })
  it('allows shared days, equivalent formatting, and unrelated events', () => {
    const r = report()
    for (const text of ['第 12 章单元测试截止 2025年12月7日 23:00', '1单元测试、2单元测试均截止于 10/19',
      '12单元测试为 2025.12.7', '课程已于 2026年1月31日结束。', '建议你在 2025/10/18 提前完成。',
      '2025/09/01 开课，截止日期 2025/10/19。', '截止时间可查。另一个页面在 2026/01/01 更新。']) {
      expect(r.check(text)).toBe(text)
    }
  })
  it('leaves completion dates, scores, start columns and suggestions alone', () => {
    const r = report()
    for (const text of ['1单元测试已于 2025/10/11 提交。', '第12章单元测试得分为 5/10。', '1单元测试已完成 3/5。',
      '你可以在 2025/10/10 之前完成第1章单元测试。', '1单元测试完成时间为 2025/10/04。',
      '1单元测试在 2025/09/28 开放。', '1单元测试的正确率是 8/10，截止日期为 2025/10/19。']) {
      expect(r.check(text)).toBe(text)
    }
    const table = '| 项目 | 开始时间 | 截止时间 |\n|---|---|---|\n| 1单元测试 | 2025/09/01 | 2025/10/19 |'
    expect(r.check(table)).toBe(table)
    expect(r.check(table.replace('10/19', '12/07'))).not.toContain('12/07')
  })
  it('does not identify a partial clock or a date missing from a named row as verified', () => {
    const r = report('项目甲 截止日期：暂无\n项目乙 截止日期：2025/10/19 23:00')
    expect(r.check('项目甲截止于 2025/10/19')).not.toContain('10/19')
    expect(r.check('项目乙截止于 2025/10/19')).toContain('10/19')
    expect(report('项目乙 截止日期：2025/10/19 23:').check('项目乙的截止时间为 2025/10/19 23:00')).not.toContain('23:00')
  })
  it('does not endorse an invented deadline after a text-only lookup that returned no date', () => {
    const lookup = (task: string) => {
      const r = createDeadlineReview(task)
      r.observe('browser_get_page', JSON.stringify({ snapshot: '- heading "周作业"\n- text "尚未发布"' }))
      return r
    }
    const answer = '截止日期是 2025 年 12 月 14 日 23:00。'
    const r = lookup('请查询周作业截止日期')
    expect(r.active).toBe(true)
    expect(r.check(answer)).not.toContain('2025')
    expect(r.check('网页未显示截止日期。')).toBe('网页未显示截止日期。')
    expect(lookup('请核对截止日期 2025/12/14').check(answer)).toBe(answer)
    expect(lookup('帮我设置截止日期提醒').check(answer)).toBe(answer)
    r.observe('browser_screenshot', '{"ok":true}')
    expect(r.check(answer)).toBe(answer)
    const english = createDeadlineReview('When is the deadline?')
    english.observe('browser_get_page', JSON.stringify({ snapshot: '- row "Midterm due date: 2025-12-07 23:00"' }))
    expect(english.check('Midterm deadline: 2025-12-11')).toContain('2025-12-07')
    expect(english.check('Cancelled due to 2026/01/08 weather.')).toBe('Cancelled due to 2026/01/08 weather.')
  })
  it('reads the content of hits, not search terms or a model-written summary', () => {
    const r = createDeadlineReview()
    r.observe('browser_finish', JSON.stringify({ summary: '截止时间 2025/12/14' }))
    r.observe('browser_find', JSON.stringify({ ok: true, query: '12/14', hits: [{ context: line(12) }] }))
    r.observe('browser_get_page', JSON.stringify({ protectedSnapshot: true, snapshot: line(12, '2025/12/14') }))
    expect(r.check('12单元测试截止时间 2025/12/14')).not.toContain('12/14')
    expect(r.check('12单元测试截止时间 2025/12/07')).toContain('12/07')
    expect(createDeadlineReview().check('截止时间 2025/12/14')).toContain('12/14')
  })
})

describe('active and previous browser views', () => {
  it('retires superseded references and input values, preserving historical facts and audit IDs in their own tool pair', () => {
    const old = '- heading "面板" [ref=e1]\n- textbox "查询" [ref=e2] value="输入内容"\n- row "过去展示 3 件"\n- row "过去展示 3 件"'
    const latest = '- heading "面板" [ref=e1]\n- button "删除" [ref=e2]\n- row "现在展示 4 件"'
    const messages = [row('then',{snapshot:old, observation_id:'then'}),row('now',{snapshot:latest})]
    const original = JSON.stringify(messages)
    const output = compactAgentRequestMessages(messages)
    const prior = JSON.parse(output[0].content)
    expect(prior.observation_id).toBe('then')
    expect(prior.previousSnapshot).not.toMatch(/ref=|输入内容/)
    expect(prior.previousSnapshot.match(/过去展示 3 件/g)).toHaveLength(2)
    expect(JSON.parse(output[1].content).snapshot).toBe(latest)
    expect(JSON.stringify(messages)).toBe(original)
  })
  it('does not retire the only live references after a failed read, find, or across user turns', () => {
    const old = row('old',{snapshot:'- button "面板" [ref=e1]'})
    for (const newer of [row('fail',{ok:false,snapshot:'错误'}), row('busy',{busy:true,snapshot:'正在加载'}),
      find('find'),{role:'user',content:'另一个任务'}]) {
      const out = compactAgentRequestMessages([old,newer])
      expect(JSON.parse(out[0].content).snapshot).toContain('ref=e1')
    }
  })
  it('uses a bounded preview of a long already clipped static table, keeping the header and controls', () => {
    const rows = Array.from({length:112},(_,i)=>'- row "编号-'+i+' '+ '很长的项目说明'.repeat(6)+'"')
    const make = (suffix:string) => ['- heading "地点" [ref=e1]', '- row "编号 项目" ',...rows,'- button "继续" [ref=e2]',suffix].join('\n')
    for(const clipped of [false,true]) {
      const text = make(clipped ? '部分正文已省略，用 browser_find 按关键词查找。' : '')
      const result = JSON.parse(compactAgentRequestMessages([row('table',{snapshot:text})])[0].content)
      expect(result.snapshot).toContain('编号 项目')
      expect(result.snapshot).toContain('ref=e2')
      if(clipped) {
        expect(result.snapshotTruncated).toBe(true)
        expect(result.hint).toContain('browser_find')
        expect(result.snapshot.length).toBeLessThan(1800)
      } else expect(result.snapshot).toBe(text)
    }
  })
})
