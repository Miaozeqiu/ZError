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
