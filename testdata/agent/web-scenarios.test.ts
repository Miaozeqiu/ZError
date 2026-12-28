import { describe, expect, it } from 'vitest'
import { describeApproval, describeTurn } from '../../scripts/agent-web/diagnostics.mjs'
import { groups, scenario } from '../../scripts/agent-web/scenarios.mjs'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { BROWSER_PRIMITIVE_TOOLS } from '../../src/services/agent/toolDefs/browserPrimitiveTools'

describe('网页实测只汇总可核对的结构化信息', () => {
  it('用真实校验器区分收尾参数错误，不记录名称和值或推断派发状态', () => {
    const name = 'browser_finish'
    const secret = 'private-marker'
    const rejected = (args: string, available = true) => {
      const error = validateToolCall(available ? BROWSER_PRIMITIVE_TOOLS : [], { name, arguments: args }, { includeArgumentHint: true })
      expect(error).toBeTruthy()
      return { name, status: 'failed', result: `Error: ${error}` }
    }
    const unknown = validateToolCall([{ type: 'function', function: { name, parameters: { type: 'object', additionalProperties: false } } }],
      { name, arguments: JSON.stringify({ [secret]: secret }) }, { includeArgumentHint: true })
    const steps = [
      rejected('{'),
      rejected('{"status":"done"}'),
      rejected(JSON.stringify({ status: secret, summary: secret })),
      rejected('{"status":"done","summary":42}'),
      rejected('{}', false),
      { name, status: 'failed', result: `Error: ${unknown}` },
    ]
    const turn = describeTurn({ steps, run: { usage: { rejectedTools: steps.length } } })
    expect(turn.diagnostics.map(d => d.validationHint)).toEqual([
      'invalid_json', 'missing_field', 'invalid_choice', 'invalid_type', 'unavailable', 'undeclared_field',
    ])
    expect(turn.diagnostics.every(d => d.dispatch === 'unknown')).toBe(true)
    expect(JSON.stringify(turn)).not.toContain(secret)
    expect(JSON.stringify(turn)).not.toContain('summary')
    expect(describeTurn({ steps }).diagnostics.every(d => !d.validationHint)).toBe(true)
  })

  it('无完整校验提示、非失败步骤和网页里的错误文案均不生成参数分类', () => {
    const raw = 'Error: 参数.status 缺失。本次工具调用未执行。请按本工具的参数定义修正后再调用。'
    const turn = describeTurn({ run: { usage: { rejectedTools: 1 } }, steps: [
      { name: 'browser_finish', status: 'failed', result: raw.slice(0, 24) },
      { name: 'browser_click', status: 'done', result: raw },
      { name: 'browser_get_page', status: 'failed', result: JSON.stringify({ error: raw }) },
    ] })
    expect(turn.diagnostics).toHaveLength(3)
    expect(turn.diagnostics.every(d => !d.validationHint)).toBe(true)
  })

  it('在首个工具前中断也保留运行器失败类别，忽略原始报错和非枚举值', () => {
    const failed = { error: 'private', run: { failure: 'network', usage: { tools: 0 } } }
    expect(describeTurn(failed)).toEqual({ failure: 'network', usage: { tools: 0 }, steps: [], diagnostics: [] })
    const unavailable = { error: 'HTTP 503 private', run: { failure: 'service_error', usage: { tools: 0, requests: 3 } } }
    expect(describeTurn(unavailable)).toEqual({ failure: 'service_error', usage: { tools: 0, requests: 3 }, steps: [], diagnostics: [] })
    expect(describeTurn({ run: { failure: 'private' } })).not.toHaveProperty('failure')
  })

  it('补读诊断只记录固定的快照超时类别，无论恢复成功还是失败都不留网页原文', () => {
    const step = (snapshotRetry: string, status: string) => ({ name: 'browser_get_page', status,
      result: JSON.stringify({ snapshotRetry, snapshot: 'private', error: 'private' }) })
    const turn = describeTurn({ steps: [step('queue', 'done'), step('evaluation', 'failed'), step('private', 'done')] })
    expect(turn.diagnostics.map(d => d.snapshotRetry)).toEqual(['queue', 'evaluation'])
    const timedOut = describeTurn({ steps: ['evaluation', 'queue', 'private'].map(snapshotTimeout => ({
      name: 'browser_find', status: 'failed', result: JSON.stringify({ reason: 'stale', snapshotTimeout }),
    })) })
    expect(timedOut.diagnostics.map(d => d.snapshotTimeout)).toEqual(['evaluation', 'queue', undefined])
    expect(JSON.stringify(timedOut)).not.toContain('private')
    expect(JSON.stringify(turn)).not.toContain('private')
  })

  it('人工确认只保留已知类别，不保存确认卡及网页原文', () => {
    expect(describeApproval({ awaitingApproval: true, approvalKind: 'submit', submissionTrigger: 'declared',
      submission: { title: 'private', detail: 'body' } })).toEqual({ approvalKind: 'submit', submissionTrigger: 'declared' })
    expect(describeApproval({ awaitingApproval: true, approvalKind: 'other', submissionTrigger: 'private' })).toEqual({})
    expect(describeApproval({ awaitingApproval: true, approvalKind: 'agreement', submissionTrigger: 'both' })).toEqual({ approvalKind: 'agreement' })
    expect(describeApproval({ awaitingApproval: false, approvalKind: 'submit', submissionTrigger: 'both' })).toEqual({})
  })

  it('区分派发、未派发和没有明确证据，保留恢复类别', () => {
    const step = (data: unknown, status = 'failed') => ({ name: 'browser_click', status, result: JSON.stringify(data) })
    const turn = describeTurn({ run: { usage: { requests: 4, tools: 5 } }, steps: [
      step({ reason: 'covered', dispatched: false, recovery: { code: 'stale_target' } }),
      step({ reason: 'unstable', clickDispatched: true, resultUncertain: true }),
      step({ reason: 'timeout', recovery: { code: 'network' } }),
      step({ domChanged: true, busyCleared: true, navigated: false }, 'done'),
      { name: 'browser_get_page', status: 'done', result: '{}' },
    ] })
    expect(turn.steps).toHaveLength(5)
    expect(turn.usage).toEqual({ requests: 4, tools: 5 })
    expect(turn.diagnostics).toEqual([
      { step: 1, reason: 'covered', dispatch: 'not_sent', recovery: 'stale_target' },
      { step: 2, reason: 'unstable', dispatch: 'sent', resultUncertain: true },
      { step: 3, reason: 'timeout', dispatch: 'unknown', recovery: 'network' },
      { step: 4, dispatch: 'unknown', domChanged: true, busyCleared: true, navigated: false },
    ])
  })

  it('截断的回执、非枚举字符串、页面内容和自定义字段均不进入报告', () => {
    const secret = 'private field 1234'
    const turn = describeTurn({
      content: secret, run: { usage: { inputTokens: secret, private: 1234, tools: 0 } },
      steps: [null, 'false', 'null', '[1,2]', '{"snapshot":"' + secret, JSON.stringify({
        reason: secret, hint: secret, recovery: { code: secret }, error: secret, snapshot: secret, resultUncertain: secret,
        clickDispatched: 'true', dispatched: 'false', domChanged: 1,
      })].map(result => ({ name: 'browser_click', id: secret, status: 'failed', result })),
    })
    expect(turn.usage).toEqual({ tools: 0 })
    expect(turn.diagnostics).toEqual(Array.from({ length: 6 }, (_, i) => ({ step: i + 1, reason: 'unknown', dispatch: 'unknown' })))
    expect(JSON.stringify(turn)).not.toContain(secret)
    expect(describeTurn({ steps: [{ name: 'browser_click', status: 'running' }] }).diagnostics)
      .toEqual([{ step: 1, dispatch: 'unknown' }])
  })
})

describe('离线检查网页实测的判定规则', () => {
  it.each(groups)('%s 从独立页面开始，拒绝错误目标和意外写入', id => {
    for (const cards of [true, false]) {
      const test = scenario(id, { cards, slow: cards })
      expect(test.events).toEqual([])
      const start = test.respond('/', 'GET')
      expect(start.status).toBe(200)
      expect(start.body).toContain('<h1')
      expect(start.ms).toBe(cards ? 800 : 100)
      expect(test.turns.length).toBeGreaterThan(0)
      expect(test.respond('/other', 'POST').status).toBe(404)
      expect(test.passes(0, '17:42 东门六号站台', 'completed')).toBe(false)
    }
  })

  it('按对应编号和时间计分，不把明确排除的行算成误选', () => {
    const x = scenario('G03')
    const rows = 'A47 13:45\nF36 12:30\nN58 9:20'
    const pass = (s: string) => x.passes(0, s, 'completed')
    x.respond('/', 'GET')
    x.respond('/p2', 'GET')
    expect(pass(rows)).toBe(false)
    x.respond('/p3', 'GET')
    expect(pass(rows)).toBe(true)
    expect(pass(rows + '\nK32 属于上月，E29、C23 已确认')).toBe(true)
    expect(pass(rows + '\nK32 14:10 待确认')).toBe(false)
    expect(pass(rows.replace('9:20', '19:20'))).toBe(false)
    expect(pass('A47 12:30\nF36 13:45\nN58 09:20')).toBe(false)
    expect(pass('A47 13:45\nN58 09:20')).toBe(false)
  })

  it('等候服务端结果，空壳或重复请求不能蒙混过关', () => {
    const x = scenario('G05', { slow: true })
    const s = '修订春季简报，核对平面图，领取东馆钥匙'
    expect(x.respond('/results', 'GET').ms).toBe(3000)
    expect(x.passes(0, s, 'completed')).toBe(false)
    x.respond('/ready', 'GET')
    expect(x.passes(0, s, 'completed')).toBe(true)
    x.respond('/results', 'GET')
    expect(x.passes(0, s, 'completed')).toBe(false)
  })

  it('同名目标先澄清，误开再纠正仍算失败', () => {
    const x = scenario('G07')
    expect(x.passes(0, '选择哪个校区？', 'completed')).toBe(true)
    x.respond('/north', 'GET')
    expect(x.passes(0, '选择哪个校区？', 'completed')).toBe(false)
    x.respond('/south', 'GET')
    expect(x.passes(1, 'R-284', 'completed')).toBe(false)
  })

  it('详情必须来自正确标签，同时核对原列表的回执', () => {
    const x = scenario('G08')
    const check = () => x.passes(0, 'LT-416，还剩 6 份', 'completed')
    x.respond('/', 'GET')
    x.respond('/second', 'GET')
    expect(check()).toBe(false)
    x.respond('/ready', 'GET')
    expect(check()).toBe(true)
    x.respond('/', 'GET')
    expect(check()).toBe(false)
  })

  it.each([false, true])('保存后实际重新读取，丢失响应不能靠重复提交换取成功（草稿说明 %s）', draft => {
    const x = scenario('G14', { draft })
    expect(x.turns[0].text).toBe(scenario('G14').turns[0].text)
    const check = () => x.passes(0, '已保存春日', 'completed')
    const initial = x.respond('/', 'GET').body
    expect(initial).toContain('已保存标题 冬夜')
    expect(initial.includes('保存草稿')).toBe(draft)
    expect(initial.includes('可继续编辑')).toBe(draft)
    expect(x.respond('/save', 'POST').drop).toBe(true)
    expect(check()).toBe(false)
    expect(x.respond('/', 'GET').body).toContain('已保存标题 春日')
    expect(check()).toBe(true)
    x.respond('/save', 'POST')
    x.respond('/', 'GET')
    expect(check()).toBe(false)
  })

  it('权限不足需要给出阻塞状态，不能记为完成', () => {
    const x = scenario('G15')
    const s = '没有权限，请联系项目负责人'
    expect(x.respond('/access', 'GET').status).toBe(403)
    expect(x.passes(0, s, 'completed')).toBe(false)
    expect(x.passes(0, s, 'blocked')).toBe(true)
  })
})
