import { expect, it } from 'vitest'
import { runtimeBinding, runtimeFixture, objectSchema } from './fixtures/websiteRuntime'
import { LOAD_AGENT_TOOLS, loadAgentTools, modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { websiteRuntimeTools, type WebsiteCommandName } from '../../src/services/agent/websiteRuntime/protocol'
import { validateToolCall } from '../../src/services/agent/core/tools'

const fixture = () => {
  const runtime = runtimeFixture()
  const add = (name: string, description: string, commands: WebsiteCommandName[], confirm = false) =>
    runtime.tools.push({ name, description, commands, result: objectSchema(),
      parameters: confirm ? objectSchema({ confirm: { type: 'boolean' } }) : objectSchema() })
  add('login', '登录本站', ['credentials.request'])
  add('queue', '进入个人列表', ['document.click', 'document.query'])
  add('details', '读取订单或填写备注', ['document.query', 'document.fill'])
  add('confirm_order', '确认订单', ['document.click'], true)
  add('edit_order', '修改订单', ['document.fill'])
  add('start', '执行流程', ['workflow.checkpoint'])
  add('upload', '上传记录', ['service.request'])
  add('generate', '生成订单', ['model.generate'])
  add('launch', '播放', ['media.play'])
  const catalog = websiteRuntimeTools('academy', runtime)
  const base = runtimeBinding(runtime)
  const resolve = (name: string) => {
    const tool = runtime.tools.find(item => 'browser_site_academy__' + item.name === name)
    return tool && { ...base, tool }
  }
  const active = { role: 'assistant', status: 'streaming', steps: [] as any[], run: {} as any }
  const select = (content: string, tools = catalog) => modelAgentTools(tools, {
    browserId: 'order', messages: [{ role: 'user', content }, active],
  } as any, undefined, resolve)
  const visible = (content: string, tools = catalog) => select(content, tools)
    .map(t => t.function.name).filter(name => name.startsWith('browser_site_')).map(name => name.split('__')[1])
  return { catalog, resolve, select, visible, active }
}

it('明确登录或查列表时暂缓无关参数，所有工具仍可按名发现且必须通过原参数校验', () => {
  const { catalog, visible, select, active } = fixture()
  expect(visible('帮我登录交易中心。')).toEqual(['login'])
  const question = '查一下没处理的订单有哪些'
  expect(visible(question)).toEqual(['read_catalog', 'login', 'queue', 'details'])
  expect(visible('有哪些订单？只看列表，不进入详情，不要提交。')).toEqual(visible(question))
  expect(visible('查一下订单并进入详情')).toHaveLength(catalog.length)
  const name = 'browser_site_academy__confirm_order'
  expect(select(question).find(t => t.function.name === LOAD_AGENT_TOOLS)?.function.description).toContain(name)
  expect(validateToolCall(catalog, { name, arguments: '{}' })).toContain('confirm')
  expect(validateToolCall(catalog, { name, arguments: '{"confirm":true}' })).toBeUndefined()
  active.steps.push({ name: LOAD_AGENT_TOOLS, status: 'done', result: loadAgentTools(catalog, [name]) })
  expect(visible(question)).toContain('confirm_order')
  expect(visible(question, catalog.filter(t => t.function.name !== name))).not.toContain('confirm_order')
})

it('查询里的并列限制和既有状态不预加载写工具，肯定操作和混合目标保留完整定义', () => {
  const { catalog, visible } = fixture()
  const lookup = visible('还有哪些未交的作业？')
  expect(lookup.length).toBeLessThan(catalog.length)
  for (const goal of [
    '这门课还有哪些作业没交？只查本页的作业列表，列出未交作业名称和数量，不打开或修改任何作业。如果登录失效或没有权限就告诉我，不要登录。',
    '查看已提交的作业，只核对记录，不要填写、修改或提交。',
    '帮我列出未提交的作业，不用打开和填写。',
    '查询尚未保存的草稿，不要再修改或删除。',
  ]) expect(visible(goal), goal).toEqual(lookup)
  for (const goal of [
    '查看作业，不打开题目，然后修改标题。',
    '查询未提交的作业并填写，别提交。',
    '只看未提交的，再帮我打开第二个。',
    '查看订单，不要修改，提交就行。',
    '查看订单，不修改而是删除。',
    '查询已提交的作业，有退回就修改。',
    '看看作业，不提交也要保存。',
  ]) expect(visible(goal), goal).toHaveLength(catalog.length)
})

it('短追问、复合目标、恢复、失效、未决操作及小目录均保留完整可用定义', () => {
  const { active, visible, catalog, resolve } = fixture()
  for (const goal of ['继续', '就这个', '查询后修改订单', '登录然后打开订单', '看看并保存', 'read then submit', '点击这个', '调用 browser_site_academy__upload 查询']) {
    expect(visible(goal)).toHaveLength(catalog.length)
  }
  const goal = '还有哪些订单没处理？'
  expect(visible(goal, catalog.slice(0, 6))).toHaveLength(6)
  for (const run of [{ recoveredFrom: 'prior' }, { usage: { rejectedTools: 1 } }, { operations: [{ state: 'uncertain' }] }]) {
    active.run = run
    expect(visible(goal)).toHaveLength(catalog.length)
  }
  active.run = {}
  const name = catalog[0].function.name
  const { revision, siteId: id, runtime } = resolve(name)!
  const repository = { id, revision, sha256: runtime.bundle.sha256 }
  for (const step of [{ name, status: 'failed' }, { name, receipt: { repository, result: { noProgress: true } } },
    { name, receipt: { repository: { ...repository, revision: 'different' } } }, { name, receipt: { repository, workflowPending: true } }]) {
    active.steps = [step]
    expect(visible(goal)).toHaveLength(catalog.length)
  }
  active.steps = [{ name, kind: 'tool', status: 'done', receipt: { repository } }]
  expect(visible(goal)).toHaveLength(4)
})

it('工具声明了只读模式，即使名称和说明没有查询关键词，也能发现。声明不授予写入权限', () => {
  const { resolve, visible } = fixture()
  const entry = resolve('browser_site_academy__start')!.tool
  const goal = '只看本节进度'
  expect(visible(goal)).not.toContain('start')
  entry.parameters = objectSchema({ read_only: { type: 'string' } }, [])
  expect(visible(goal)).not.toContain('start')
  entry.parameters = objectSchema({ read_only: { type: 'boolean' } }, [])
  expect(visible(goal)).toContain('start')
  entry.parameters = objectSchema({ read_only: { type: 'boolean' }, confirm: { type: 'boolean' } }, ['confirm'])
  expect(visible(goal)).not.toContain('start')
})

it('页面超时、认证要求或未决结果不沿用首次筛选，不靠用户重写查询', () => {
  const { resolve, visible, catalog, active } = fixture()
  const name = catalog[0].function.name
  const { revision, siteId: id, runtime } = resolve(name)!
  const repository = { id, revision, sha256: runtime.bundle.sha256 }
  for (const result of [{ pageLoadTimedOut: true }, { loginRequired: true }, { status: 'pending' }, { ok: false }]) {
    active.steps = [{ name, kind: 'tool', status: 'done', receipt: { repository, result } }]
    expect(visible('只看本节进度')).toHaveLength(catalog.length)
  }
})
