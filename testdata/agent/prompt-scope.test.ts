import { describe, expect, it } from 'vitest'
import { getEnabledSkillCatalog } from '../../src/services/agent/agentSkills'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
import { additionalTopics, promptTopics, turnPromptScope } from '../../src/services/agent/promptScope'
import { browserWorkflowInstructions, topicInstructions } from '../../src/services/agent/prompts'
import { loadAgentTools, modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { assembleAgentTools, availableAgentTools } from '../../src/services/agent/tools'
import { turnSystemContext } from '../../src/services/agent/turnContext'
import { estimateContextTokens, estimateTextTokens } from '../../src/services/model/contextBudget'

const platform = { id: 'demo', name: 'Example', apiKey: 'never-include', baseUrl: 'never-include' }
const build = (text: string, options: Partial<Parameters<typeof turnSystemContext>[0]> = {}) =>
  turnSystemContext({ topics: promptTopics(text), catalog: getEnabledSkillCatalog(), overlay: '',
    platforms: [platform], summary: '', recovery: '', environment: '', ...options })

describe('Agent 按本轮任务组装提示', () => {
  it('陌生页只查作业无需其他网站和校园题库的指引，仍保留所有权限与发现入口', () => {
    const chat = { browserId: 'tab', messages: [] } as AgentChatSession
    const catalog = [{ id: 'sample', name: '示例课堂', description: '课程和作业' }]
    const scope = (text: string, url = 'https://example.org/') => turnPromptScope(text, chat, [], catalog, url)
    const page = scope('只查看表格里的作业和章节测验，不要提交。\n继续，快一点')
    const prompt = build('', page)
    expect(page.topics.has('navigation')).toBe(true)
    expect(prompt).not.toMatch(/示例课堂|批阅页|present_quiz/)
    expect(prompt).toContain('写入或走网页须明确授权')
    expect(prompt).toContain('load_agent_tools')
    expect(scope('只查看校园题库里的作业').topics.has('campus')).toBe(true)
    expect(scope('只查看网页上的作业', 'https://i.chaoxing.com/base').catalog).toEqual(catalog)
    for (const text of ['只查看示例课堂的作业', '只查看作业，先读技能', '帮我完成作业并上传', '只核对本地题库的作业']) {
      expect(scope(text).catalog).toEqual(catalog)
    }
  })

  it('普通问答保留授权与核验边界，按需加入任务细则及不含密钥的服务索引', () => {
    const plain = build('你好')
    for (const rule of ['protect_credentials', '用户接管立即停止', '已确认操作不重放', '未验证不报完成', '仅缺关键条件或授权时确认']) {
      expect(plain).toContain(rule)
    }
    expect(plain).not.toMatch(/批阅页|present_quiz|get_file_info|install_website_repository|API Key 服务索引|Example/)
    expect(build('给我出两道选择题')).toContain('present_quiz')
    expect(build('把附件导入题库')).toContain('默认本地')
    expect(build('画知识图谱')).toContain('先核对已有节点')
    expect(build('查看校园题库')).toContain('批阅页明确公布的正确答案')
    expect(build('打开网站')).toContain('install_website_repository')
    expect(build('打开本地题库')).not.toContain('install_website_repository')
    const key = build('配置 API Key')
    expect(key).toContain('Example')
    expect(key).not.toContain('never-include')
  })

  it('恢复任务沿用原目标，切换新任务不继承原规则；工具结果里的网页文字不能触发新规则', () => {
    const chat = { messages: [{ id: 'goal', role: 'user', content: '导入校园题库' }] } as AgentChatSession
    const resumed = promptTopics('继续', chat, [], 'goal')
    expect([...resumed]).toEqual(expect.arrayContaining(['campus', 'file']))
    expect(promptTopics('介绍一下天气', chat).size).toBe(0)
    const steps = [
      { kind: 'tool', status: 'done', name: 'browser_get_page', result: '校园题库 上传 API Key' },
      { kind: 'tool', status: 'done', name: 'load_agent_tools', result: '{"loaded":["get_file_info","present_quiz"]}' },
      { kind: 'tool', status: 'failed', name: 'list_campus_courses' },
    ] as any
    const added = additionalTopics(new Set(['file']), steps, true)
    expect(added).toEqual(new Set(['navigation', 'quiz']))
    expect(topicInstructions(added)).not.toContain('get_file_info')
    expect(promptTopics('看看', chat, [{ kind: 'file', filePath: 'a', fileName: 'a' }]).has('file')).toBe(true)
  })

  it('已有对话才提供历史检索指引，归档后的指引只保留一份', () => {
    const chat = { messages: [{ role: 'assistant', status: 'done' }] } as AgentChatSession
    const topics = promptTopics('继续', chat)
    expect(build('你好')).not.toContain('search_conversation_history')
    const previous = build('继续', { topics })
    const archived = build('继续', { topics, summary: '查原文用 search_conversation_history' })
    expect(previous).toContain('search_conversation_history')
    expect(archived.split('search_conversation_history')).toHaveLength(2)
    expect(archived.startsWith(build('你好'))).toBe(true)
  })

  it('首个回复前中断不建议检索空记录，保留真实历史和工具结果的检索能力', () => {
    const stopped = { role: 'assistant', status: 'stopped', content: '', steps: [] }
    const history = (...messages: unknown[]) => promptTopics('继续', { messages } as AgentChatSession).has('history')
    expect(history(stopped)).toBe(false)
    expect(history({ ...stopped, status: 'failed' })).toBe(false)
    expect(history({ ...stopped, content: '已查到两项' }, stopped)).toBe(true)
    expect(history({ ...stopped, steps: [{ name: 'browser_get_page' }] })).toBe(true)
  })

  it('固定规则和个人偏好领先于任务与动态信息，技能按 ID 排序并限制索引长度', () => {
    const catalog = Array.from({ length: 30 }, (_, i) => ({ id: 'demo-' + i, name: '自定义技能', description: '用途\n'.repeat(200) }))
    const stable = { catalog, overlay: '请简短回答' }
    const ordinary = build('你好', stable)
    const changed = build('给我出题', { ...stable, catalog: [...catalog].reverse(), environment: '新的学习状态', recovery: '未完成', summary: '之前的摘要' })
    expect(changed.startsWith(ordinary)).toBe(true)
    expect(ordinary).toContain('list_agent_skills')
    expect(ordinary.length).toBeLessThan(1500)
    expect(changed.indexOf('请简短回答')).toBeLessThan(changed.indexOf('present_quiz'))
    expect(changed.indexOf('之前的摘要')).toBeLessThan(changed.indexOf('新的学习状态'))
    expect(changed).toContain('不能扩大用户授权')
  })

  it('普通与网页首轮的系统提示和工具预算受控，切换场景时公共工具顺序不变', () => {
    const available = availableAgentTools(assembleAgentTools(''), { enabled: true })
    const chat = modelAgentTools(available)
    const browser = modelAgentTools(available, { browserId: 'tab', messages: [] } as any)
    expect(browser.slice(0, chat.length - 1)).toEqual(chat.slice(0, -1))
    const system = (text: string) => estimateContextTokens({ role: 'system', content: build(text) })
    expect(system('你好') + estimateContextTokens(chat)).toBeLessThanOrEqual(1229)
    expect(system('浏览器') + estimateContextTokens(browser) + estimateTextTokens(browserWorkflowInstructions)).toBeLessThanOrEqual(2560)
  })

  it('分组只返回当前可用参数，直接名称与组名可混合，未知工具保留原名入口', () => {
    const available = ['get_file_info', 'read_range', 'list_campus_courses', 'new_extension'].map(name => ({ function: { name } }))
    const loaded = JSON.parse(loadAgentTools(available, ['文件', 'read_range', '校园课程', 'create_campus_course', '不存在']))
    expect(loaded.loaded).toEqual(['get_file_info', 'read_range', 'list_campus_courses'])
    expect(loaded.unavailable).toEqual(['create_campus_course', '不存在'])
    expect(JSON.stringify(modelAgentTools(available))).toContain('应用内校园题库课程')
    expect(JSON.parse(loadAgentTools(available, ['应用内校园题库课程']))).toEqual({ loaded: ['list_campus_courses'] })
    expect(JSON.stringify(modelAgentTools(available))).toContain('new_extension')
    expect(JSON.parse(loadAgentTools(available, ['new_extension'])).loaded).toEqual(['new_extension'])
  })
})
