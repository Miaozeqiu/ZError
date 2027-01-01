import { describe, expect, it } from 'vitest'
import { parseToolArgs } from '../../src/services/agent/toolArgs'

describe('工具参数和历史回执按完整的 JSON 对象读取', () => {
  it.each([
    '{"handle": kind": "step", "label": "4.3.1缝制工序分析"}}',
    '{"handle": {"kind": "control", "name": "play"}',
    '{"kind": "step", "index": 2, oops',
    '{"action":"start","changed":true,',
    '{"action":"status"}{"action":"stop"}',
    'Error: {"watching":true,"result_id":"unverified"}',
    '说明文字 {"loaded":["browser_click"]}',
    '[{"subject_id":42}]', '"quoted"', 'false', 'null', '',
  ])('不拼接、修补或从残片提取字段 %s', raw => {
    expect(parseToolArgs(raw)).toEqual({})
  })

  it('合法 JSON 的字段仅保留在原来的层级，包括导图、题目和工具结果', () => {
    const nested = { subject_id: 9, add: ['a]b'], nodes: [{ id: 3 }], outline: 'a', mermaid: 'graph {}' }
    const args = { handle: { kind: 'step', ...nested }, results: [nested], note: JSON.stringify(nested) }
    expect(parseToolArgs(JSON.stringify(args))).toEqual(args)
    expect(parseToolArgs(JSON.stringify({ ...args, ...nested }))).toEqual({ ...args, ...nested })
  })

  it('不改动字符串中的标点、空格、括号或转义符', () => {
    const args = { text: '  }{ ,, ,} {, ] ] 密码 ·  ', code: 'return { msg: "a,b" }', path: 'a\\b\\c' }
    expect(parseToolArgs(JSON.stringify(args))).toEqual(args)
  })
})
