// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { readQuestionServerConfig } from '../../src/services/questionServer/control'
import { ocsConfig } from '../../src/services/questionServer/ocsConfig'
import { promptTopics, turnPromptScope } from '../../src/services/agent/promptScope'
import { requestedServerAction } from '../../src/services/agent/productHelp'
import { questionConfigReply } from '../../src/services/agent/questionConfigReply'
import { topicInstructions } from '../../src/services/agent/prompts'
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

it.each([
  ['这个题库配置怎么使用', '复制配置'],
  ['ocs网课助手是什么', 'docs.ocsjs.com'],
  ['我怎么刷课', '不要求另装 OCS'],
  ['如何在本地题库修改题目？', '编辑题目'],
  ['怎么启动题库服务', '仍然开启'],
])('单纯咨询不借用当前浏览器或触发操作：%s', (text, expected) => {
  const session = { messages: [], browserId: 'tab' } as AgentChatSession
  const scope = turnPromptScope(text, session, [], [{ id: 'sample', name: 'sample', description: '网站' }], 'https://example.org/')
  expect(scope.topics.has('guideOnly')).toBe(true)
  expect(scope.topics.has('navigation')).toBe(false)
  expect(scope.catalog).toEqual([])
  expect(topicInstructions(scope.topics)).toContain(expected)
})

it.each(['我的题库配置是什么', '给我完整的 OCS JSON', '我现在用的哪个模型答题？', 'OCS 连不上题库'])('首轮能只读核对配置：%s', content => {
  const topics = promptTopics(content)
  expect(topics.has('guideOnly')).toBe(false)
  if (!topics.has('configOnly')) expect(topicInstructions(topics)).toContain('get_question_server_config')
  expect(modelAgentTools(PRACTICE_QUIZ_TOOLS, null, { content }).map(t => t.function.name)).toContain('get_question_server_config')
})

it('操作、排障、附加文件及其他题库不被当成单纯咨询', () => {
  for (const task of ['启动下题库服务', '帮我刷课', '打开学习通看一下怎么刷课', '介绍一下 OCS，然后启动题库服务', '检查 OCS 怎么连不上', '修改本地题库第 2 题的答案']) {
    expect(promptTopics(task).has('guideOnly')).toBe(false)
  }
  expect(promptTopics('怎么导入题目', null, [{ kind: 'file', filePath: 'a', fileName: 'a' }]).has('guideOnly')).toBe(false)
  expect(promptTopics('我的校园题库配置是什么').has('questionService')).toBe(false)
  expect(promptTopics('解释一下 docs 文档').has('questionService')).toBe(false)
})

it('追问只继承题库话题，不能沿用上轮的启停授权', () => {
  const session = { messages: [
    { role: 'user', content: '这个题库配置怎么使用' },
    { role: 'assistant', status: 'done', content: '请先启动题库服务' },
    { role: 'user', content: '那我的呢？' },
    { role: 'assistant', status: 'streaming' },
  ] } as AgentChatSession
  expect(promptTopics('那我的呢？', session).has('configOnly')).toBe(true)
  expect(promptTopics('给我能直接粘贴的完整 JSON', session).has('configOnly')).toBe(true)
  expect(promptTopics('帮我启动下题库服务', session).has('configOnly')).toBe(false)
  expect(requestedServerAction('启动下题库服务')).toBe('start')
  expect(requestedServerAction('帮我把本机题库服务关掉')).toBe('stop')
  expect(requestedServerAction('那启动一下吧', session.messages)).toBe('start')
  for (const text of ['那我的呢？', '启动题库服务了吗', '不要启动题库服务', '怎么启动题库服务', 'OCS 连不上', '打开题库', '关闭校园题库服务', '查一下是否已启动题库服务']) {
    expect(requestedServerAction(text, session.messages)).toBeUndefined()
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
