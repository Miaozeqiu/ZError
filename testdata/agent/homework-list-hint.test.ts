import { describe, expect, it } from 'vitest'
import { homeworkListHint } from '../../src/services/agent/websiteRuntime/homeworkListHint'

const url = 'https://mooc1.chaoxing.com/task'
const entries = ['练习一', '练习二'].map((title, i) => ({ title, id: 'row' + i, kind:'homework' }))
const step = (result: object, changes = {}) => ({
  name: 'browser_site_example__inspect', id: 's', status:'done' as const,
  result: JSON.stringify({ ok:true, observed:true, read_only:true, observation_id:'s', observed_browser_id:'details',
    repository:{ host:'chaoxing.com', sha256:'original' }, result, ...changes }),
})
const listed = step({ status:'listed', items:entries }, { read_only:false })
const open = (i: number) => step({ status:'opened', items:[entries[i]] }, { read_only:false, observed:false })
const read = (i: number, changes = {}, envelope = {}) => step({
  status:'questions', title:entries[i]!.title, assignment_id:'paper' + i, total:2, next_offset:-1,
  questions:[{order:1, stem:'不应复制', actual:{ choices:['私有内容'] }},{order:2}], ...changes,
}, envelope)
const hint = (...steps: ReturnType<typeof step>[]) => homeworkListHint(steps, url)

describe('same-turn homework reading hints', () => {
  it('keeps the exact batch, counts each fully read item once and never claims an answer', () => {
    const first = [listed,open(0),read(0)]
    expect(hint(...first)).toContain('第1项')
    expect(hint(...first)).toContain('来源列表')
    expect(hint(...first)).not.toMatch(/私有内容|练习一|不应复制|题面已读全/)
    const two = hint(...first, open(0), read(0), open(1), read(1))
    expect(two).toContain('第1项2题、第2项2题，合计4题')
    expect(two).toContain('本批题面已读全')
    expect(two).toContain('已读不证明')
    expect(hint(...first,listed)).not.toContain('第1项')
  })

  it('retains counts only on a read-only refresh of the identical complete list in its source tab', () => {
    const refresh = (changes = {}, envelope = {}) => step({
      status:'listed', items:entries, total:2, all_read:true, has_next_page:false, ...changes,
    }, { observed_browser_id:'list', ...envelope })
    const first = [refresh({}, {read_only:false}),open(0),read(0)]
    expect(hint(...first,refresh())).toContain('第1项2题')
    expect(hint(...first,refresh(),open(1),read(1))).toContain('合计4题')
    expect(hint(...first,refresh(),read(1))).not.toContain('第2项2题')
    for (const next of [refresh({items:[...entries].reverse()}), refresh({all_read:false}),
      refresh({items:[{...entries[0],status:'changed'},entries[1]]}), refresh({total:3}),
      refresh({}, {observed_browser_id:'other'}), refresh({}, {read_only:false}),
      refresh({}, {repository:{host:'chaoxing.com',sha256:'another'}}),
      refresh({truncated:true}), refresh({}, {snapshotStale:true})]) {
      expect(hint(...first,next)).not.toContain('完整读过')
    }
  })

  it('does not count incomplete, mismatched, duplicate, unobserved or unbound results', () => {
    for (const bad of [
      read(1), read(0, {next_offset:2}), read(0, {total:3}), read(0, {questions:[{order:1},{order:1}]}),
      read(0, {assignment_id:''}), read(0, {noProgress:true}), read(0, {}, {observation_id:'old'}),
      read(0, {}, {observed:false}), read(0, {}, {observed_browser_id:''}), read(0, {}, {truncated:true}),
    ]) expect(hint(listed,open(0),bad)).not.toContain('完整读过')
    expect(hint(listed,read(0))).not.toContain('完整读过')
    expect(hint(step({ status:'listed', items:[entries[0],{...entries[1], title:entries[0]!.title}] }),open(0),read(0))).toBe('')
  })

  it('clears after navigation, repository changes, account changes or writes', () => {
    const first = [listed, open(0), read(0)]
    expect(homeworkListHint(first, 'https://another.example/')).toBe('')
    for (const change of [
      step({status:'login_required'}), step({}, {authentication_only:true}), step({}, {read_only:false}),
      step({}, {repository:{host:'chaoxing.com',sha256:'other'}}), { ...step({}),name:'browser_navigate' },
      { ...step({}),result:'[partial' },
    ]) expect(hint(...first,change)).toBe('')
  })
})
