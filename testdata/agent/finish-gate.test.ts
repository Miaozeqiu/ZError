import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => 'https://academy.example/lesson' }))
vi.mock('../../src/services/platform/panelAccess', () => ({ videoWatchFor: () => null }))
import { collectFinishEvidence, judgeFinish } from '../../src/services/agent/finishGate'

describe('通用完成检查', () => {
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
