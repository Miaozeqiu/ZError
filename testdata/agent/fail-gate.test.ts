import { afterEach, describe, expect, it } from 'vitest'
import {
  clearFailGate,
  failFingerprint,
  noteFailAttempt,
  shouldBlockRepeatFail,
} from '../../src/services/agent/failGate'

describe('failGate', () => {
  afterEach(() => clearFailGate())

  it('批量勾选按目标和状态区分，改变 JSON 字段顺序不能绕过拦截', () => {
    const tool = 'browser_set_checked'
    const batch = { items: [{ ref: 'e1', checked: true }, { selector: '.answer', nth: 2, checked: true }] }
    noteFailAttempt('s', tool, batch, false)
    noteFailAttempt('s', tool, batch, false)
    const blocked = (items: unknown[]) => shouldBlockRepeatFail('s', tool, { items }).block
    expect(blocked([{ checked: true, ref: 'e1' }, { checked: true, nth: 2, selector: '.answer' }])).toBe(true)
    expect(blocked([{ ref: 'e2', checked: true }, batch.items[1]])).toBe(false)
    expect(blocked([{ ref: 'e1', checked: false }, batch.items[1]])).toBe(false)
    expect(blocked([batch.items[0], { selector: '.answer', nth: 3, checked: true }])).toBe(false)
  })

  it('同一 mid 第三次拒绝', () => {
    const args = { mid: '3891435464871617160757972', label: '视频2' }
    expect(shouldBlockRepeatFail('s1', 'browser_study_play', args).block).toBe(false)
    noteFailAttempt('s1', 'browser_study_play', args, false)
    noteFailAttempt('s1', 'browser_study_play', args, false)
    const third = shouldBlockRepeatFail('s1', 'browser_study_play', args)
    expect(third.block).toBe(true)
    expect(third.hint).not.toContain('see.json')
    expect(third.hint).toContain('快照重新定位')
  })

  it('成功或指纹变化则清零', () => {
    const a = { mid: '1' }
    const b = { mid: '2' }
    noteFailAttempt('s1', 'browser_study_play', a, false)
    noteFailAttempt('s1', 'browser_study_play', a, false)
    noteFailAttempt('s1', 'browser_study_play', a, true)
    expect(shouldBlockRepeatFail('s1', 'browser_study_play', a).block).toBe(false)
    noteFailAttempt('s1', 'browser_study_play', a, false)
    noteFailAttempt('s1', 'browser_study_play', b, false)
    expect(shouldBlockRepeatFail('s1', 'browser_study_play', a).block).toBe(false)
  })

  it('play 指纹跟 mid / label / videoIndex', () => {
    expect(failFingerprint('browser_study_play', { mid: '1', label: '视频2' }))
      .toBe(failFingerprint('browser_study_play', { mid: '1', label: '视频2' }))
    expect(failFingerprint('browser_study_play', { mid: '1' }))
      .not.toBe(failFingerprint('browser_study_play', { mid: '2' }))
  })
  it('文案点击按文字和 frame 区分，不误拦不同控件，也不能通过工具别名绕过', () => {
    const one = { text: '提交', frame: 'first' }
    expect(failFingerprint('browser_click', one)).toBe(failFingerprint('browser_click_text', one))
    expect(failFingerprint('browser_click', one)).not.toBe(failFingerprint('browser_click', { text: '下一页', frame: 'first' }))
    expect(failFingerprint('browser_click_text', one)).not.toBe(failFingerprint('browser_click_text', { text: '提交', frame: 'second' }))
  })
})
