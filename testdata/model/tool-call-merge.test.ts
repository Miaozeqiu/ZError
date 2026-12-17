import { describe, expect, it } from 'vitest'
import { mergeToolCalls } from '../../src/services/model/toolCallMerge'

const feed = (parts: string[], mode: 'delta' | 'snapshot') => {
  const calls: Array<{ function: { arguments: string } }> = []
  for (const part of parts) {
    mergeToolCalls(calls, [{
      id: 'c1',
      index: 0,
      function: { name: 'browser_eval', arguments: part },
    }], mode)
  }
  return calls[0]?.function.arguments || ''
}

describe('流式工具参数', () => {
  it('delta 分片里单独的 { 会接上，不丢', () => {
    const full = '{"script": "(function(){var a=1;})()"}'
    const parts = ['{"script": "(function()', '{', 'var a=1;', '}', ')()"}']
    expect(feed(parts, 'delta')).toBe(full)
  })

  it('嵌套 items 的 { 也不会丢', () => {
    const full = '{"action":"set","items":[{"label":"a","kind":"video"}]}'
    const parts = ['{"action":"set","items":[', '{', '"label":"a","kind":"video"}]}']
    expect(feed(parts, 'delta')).toBe(full)
  })

  it('连续两个 { 都留下', () => {
    expect(feed(['{', '{'], 'delta')).toBe('{{')
  })

  it('占位 {} 换成后面的增量', () => {
    expect(feed(['{}', '{"a":1}'], 'delta')).toBe('{"a":1}')
  })

  it('snapshot 用更长的累计全文', () => {
    expect(feed(['{"a":1}', '{"a":1,"b":2}'], 'snapshot')).toBe('{"a":1,"b":2}')
  })
})

it('按 ID 和分片序号拼接交错返回的文件查询', () => {
  const calls: any[] = []
  const chunk = (index: number, args: string, id?: string) => ({ id, index, function: { name: 'get_file_info', arguments: args } })
  mergeToolCalls(calls, [chunk(0, '{"path":"', 'tool-alpha'), chunk(1, '{"path":"', 'tool-beta')], 'delta')
  mergeToolCalls(calls, [chunk(1, 'b.csv"}'), chunk(0, 'a.csv"}')], 'delta')
  expect(calls.map(c => [c.id, JSON.parse(c.function.arguments).path])).toEqual([['tool-alpha', 'a.csv'], ['tool-beta', 'b.csv']])
})

it('未附 ID 的非流式批量调用也各自保留', () => {
  const calls: any[] = []
  mergeToolCalls(calls, ['a', 'b'].map(path => ({ function: { name: 'get_file_info', arguments: JSON.stringify({ path }) } })))
  expect(calls).toHaveLength(2)
})

it('同一帧中没有调用 ID 和序号的并行分片按位置组装', () => {
  const calls: any[] = []
  for (const parts of [['{"path":"a', '{"path":"b'], ['.csv"}', '.csv"}']]) {
    mergeToolCalls(calls, parts.map(fragment => ({ function: { name: 'get_file_info', arguments: fragment } })), 'delta')
  }
  expect(calls.map(item => JSON.parse(item.function.arguments).path)).toEqual(['a.csv', 'b.csv'])
})
