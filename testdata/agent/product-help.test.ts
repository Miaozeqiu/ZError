// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { readQuestionServerConfig } from '../../src/services/questionServer/control'
import { ocsConfig } from '../../src/services/questionServer/ocsConfig'
import { getEnabledSkillCatalog, readAgentSkillContent } from '../../src/services/agent/agentSkills'
import { questionConfigReply } from '../../src/services/agent/questionConfigReply'
import { buildAgentSystemPrompt } from '../../src/services/agent/prompts'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../src/services/app/settings', () => ({
  settingsManager: { ready: Promise.resolve(), get: (key: string) => {
    if (key === 'network') return { serverPort: 7654, enableLanAccess: false, secret: 'private' }
    if (key === 'autoAddToQuestionBank') return true
    throw new Error('Unexpected setting: ' + key)
  } },
}))
vi.mock('../../src/services/model/config', () => ({
  modelConfigManager: {
    ready: Promise.resolve(),
    getSelectedTextModels: () => [{ displayName: '答题模型 A', apiKey: 'private' }],
  },
}))

it('用法按需读取，不访问本机设置或发起启停，静态目录不带整段教程', async () => {
  const prompt = buildAgentSystemPrompt({ catalog: getEnabledSkillCatalog() })
  expect(prompt).toContain('app-help')
  expect(prompt).toContain('OCS')
  expect(prompt).not.toContain('docs.ocsjs.com')
  const help = await readAgentSkillContent('app-help')
  for (const detail of ['复制配置', 'docs.ocsjs.com', '不要求另装 OCS', '编辑题目', '仍然开启', '无需先启动 HTTP 服务']) {
    expect(help?.content).toContain(detail)
  }
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain('get_server_status')
  invoke.mockClear()
})

it.each(['我的题库配置是什么', '给我完整的 OCS JSON', '我现在用的哪个模型答题？', 'OCS 连不上题库',
  '我怎么刷课', '题库配置怎么使用', 'How do I use ZError?', '告诉我「启动题库」这句话的翻译'])('首轮配置工具始终可见，使用说明按需加载：%s', content => {
  const tools = modelAgentTools(PRACTICE_QUIZ_TOOLS, null, { content })
  const server = tools.find(t => t.function.name === 'question_server')
  expect(server?.function.description).toContain('config')
  expect(server?.function.parameters.properties.action?.enum).toEqual(expect.arrayContaining(['config', 'ocs_json', 'status']))
  expect(tools.some(t => t.function.name === 'get_question_server_config')).toBe(false)
})

it('追问仍可选择查询和使用说明，历史只提供上下文', () => {
  const session = { browserId: 'tab', messages: [
    { role: 'user', content: '这个题库配置怎么使用' },
    { role: 'assistant', status: 'done', content: '请先启动题库服务' },
    { role: 'user', content: '那我的呢？' },
    { role: 'assistant', status: 'streaming', steps: [] },
  ] } as AgentChatSession
  const available = [...PRACTICE_QUIZ_TOOLS, { function: { name: 'read_agent_skill' } }]
  for (const content of ['那我的呢？', '给我能直接粘贴的完整 JSON', '那启动一下吧']) {
    expect(modelAgentTools(available, session, { content }, undefined, 'https://example.org/').map(t => t.function.name))
      .toEqual(expect.arrayContaining(['question_server', 'read_agent_skill']))
  }
})

it('未启动时照常显示已保存的端口，只返回公开设置，不发送整个模型或配置', async () => {
  invoke.mockResolvedValueOnce({ running: false, port: null, url: null })
  const value = await readQuestionServerConfig(false)
  expect(value).toEqual({
    running: false, active_port: null, configured_port: 7654, lan_access_configured: false,
    answer_models: ['答题模型 A'], auto_add_to_local_bank: true,
    ocs_query_url: 'http://localhost:7654/query', ocs_config_available: true,
  })
  expect(invoke.mock.calls).toEqual([['get_server_status']])
  expect(questionConfigReply(value)).not.toContain('```json')
  expect(questionConfigReply(value)).toContain('现在就可以复制配置')
})

it('显式请求完整配置时使用实际监听端口，沿用复制配置的占位符和处理器', async () => {
  invoke.mockResolvedValueOnce({ running: true, port: 8101, url: 'http://127.0.0.1:8101' })
  const result = await readQuestionServerConfig(true)
  expect(result.active_port).toBe(8101)
  expect(result.configured_port).toBe(7654)
  expect(result.ocs_config).toEqual(ocsConfig(8101))
  expect(JSON.parse(questionConfigReply(result).split('```json\n')[1].split('```')[0])).toEqual(ocsConfig(8101))
  expect(result.ocs_config?.[0]).toMatchObject({
    url: 'http://localhost:8101/query', method: 'post', type: 'GM_xmlhttpRequest',
    data: { title: '${title}', options: '${options}', images: { handler: 'return (env)=>env.images' } },
    handler: expect.stringContaining('res.data.answer'),
  })
})
