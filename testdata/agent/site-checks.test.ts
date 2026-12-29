import { describe, expect, it } from 'vitest'
import { allowedStep, checks, compareAnswer, compareStoredAnswer, pageStatus, siteEvidence } from '../../scripts/agent-web/site-checks.mjs'

const listed = {
  ok: true, observed: true, navigation_only: true, repository: { sha256: 'a'.repeat(64) },
  result: { status: 'listed', total: 2, items: [{ title: '数学' }, { title: '数学建模' }] },
}
const reference = siteEvidence('student', listed)
const content = '共两门，《数学》《数学建模》。'
const call = { name: checks.student.tool, status: 'done', result: JSON.stringify(listed) }
const finish = { name: 'browser_finish', status: 'done', result: '{}' }
function assess(patch: Record<string, unknown> = {}, status = 'completed') {
  return compareAnswer('student', reference, { steps: [call, finish], content, ...patch }, status)
}

describe('三站点只读查询的独立对照', () => {
  it('只对被截断的原步骤回读一次，不放行不同来源或无法核实的答案', async () => {
    const receipt = { ...listed, read_only: true, navigation_only: false, observation_id: 'step', text: 'x'.repeat(4200) }
    const ref = { id: 'session', messageId: 'message', stepId: 'step' }
    const message = { id: ref.messageId, content, steps: [{ ...call, id: ref.stepId, result: JSON.stringify(receipt).slice(0, 4000) }] }
    const calls: unknown[] = []
    const compare = (patch = {}, source = message) => compareStoredAnswer('student', reference, source, 'completed', ref.id,
      async (method: string, input: unknown) => {
        calls.push([method, input])
        return { ...ref, result: receipt, name: call.name, status: 'done', ...patch }
      })
    const result = await compare()
    expect(result).toMatchObject({ status: 'completed', matched: 2, storedReceipt: true })
    expect(calls).toEqual([['tools.result', ref]])
    expect(JSON.stringify(result)).not.toMatch(/建模|aaaa|xxxx/)
    expect(message.steps[0].result.length).toBe(4000)
    await compare({}, { ...message, steps: [{ ...call, id: ref.stepId }] })
    expect(calls).toHaveLength(1)
    for (const patch of [{ stepId: 'another' }, { id: 'other' }, { messageId: 'elsewhere' }, { name: 'browser_get_page' },
      { result: { ...receipt, truncated: true } }, { result: { ...receipt, read_only: false } }]) {
      expect((await compare(patch)).status).toBe('unconfirmed')
    }
    expect((await compare({ result: { ...receipt, repository: { sha256: 'b'.repeat(64) } } })).status).toBe('changed')
    expect((await compare({}, { ...message, content: '不知道' })).status).toBe('answer_mismatch')
  })

  it('登录、跨域和错误入口不发起任务', () => {
    expect(pageStatus('student', 'https://i.chaoxing.com/base?t=1')).toBe('ready')
    expect(pageStatus('student', 'https://passport2.chaoxing.com/login')).toBe('login_required')
    expect(pageStatus('portal', 'https://uai.unipus.cn/portal/sso/login')).toBe('login_required')
    expect(pageStatus('portal', 'https://example.org/portal')).toBe('unexpected_page')
    expect(pageStatus('discover', 'https://www.zjooc.cn/course/123')).toBe('unexpected_page')
    expect(pageStatus('discover', 'http://www.zjooc.cn/course')).toBe('unexpected_page')
    expect(allowedStep('student', 'browser_site_chaoxing__login')).toBe(false)
    expect(allowedStep('student', 'browser_click')).toBe(false)
  })

  it('列表范围和网页标题由实际工具回执决定，缺失和空结果单列', () => {
    const three = { ...listed, result: { ...listed.result, total: 3, items: [...listed.result.items, { title: '公开课' }] } }
    expect(siteEvidence('discover', three).expected).toEqual(['数学', '数学建模'])
    expect(siteEvidence('student', three).expected).toHaveLength(3)
    expect(siteEvidence('portal', { ...listed, result: { status: 'observed',
      pages: [{ items: [{ tag: 'button', text: '登录' }, { tag: 'title', text: '首页' }] }] } }).expected).toEqual(['首页'])
    expect(siteEvidence('student', { ...listed, result: { ...listed.result, total: 3 } }).status).toBe('partial')
    expect(siteEvidence('student', { ...listed, result: { status: 'login_required' } }).status).toBe('login_required')
    for (const patch of [{ observed: false }, { workflowPending: true }, { navigation_only: false }, { repository: {} },
      { result: { ...listed.result, noProgress: true } }, { result: { ...listed.result, total: 0, items: [] } }]) {
      expect(siteEvidence('student', { ...listed, ...patch }).status).toBe('unconfirmed')
    }
  })

  it('独立统计站点工具重复、结果不符和版本不一致，输出中不保存课程信息', () => {
    expect(assess()).toMatchObject({ status: 'completed', repeated: false, matched: 2 })
    const repeated = assess({ steps: [call, call, finish] })
    expect(repeated).toMatchObject({ status: 'completed', repeated: true, packageCalls: 2 })
    expect(JSON.stringify(repeated)).not.toMatch(/数学|建模|aaaa/)
    expect(assess({ content: '仅数学建模，两门' }).status).toBe('answer_mismatch')
    expect(assess({ content: '共十二门，数学，数学建模' }).status).toBe('answer_mismatch')
    expect(assess({ steps: [finish] }).status).toBe('no_package')
    expect(assess({}, 'blocked').status).toBe('incomplete')
    const changed = JSON.stringify({ ...listed, repository: { sha256: 'b'.repeat(64) } })
    expect(assess({ steps: [{ ...call, result: changed }] }).status).toBe('changed')
    expect(assess({ steps: [{ ...call, result: changed.slice(0, -1) }] }).status).toBe('unconfirmed')
    expect(assess({ steps: [call, { ...call, result: '{'.repeat(4000) }] })).toMatchObject({
      correct: true, status: 'unconfirmed', evidence: 'clipped', repeated: true,
    })
    expect(assess({ steps: [call, { name: 'browser_click', status: 'done' }] }).status).toBe('unexpected_step')
  })
})
