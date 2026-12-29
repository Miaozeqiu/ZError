import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => 'https://academy.example/lesson' }))
vi.mock('../../src/services/platform/panelAccess', () => ({ videoWatchFor: () => null }))
import { collectFinishEvidence, judgeFinish } from '../../src/services/agent/finishGate'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { canReviewFinalReply, createTaskCompletionCheck } from '../../src/services/agent/taskCompletion'

describe('通用完成检查', () => {
  it('先前点击未证实只读时，已取得的新页面不能换取成功，不再要求补读', () => {
    const evidence = { reviewRequested: true, unattestedClickRead: true }
    const refused = judgeFinish('done', '已确认', evidence)
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('status=blocked') })
    expect(refused).toMatchObject({ error: expect.not.stringContaining('缺少当前标签') })
    expect(judgeFinish('blocked', '已确认页面内容，无法核实点击影响', evidence)).toMatchObject({ ok: true, status: 'blocked' })
  })
  it('已读到详情但缺少前序点击证明时，建议说明限制，避免反复读取', () => {
    const evidence = { reviewRequested: true, unattestedPopupRead: true }
    expect(judgeFinish('done', '已核对日期', evidence)).toMatchObject({ ok: false, error: expect.stringContaining('不要重复点击') })
    expect(judgeFinish('blocked', '读到日期但无法核验之前的点击', evidence)).toMatchObject({ ok: true })
  })
  it('目标页拒绝访问时不能用自动收尾报完成，不干扰权限诊断或后续成功访问', async () => {
    const url = 'https://academy.example/lesson'
    const snapshot = '- text "仅对成员开放"'
    const goalText = '帮我看下项目清单'
    const click = { kind: 'tool', label: '', id: 'go', name: 'browser_click', status: 'done',
      result: JSON.stringify({ ok: true, httpStatus: 403, url, snapshot }) } as const
    const check = (goal = goalText, step = click, id = 'denied') => collectFinishEvidence(id, 'test', { steps: [step], goalText: goal })
    try {
      expect((await check()).accessDenied).toBeUndefined()
      rememberPageSnap('denied', { url, title: '', snapshot, refs: [], httpStatus: 403 })
      const evidence = await check()
      expect(evidence.accessDenied).toBe(true)
      expect((await check('帮我打开需要成员权限的清单并列出负责人')).accessDenied).toBe(true)
      expect(judgeFinish('done', '已查看项目清单', evidence).ok).toBe(false)
      expect(judgeFinish('blocked', '需要项目权限', evidence)).toMatchObject({ ok: true, status: 'blocked' })
      const state = { steps: [click], todos: [], goalText, accessDenied: evidence.accessDenied }
      expect(canReviewFinalReply(state)).toBe(false)
      const end = createTaskCompletionCheck(() => state)
      expect(end.beforeComplete(3)).toBeUndefined()
      expect(end.outcome).toBe('blocked')
      for (const question of ['看看我能不能访问项目清单', '我有没有权限查看？', '检查 HTTP 403 的原因', 'Do I have access?']) {
        expect((await check(question)).accessDenied).toBeUndefined()
      }
      expect((await check(goalText, click, 'different')).accessDenied).toBeUndefined()
      expect((await check(goalText, { ...click, result: JSON.stringify({ url, snapshot, httpStatus: 403, snapshotStale: true }) })).accessDenied).toBeUndefined()
      rememberPageSnap('denied', { url, title: '', snapshot: '403 拒绝访问', refs: [] })
      expect((await check()).accessDenied).toBeUndefined()
    } finally { invalidatePageSnap('denied') }
  })
  it('由模型结合仓库回执判断任务语义，宿主不按网站路径强制补读', () => {
    expect(judgeFinish('done','已核对本轮结果。',{ url:'https://academy.example/lesson', pageSummary:true })).toMatchObject({ok:true,status:'done'})
  })
  it('活动视频、未完成计划和未完成清单不能被普通 done 结束', () => {
    for (const evidence of [{playing:true},{watching:true},{planTotal:2,planDone:1},{todos:[{id:'one',text:'核对',status:'pending' as const}]}]) {
      expect(judgeFinish('done','已完成',evidence).ok).toBe(false)
    }
    expect(judgeFinish('watching','正在等待',{watching:true}).ok).toBe(true)
    expect(judgeFinish('watching','正在等待').ok).toBe(false)
  })
  it('明确阻塞、状态与摘要校验仍生效', () => {
    expect(judgeFinish('blocked','请核对登录账号。',{packagePending:true}).ok).toBe(true)
    expect(judgeFinish('done','').ok).toBe(false)
    expect(judgeFinish('invalid','摘要').ok).toBe(false)
    expect(judgeFinish('blocked','无').ok).toBe(false)
  })
  it('只读复核需要新证据，不能要求完成整站任务', () => {
    expect(judgeFinish('done','只读检查完毕',{reviewRequested:true}).ok).toBe(false)
    expect(judgeFinish('done','只读检查完毕',{reviewRequested:true,reviewObservationId:'new'}).ok).toBe(true)
  })
  it('只采纳当前标签、当前工具调用的工作流状态', async () => {
    const step = { id:'call',name:'browser_site_academy__study',status:'done',kind:'tool',result:JSON.stringify({ok:true,observation_id:'call',observed_browser_id:'tab',result:{workflowPending:true}}) } as any
    const evidence = await collectFinishEvidence('tab','chat',{steps:[step]})
    expect(evidence.packagePending).toBe(true)
    expect(judgeFinish('done','完成',evidence).ok).toBe(false)
    expect((await collectFinishEvidence('other','chat',{steps:[step]})).packagePending).toBe(false)
    step.result=JSON.stringify({ok:true,observation_id:'older',observed_browser_id:'tab',result:{workflowPending:true}})
    expect((await collectFinishEvidence('tab','chat',{steps:[step]})).packagePending).toBe(false)
  })
})

it('超长回执和短回执必须给出相同的结束判定，保留只读来源与文档绑定', async () => {
  const { projectToolResult } = await import('../../src/services/model/toolResultProjection')
  for (const length of [20, 17000]) {
    const binding = { id: 'academy', revision: 'aa', sha256: 'digest' }
    const original = { ok: true, observed: true, observed_at: 123, observation_id: 'call', observed_browser_id: 'tab',
      read_only: true, repository: binding, result: { workflowPending: true, body: 'A'.repeat(length) } }
    const result = projectToolResult(JSON.stringify(original), 16000, 'call')
    expect(JSON.parse(result)).toMatchObject({ read_only: true, observed_at: 123, repository: binding })
    const step = { id: 'call', name: 'browser_site_academy__study', status: 'done', kind: 'tool', result } as any
    const evidence = await collectFinishEvidence('tab', 'chat', { steps: [step] })
    expect(evidence.packagePending).toBe(true)
    expect(judgeFinish('done', '完成', evidence).ok).toBe(false)
    expect(judgeFinish('blocked', '需要处理待办', evidence).ok).toBe(true)
  }
})

it('独立回执不依赖显示文本，拒绝把未登录的结果当成已完成登录', async () => {
  const step = { id: 'a', name: 'browser_site_academy__login', status: 'done', kind: 'tool', result: '{}',
    receipt: { ok: true, observed: true, read_only: true, result: { loggedIn: false } } } as any
  const finish = async (goalText: string) => judgeFinish('done', '核对完成',
    await collectFinishEvidence('tab', 'chat', { steps: [step], goalText }))
  expect((await finish('帮我登录')).ok).toBe(false)
  expect((await finish('查看是否登录')).ok).toBe(true)
  step.receipt.read_only = false
  expect((await finish('查看是否登录')).ok).toBe(false)
})

it('无观察的新待办和同标签其他工具的成功都不能覆盖原流程', async () => {
  const step = (id: string, name: string, result: object, observed = true) => ({
    id, name, status: 'done', kind: 'tool', result: JSON.stringify({
      ok: true, result, ...(observed ? { observation_id: id, observed_browser_id: 'tab' } : {}),
    }),
  }) as any
  const name = 'browser_site_academy__study'
  const steps = [step('start', name, { workflowPending: true }, false)]
  const check = async () => (await collectFinishEvidence('tab', 'chat', { steps })).packagePending
  expect(await check()).toBe(true)
  steps.push(step('unrelated', 'browser_site_other__read', {}))
  expect(await check()).toBe(true)
  steps.push(step('end', name, { workflowPending: false }))
  expect(await check()).toBe(false)
})

it('明确要求完成时保留仓库内层 complete，旧待办不能用缺字段或无关工具的回执解除', async () => {
  const step = (id: string, result: object, name = 'browser_site_academy__workflow') => ({
    id, name, status: 'done', kind: 'tool', result: JSON.stringify({ ok: true, observed: true,
      observed_browser_id: 'tab', observation_id: id, result }),
  }) as any
  const unfinished = step('1', { complete: false })
  const judge = async (goalText: string, steps: any[], prior: any[] = []) =>
    judgeFinish('done', '核对结束', await collectFinishEvidence('tab', 'chat', { goalText, steps, prior })).ok
  expect(await judge('看看还有哪些未完成', [unfinished])).toBe(true)
  expect(await judge('开始播放当前视频', [unfinished])).toBe(true)
  expect(await judge('完成当前任务', [unfinished])).toBe(false)
  expect(await judge('完成当前任务', [step('2', {})], [unfinished])).toBe(false)
  expect(await judge('完成当前任务', [step('3', { complete: true }, 'browser_site_other__workflow')], [unfinished])).toBe(false)
  expect(await judge('完成当前任务', [step('4', { complete: true })], [unfinished])).toBe(true)
})

it('恢复工具只能凭同一个检查点的宿主观察解除待办，仓库正文不能指定恢复来源', async () => {
  const name = 'browser_site_academy__work'
  const prior = [{ id: 'work', name, status: 'done', receipt: { ok: true, workflow_id: 'first', result: { workflowPending: true } } }]
  const done = async (fields: object) => {
    const resume = { id: 'resume', name: 'browser_workflows', status: 'done', result: JSON.stringify({
      ok: true, observed_browser_id: 'tab', observation_id: 'resume', result: { complete: true, workflow_tool: name }, ...fields,
    }) } as any
    return judgeFinish('done', '核对完成', await collectFinishEvidence('tab', 'chat', { steps:[resume], prior })).ok
  }
  expect(await done({ workflow_id: 'first' })).toBe(false)
  expect(await done({ workflow_id: 'other', workflow_tool: name })).toBe(false)
  expect(await done({ workflow_id: 'first', workflow_tool: name })).toBe(true)
})
