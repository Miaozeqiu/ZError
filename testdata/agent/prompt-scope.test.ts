import { describe, expect, it } from 'vitest'
import { getEnabledSkillCatalog } from '../../src/services/agent/agentSkills'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
import { additionalTopics, promptTopics } from '../../src/services/agent/promptScope'
import { browserWorkflowInstructions, topicInstructions } from '../../src/services/agent/prompts'
import { loadAgentTools, modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { assembleAgentTools, availableAgentTools } from '../../src/services/agent/tools'
import { turnSystemContext } from '../../src/services/agent/turnContext'
import { estimateContextTokens, estimateTextTokens } from '../../src/services/model/contextBudget'

const build = (options: Partial<Parameters<typeof turnSystemContext>[0]> = {}) =>
  turnSystemContext({ topics: promptTopics(), catalog: getEnabledSkillCatalog(), overlay: '',
    summary: '', recovery: '', environment: '', ...options })

describe('Agent 按本轮任务组装提示', () => {
  it('第三方站点工具和技能名即使包含同样的单词，也不能替宿主加载本地业务规则', () => {
    const steps = [
      { kind: 'tool', status: 'done', name: 'browser_site_demo__campus_quiz_folder' },
      { kind: 'tool', status: 'done', name: 'read_agent_skill', arguments: '{"skill_id":"new-knowledge-quiz"}' },
      { kind: 'tool', status: 'done', name: 'load_agent_tools', result: '{"loaded":["other_campus_data","new_practice"]}' },
    ] as any
    expect(additionalTopics(new Set(), steps, false)).toEqual(new Set())
  })
  it('初始细则来自附件、当前科目、题目引用和浏览器状态，不匹配用户消息或引用文本', () => {
    const chat = { browserId: 'tab', messages: [] } as AgentChatSession
    const prompt = build({ topics: promptTopics(chat) })
    expect(prompt).not.toMatch(/批阅页|读取课表|API Key 服务索引/)
    expect(prompt).toContain('写入或走网页须明确授权')
    expect(prompt).toContain('load_agent_tools')
    expect(prompt).toContain('install_website_repository')
    for (const content of ['校园题库', '上传作业', 'Quiz', '读附件和本地题库', '请翻译登录这两个字', '配置 API Key']) {
      const message = { role: 'user', content, quotes: ['给我出题，导入文件'] } as any
      expect(promptTopics({ ...chat, messages: [message] }, [], undefined, message)).toEqual(new Set(['navigation']))
    }
    expect(topicInstructions(promptTopics({ ...chat, studySubjectId: 7 }))).toContain('先核对已有节点')
    expect(promptTopics(null, [{ kind: 'folder', filePath: 'folder:2', fileName: '数学', folderId: 2 }])).toEqual(new Set(['study']))
    expect(topicInstructions(promptTopics(null, [{ kind: 'file', filePath: 'a', fileName: 'a' }]))).toContain('默认本地')
    expect(promptTopics(null, [], undefined, { quizAttemptRef: { messageId: 'a' } } as any)).toEqual(new Set(['quiz']))
    expect(promptTopics(null, [], undefined, { quizOptionQuotes: [{}] } as any)).toEqual(new Set(['quiz']))
  })

  it('普通问答保留授权与核验边界，技能列出入口，加载后给出具体指引', () => {
    const plain = build()
    for (const rule of ['protect_credentials', '用户接管立即停止', '已确认操作不重放', '未验证不报完成', '仅缺关键条件或授权时确认']) {
      expect(plain).toContain(rule)
    }
    expect(plain).not.toMatch(/批阅页|get_file_info|install_website_repository|API Key 服务索引|Example/)
    for (const [id, detail] of [['campus-bank', '批阅页明确公布的正确答案'], ['quiz-practice', 'present_quiz'],
      ['knowledge-graph', '先核对已有节点'], ['folder-admin', 'update_question'], ['question-import', '默认本地']]) {
      expect(plain).toContain(id)
      const steps = [{ kind: 'tool', status: 'done', name: 'read_agent_skill', arguments: JSON.stringify({ skill_id: id }) }] as any
      expect(topicInstructions(additionalTopics(new Set(), steps, false))).toContain(detail)
    }
  })

  it('恢复任务按上次实用工具和附件给出提示；网页文字或失败步骤不能触发新规则', () => {
    const chat = { messages: [{ id: 'goal', role: 'user', content: '导入校园题库' }] } as AgentChatSession
    const resumed = promptTopics(chat, [], {
      goalHistory: [{ attachments: [{ kind: 'file', filePath: 'a', fileName: 'a' }] }] as any,
      recoveryMessage: { steps: [{ kind: 'tool', status: 'done', name: 'list_campus_papers' }] } as any,
    })
    expect(resumed).toEqual(new Set(['campus', 'file']))
    expect(promptTopics(chat).size).toBe(0)
    const steps = [
      { kind: 'tool', status: 'done', name: 'browser_get_page', result: '校园题库 上传 API Key' },
      { kind: 'tool', status: 'done', name: 'load_agent_tools', result: '{"loaded":["get_file_info","present_quiz"]}' },
      { kind: 'tool', status: 'failed', name: 'list_campus_courses' },
    ] as any
    const added = additionalTopics(new Set(['file']), steps, true)
    expect(added).toEqual(new Set(['navigation', 'quiz']))
    expect(topicInstructions(added)).not.toContain('get_file_info')
  })

  it('已有对话才提供历史检索指引，归档后的指引只保留一份', () => {
    const chat = { messages: [{ role: 'assistant', status: 'done' }] } as AgentChatSession
    const topics = promptTopics(chat)
    expect(build()).not.toContain('search_conversation_history')
    const previous = build({ topics })
    const archived = build({ topics, summary: '查原文用 search_conversation_history' })
    expect(previous).toContain('search_conversation_history')
    expect(archived.split('search_conversation_history')).toHaveLength(2)
    expect(archived.startsWith(build())).toBe(true)
  })

  it('首个回复前中断不建议检索空记录，保留真实历史和工具结果的检索能力', () => {
    const stopped = { role: 'assistant', status: 'stopped', content: '', steps: [] }
    const history = (...messages: unknown[]) => promptTopics({ messages } as AgentChatSession).has('history')
    expect(history(stopped)).toBe(false)
    expect(history({ ...stopped, status: 'failed' })).toBe(false)
    expect(history({ ...stopped, content: '已查到两项' }, stopped)).toBe(true)
    expect(history({ ...stopped, steps: [{ name: 'browser_get_page' }] })).toBe(true)
  })

  it('固定规则和个人偏好领先于任务与动态信息，技能按 ID 排序并限制索引长度', () => {
    const catalog = Array.from({ length: 30 }, (_, i) => ({ id: 'demo-' + i, name: '自定义技能', description: '用途\n'.repeat(200) }))
    const stable = { catalog, overlay: '请简短回答' }
    const ordinary = build(stable)
    const changed = build({ ...stable, topics: new Set(['quiz']), catalog: [...catalog].reverse(), environment: '新的学习状态', recovery: '未完成', summary: '之前的摘要' })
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
    const system = (browser = false) => estimateContextTokens({ role: 'system', content: build({ topics: browser ? new Set(['navigation']) : new Set() }) })
    expect(system() + estimateContextTokens(chat)).toBeLessThanOrEqual(1229)
    expect(system(true) + estimateContextTokens(browser) + estimateTextTokens(browserWorkflowInstructions)).toBeLessThanOrEqual(2560)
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
