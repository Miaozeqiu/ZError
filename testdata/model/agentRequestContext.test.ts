import { describe, expect, it } from 'vitest'
import { compactAgentRequestMessages, estimateRequestTextTokens, projectHistoryImages } from '../../src/services/model/agentRequestContext'
import { estimateContextTokens } from '../../src/services/model/contextBudget'
import { conversationHistory } from '../../src/services/agent/conversationHistory'

const page = (index: number) => ({ role: 'tool', name: 'browser_click', tool_call_id: `c${index}`, content: JSON.stringify({ ok: true, url: `https://example.test/${index}`, snapshot: `current ref=e${index}`, refs: [{ id: `e${index}`, locator: { secretInternal: true } }], frames: [{ id: 'frame1', url: 'https://example.test/child', snapshot: 'duplicate', refs: ['duplicate'] }], preferredFrame: { id: 'frame1', snapshot: 'duplicate' } }) })

describe('browser request context', () => {
  const list = (id: string, fields: Record<string, unknown> = {}) => ({
    role: 'tool', name: 'browser_site_example__catalog', tool_call_id: id,
    content: JSON.stringify({
      ok: true, read_only: true, observed: true, observed_browser_id: 'tab', observation_id: id,
      repository: { id: 'example', revision: '1' },
      result: { status: 'listed', items: [{ id: 'a', title: '课程'.repeat(1100) }], total: 2, next_offset: 1 },
      ...fields,
    }),
  })

  it('重复站点列表在裁剪前只保留最新一份正文，分页、证据和历史引用各自保留', () => {
    const data = [list('old'), { role: 'assistant', tool_calls: [{ id: 'new' }] }, list('new')]
    const original = JSON.stringify(data)
    const out = compactAgentRequestMessages(data)
    expect(JSON.parse(out[0].content)).toMatchObject({ history_ref: 'old', observation_id: 'old',
      result: { total: 2, next_offset: 1, items_same_as: 'new' } })
    expect(JSON.parse(out[0].content).result.items).toBeUndefined()
    expect(out[2].content).toEqual(data[2].content)
    expect(JSON.stringify(data)).toBe(original)
    expect(estimateContextTokens(out)).toBeLessThan(estimateContextTokens(data) * 0.65)
  })

  it('列表前缀超过可见长度时仍比较尾部差异，不能把未看到的尾项当作相同', () => {
    const rows = (id: string) => list(id, { result: { items: [{ title: 'A'.repeat(20000) }, { id }] } })
    const [a, b] = compactAgentRequestMessages([rows('old'), rows('new')])
    expect(JSON.parse(a.content)).toMatchObject({ truncated: true, history_ref: 'old' })
    expect(JSON.parse(b.content)).toMatchObject({ truncated: true, history_ref: 'new' })
    expect(a.content).not.toContain('items_same_as')
  })

  it('长题批次先保留每题的实填值、题号和分页，再按完整题目补充正文', () => {
    const questions = Array.from({ length: 8 }, (_, i) => ({
      id: 'row-' + i, number: i + 1, type: i === 6 ? 'judgement' : 'completion', supported: i !== 5,
      stem: '第' + (i + 1) + '题全文🎧' + '材料'.repeat(950),
      options: i === 6 ? [{ key: 'A', text: '正确', selected: false }, { key: 'B', text: '错误', selected: true }] : [],
      actual: i === 6 ? { choices: ['B'] } : { blanks: i === 7 ? ['', '0.50'] : ['第' + i + '空'] },
      transcript: i === 1 ? 'Long listening transcript. '.repeat(180) : '',
      listening_rows: i === 7 ? ['alignments'.repeat(300)] : undefined,
    }))
    const row = list('long', { result: { questions, total: 9, next_offset: 8, assignment_id: 'test-1' } })
    const before = row.content
    const output = compactAgentRequestMessages([row])[0].content
    const data = JSON.parse(output)
    expect(output.length).toBeLessThanOrEqual(16000)
    expect(data).toMatchObject({ history_ref: 'long', truncated: true, observation_id: 'long',
      result: { total: 9, next_offset: 8, assignment_id: 'test-1' } })
    expect(data.result.questions.map((q: any) => q.actual)).toEqual(questions.map(q => q.actual))
    expect(data.result.questions[0]).toEqual(questions[0])
    expect(data.result.questions[5].supported).toBe(false)
    expect(data.result.questions[7].listening_rows).toBeUndefined()
    expect(data.result.questions[6]).toMatchObject({ id: 'row-6', number: 7, details_omitted: true,
      selected_options: [{ key: 'B', text: '错误' }] })
    expect(data.result.questions[7]).toMatchObject({ details_omitted: true, actual: { blanks: ['', '0.50'] } })
    expect(data.result.questions[7].stem).toBeUndefined()
    expect(data.hint).toContain('read_conversation_history')
    const last = data.result.questions[7]
    const source = conversationHistory({ messages: [{ id: 'turn', transcript: [row] }] } as any, 'read', {
      tool_call_id: data.history_ref, offset: last.history_offset, limit: JSON.stringify(questions[7]).length,
    })
    expect(source).toMatchObject({ ok: true, text: JSON.stringify(questions[7]) })
    expect(row.content).toBe(before)
  })

  it('同轮三份作业间隔十二条消息后仍保留完整题数、实填空和判断题原选项', () => {
    const paper = (id: string, count: number) => list(id, { result:{ status:'questions', total:count, next_offset:-1,
      questions: Array.from({ length:count }, (_, i) => ({ id:id + i, number:i + 1, order:i + 1, supported:true,
        stem:'合成题干'.repeat(80), type:i === count - 1 ? 'judgement' : 'completion',
        actual:i === count - 1 ? {choices:['B']} : {blanks:['0.50','']},
        options:i === count - 1 ? [{key:'A', text:'对', selected:false}, {key:'B', text:'错', selected:true}] : [],
      })) } })
    const between = Array.from({ length:5 }, () => ({ role:'assistant',content:'检查下一个条目' }))
    const rows = [paper('first',4), ...between, paper('next',6), ...between, paper('last',4)]
    const original = JSON.stringify(rows)
    const out = compactAgentRequestMessages(rows)
    const data = [0,6,12].map(i => JSON.parse(out[i].content).result)
    expect(data.map(d => d.questions.length)).toEqual([4,6,4])
    expect(data[0].questions[0].actual.blanks).toEqual(['0.50',''])
    expect(data[0].questions[3].options[1]).toMatchObject({text:'错',selected:true})
    expect(JSON.stringify(rows)).toBe(original)
    expect(JSON.parse(compactAgentRequestMessages(rows, new Set(), undefined, true)[0].content).truncated).toBe(true)
    const nextTurn = [rows[0],{ role:'user',content:'新任务' },...rows.slice(1)]
    expect(JSON.parse(compactAgentRequestMessages(nextTurn)[0].content).truncated).toBe(true)
  })

  it('预算紧张时保留回读索引和明确的题数，不展示半截题目或跨用户恢复', () => {
    const first = list('early', { result:{ status:'questions', total:2, next_offset:-1,
      questions:[1,2].map(i => ({id:'q'+i, number:i, type:'completion', supported:true, stem:'正文'.repeat(700),
        actual:{blanks:['内容'.repeat(1000)]} })) } })
    const tail = Array.from({length:12}, () => ({role:'assistant', content:'下一步'}))
    const out = compactAgentRequestMessages([first,...tail], new Set(), 1400)
    expect(estimateContextTokens(out)).toBeLessThanOrEqual(1400)
    expect(JSON.parse(out[0].content)).toMatchObject({history_ref:'early', question_count:2, question_details_omitted:true})
    expect(out[0].content).not.toContain('正文')
    for (const change of [{read_only:false}, {observed:false}, {observation_id:'other'}, {resultUncertain:true},
      {protectedSnapshot:true}, {sensitive:true}, {pendingOperations:[{id:'op'}]}]) {
      const altered = {...first,content:JSON.stringify({...JSON.parse(first.content),...change})}
      const val = JSON.parse(compactAgentRequestMessages([altered,...tail])[0].content)
      expect(val.result?.questions).toBeUndefined()
      expect(val.question_count).toBeUndefined()
    }
  })

  it('失败、待核验、非只读或缺少逐题实填值时不能生成答案摘要', () => {
    const question = { id: 'q', number: 1, type: 'completion', supported: true,
      stem: '网页正文'.repeat(5000), actual: { blanks: [''] } }
    const result = { questions: [question], next_offset: -1 }
    for (const change of [{ observed: false }, { read_only: false }, { ok: false }, { resultUncertain: true },
      { pendingOperations: [{ id: 'op' }] }, { result: { questions: [{ ...question, actual: undefined }] } },
      { result: { questions: [{ ...question, actual: { blanks: ['很长'.repeat(10000)] } }] } },
      { result: { ...result, noProgress: true } }, { result: { ...result, error: '未就绪' } }, { snapshotStale: true }]) {
      const row = list('bad', { result, ...change })
      const data = JSON.parse(compactAgentRequestMessages([row])[0].content)
      expect(data.history_ref).toBe('bad')
      expect(data.result?.questions).toBeUndefined()
    }
  })

  it('不合并跨用户回合、干预或不同范围的站点回执', () => {
    const original = list('a')
    const result = JSON.parse(original.content).result
    for (const changes of [{ read_only: false }, { observed: false }, { observed_browser_id: 'other' },
      { repository: { id: 'example', revision: '2' } }, { result: { ...result, next_offset: 2 } },
      { result: { ...result, items: [] } }, { pendingOperations: [{ id: 'op1' }] }, { resultUncertain: true },
      { ok: false }, { truncated: true }, { workflowPending: true }]) {
      const other = list('b', changes)
      expect(compactAgentRequestMessages([original, other])[0].content).toBe(original.content)
      expect(compactAgentRequestMessages([other, original])[0].content).toBe(other.content)
    }
    for (const boundary of [{ role: 'user', content: '重新检查' }, { role: 'tool', name: 'browser_click', content: '{}' }]) {
      expect(compactAgentRequestMessages([original, boundary, list('b')])[0].content).toBe(original.content)
    }
  })

  it('先消除重复快照，避免误截断仍能放下的早期工具结果', () => {
    const detail = '关键数据'.repeat(300)
    const snapshot = '页面内容'.repeat(2000)
    const messages = [
      { role: 'user', content: '请核对' },
      { role: 'assistant', tool_calls: [{ id: 'read' }] },
      { role: 'tool', name: 'read', tool_call_id: 'read', content: JSON.stringify({ detail }) },
      ...[0, 1, 2].flatMap(i => [
        { role: 'assistant', tool_calls: [{ id: 'c' + i }] },
        { ...page(i), content: JSON.stringify({ url: 'https://example.test/', snapshot }) },
      ]),
    ]
    expect(estimateContextTokens(messages)).toBeGreaterThan(24576)
    const result = compactAgentRequestMessages(messages)
    expect(estimateContextTokens(result)).toBeLessThan(10000)
    expect(JSON.parse(result[2].content).detail).toBe(detail)
    expect(JSON.parse(result[4].content).snapshot_same_as).toBe('c2')
    expect(JSON.parse(result[8].content).snapshot).toBe(snapshot)
  })

  it('相同网页快照只发最新正文，每次操作的证据和独立历史引用均保留', () => {
    const snapshot = '页面内容'.repeat(300)
    const messages = [0, 1, 2].map(i => ({ ...page(i), content: JSON.stringify({
      ok: true, url: 'https://example.test/', observed_browser_id: 'tab', snapshot,
      operation_id: 'op' + i, observation_id: 'obs' + i, resultUncertain: i === 0,
    }) }))
    const original = JSON.stringify(messages)
    const next = compactAgentRequestMessages(messages)
    expect(estimateContextTokens(next)).toBeLessThan(estimateContextTokens(messages) / 2)
    expect(JSON.parse(next[0].content)).toMatchObject({
      history_ref: 'c0', snapshot_same_as: 'c2', operation_id: 'op0', observation_id: 'obs0', resultUncertain: true,
    })
    expect(JSON.parse(next[1].content)).not.toHaveProperty('snapshot')
    expect(JSON.parse(next[2].content).snapshot).toBe(snapshot)
    expect(JSON.stringify(messages)).toBe(original)
  })

  it('网址、标签页、框架或正文不同，或新回执报错时保留原快照', () => {
    const data = { url: 'https://example.test/', observed_browser_id: 'a', loaderId: '1', snapshot: '页面'.repeat(500) }
    for (const change of [{ url: data.url + 'next' }, { observed_browser_id: 'b' }, { loaderId: '2' },
      { snapshot: data.snapshot + '完成' }, { ok: false }, { truncated: true }]) {
      const messages = [{ ...page(1), content: JSON.stringify(data) }, { ...page(2), content: JSON.stringify({ ...data, ...change }) }]
      expect(JSON.parse(compactAgentRequestMessages(messages)[0].content).snapshot).toBe(data.snapshot)
    }
  })

  it('历史回放只保留任务内容和核对指引，不附加处理说明', () => {
    const image = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'old' } }] }
    const screenshot = { ...image, __agentToolImage: true }
    const latest = { ...screenshot }
    const messages = [
      ...projectHistoryImages([image], 0), screenshot, latest,
      page(0), page(1), page(2), { ...page(3), content: '测试'.repeat(5000) },
    ]
    const replay = compactAgentRequestMessages(messages)
    expect(JSON.stringify(replay)).not.toMatch(/已精简|已省略|未随本次请求发送|原图仍在/)
    expect(replay[0].content).toContain('不猜测图片内容')
    expect(replay[1].content).toContain('重新截图')
    expect(JSON.parse(replay[3].content)).toMatchObject({ history_ref: 'c0', history: expect.stringContaining('最新快照') })
    expect(replay.at(-1).content).toBe('测试'.repeat(4000) + '…')
  })

  it('keeps recent snapshots, frame identity and all tool pairs while removing duplicate indexes', () => {
    const messages = Array.from({ length: 6 }, (_, index) => page(index))
    const original = JSON.stringify(messages)
    const next = compactAgentRequestMessages(messages)
    expect(next.map(item => item.tool_call_id)).toEqual(messages.map(item => item.tool_call_id))
    expect(JSON.parse(next[0].content)).toMatchObject({ ok: true, url: 'https://example.test/0', history: expect.any(String) })
    expect(JSON.parse(next[0].content).snapshot).toBeUndefined()
    const latest = JSON.parse(next[5].content)
    expect(latest.snapshot).toBe('current ref=e5')
    expect(latest.refs).toBeUndefined()
    expect(latest.frames).toEqual([{ id: 'frame1', url: 'https://example.test/child' }])
    expect(latest.preferredFrame).toEqual({ id: 'frame1' })
    expect(JSON.stringify(messages)).toBe(original)
  })

  it('replays a large previous-turn page as a receipt with an archive reference', () => {
    const message = { ...page(3), content: JSON.stringify({ ok: true, observation_id: 'obs3', snapshot: '历史页面'.repeat(500) }) }
    const current = JSON.parse(compactAgentRequestMessages([message])[0].content)
    const previous = JSON.parse(compactAgentRequestMessages([message], new Set(), undefined, true)[0].content)
    expect(previous).toMatchObject({ ok: true, history_ref: 'c3', observation_id: 'obs3' })
    expect(previous.snapshot).toBeUndefined()
    expect(current.snapshot).toBe(JSON.parse(message.content).snapshot)
  })

  it('replaces only old tool image batches and preserves genuine user images and the latest captcha batch', () => {
    const user = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'original' } }] }
    const old = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'old screenshot' } }] }
    const latest = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'captcha' } }, { type: 'image_url', image_url: { url: 'page' } }] }
    const next = compactAgentRequestMessages([user, old, latest], new Set([old, latest]))
    expect(next[0]).toBe(user)
    expect(typeof next[1].content).toBe('string')
    expect(next[2]).toBe(latest)
    expect(Array.isArray(old.content)).toBe(true)
  })

  it('preserves errors, recent question content and user goals', () => {
    const messages = [
      { role: 'user', content: '完整用户目标' },
      ...Array.from({ length: 6 }, (_, index) => page(index)),
      { role: 'tool', name: 'browser_eval', content: JSON.stringify({ questions: ['题目内容'.repeat(800)] }), tool_call_id: 'q' },
    ]
    const next = compactAgentRequestMessages(messages)
    expect(next[0]).toEqual(messages[0])
    expect(next.at(-1)).toEqual(messages.at(-1))
    const errorPage = page(0)
    errorPage.content = JSON.stringify({ ok: false, error: '未找到目标', reason: 'hidden' })
    expect(JSON.parse(compactAgentRequestMessages([errorPage, ...messages])[0].content)).toMatchObject({ error: '未找到目标', reason: 'hidden' })
  })

  it('shrinks accumulated tool text before each request without dropping tool call ids', () => {
    const messages = Array.from({ length: 70 }, (_, index) => ({ ...page(index), content: JSON.stringify({ snapshot: '长页面内容'.repeat(2000), ok: true }) }))
    const before = JSON.stringify(messages)
    const next = compactAgentRequestMessages(messages)
    expect(JSON.stringify(next).length).toBeLessThan(before.length * .1)
    expect(next).toHaveLength(messages.length)
    expect(next[69].tool_call_id).toBe('c69')
    expect(estimateRequestTextTokens('中文abcd')).toBe(3)
  })

  it('indexes older complete tool batches in a large previous turn while keeping user instructions and recent receipts', () => {
    const user = { role: 'user', content: '先核对课程进度，未经确认不要提交。' }
    const batches = Array.from({ length: 65 }, (_, index) => {
      const id = `call-${index}`
      return [
        { role: 'assistant', content: '', tool_calls: [{ id, type: 'function',
          function: { name: 'browser_eval', arguments: JSON.stringify({ script: 'large script '.repeat(360) }) } }] },
        { role: 'tool', tool_call_id: id, name: 'browser_eval', content: JSON.stringify({
          ok: index > 0, status: index === 0 ? 'needs_review' : 'observed',
          operation_id: `operation-${index}`, resultUncertain: index === 0, result: '历史结果'.repeat(500),
        }) },
      ]
    }).flat()
    const messages = [user, ...batches]
    const original = JSON.stringify(messages)
    const budget = 24 * 1024
    const current = compactAgentRequestMessages(messages, new Set(), budget)
    const previous = compactAgentRequestMessages(messages, new Set(), budget, true)
    const retained = previous.filter(item => item.role === 'tool')
    const retainedCalls = previous.flatMap(item => item.tool_calls || []).map(call => call.id)
    const archive = previous.find(item => item.__agentHistory)

    expect(estimateContextTokens(previous)).toBeLessThanOrEqual(budget)
    expect(previous[0]).toEqual(user)
    expect(retainedCalls).toEqual(retained.map(item => item.tool_call_id))
    expect(retained.slice(-2).map(item => item.tool_call_id)).toEqual(['call-63', 'call-64'])
    expect(archive?.content).toContain('"history_ref":"call-0"')
    expect(archive?.content).toContain('"operation_id":"operation-0"')
    expect(archive?.content).toContain('"resultUncertain":true')
    expect(current.filter(item => item.role === 'tool')).toHaveLength(65)
    expect(JSON.stringify(messages)).toBe(original)
  })
})
