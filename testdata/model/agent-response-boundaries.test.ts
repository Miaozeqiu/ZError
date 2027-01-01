import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runTextModel, type ModelRunEvent } from '../../src/services/model/runner'
import { DEFAULT_RUN_LIMITS } from '../../src/services/agent/core/run'
import { buildModelHistory } from '../../src/services/agent/modelHistory'
import { estimateContextTokens, resolveContextBudget } from '../../src/services/model/contextBudget'
import { projectHistoryImages } from '../../src/services/model/agentRequestContext'

const api = vi.hoisted(() => ({
  request: vi.fn(),
  model: { id: 'test', apiProtocol: 'openai-chat', hasVision: false },
}))
vi.mock('../../src/services/model/config', () => ({
  modelHasVision: (model: { hasVision: boolean }) => model.hasVision,
  modelConfigManager: {
    getSelectedAgentModel: () => api.model,
    getSelectedTextModel: () => api.model,
    getSettings: () => ({ platforms: [{ baseUrl: 'https://test.invalid', models: [api.model] }] }),
    getPlatformApiKey: () => 'synthetic',
  },
}))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: api.request }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async (value: unknown) => value }))
vi.mock('../../src/services/agent/debugLog', () => ({ logAgentDebug: vi.fn() }))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: { get: () => 0 } }))

const reply = (message: object) => Response.json({ choices: [{ message, finish_reason: 'stop' }] })
const stream = (events: object[]) => new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } })
const call = (name: string, id: string, args = {}) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const input = (index: number) => JSON.parse(api.request.mock.calls[index][1].body)
const image = (id: string) => ({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + id } })
const history = (size: number) => Array.from({ length: size }, (_, index) => [
  { role: 'user', content: [image('old' + index), { type: 'text', text: '消息编号' + index }] },
  { role: 'assistant', content: '识别结论' + index },
]).flat()
beforeEach(() => {
  api.request.mockReset()
  api.model.apiProtocol = 'openai-chat'
  api.model.hasVision = false
})

describe('附加网页的请求边界', () => {
  it('脱敏和预算估算期间页面失效，不向模型发出请求', async () => {
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    const openingObservation = async () => ({ id: 'attached', name: 'browser_get_page', result: '{"snapshot":"fixture"}', current })
    await expect(runTextModel('概括', undefined, {
      compactBrowserContext: true, openingObservation, executeTool: vi.fn(),
      tools: [{ type: 'function', function: { name: 'browser_get_page', description: '读取', parameters: { type: 'object', properties: {} } } }],
    })).rejects.toThrow('附加的网页已变化')
    expect(api.request).not.toHaveBeenCalled()
  })
})

describe('模型无有效输出与拒绝', () => {
  it('动态状态恢复正常后移除旧提醒，同时保留完整的助手和工具记录', async () => {
    api.request.mockResolvedValueOnce(reply({ tool_calls: [call('browser_get_page', 'verify')] }))
      .mockResolvedValueOnce(reply({ content: '已核对' }))
    const transcript: any[] = []
    await runTextModel('核对页面', undefined, {
      maxRounds: 3, liveContext: vi.fn().mockReturnValueOnce('待核验操作 op-1').mockReturnValue(''),
      executeTool: async () => '{"ok":true}', onTurnTranscript: items => transcript.push(...items),
    })
    expect(JSON.stringify(input(0))).toContain('待核验操作 op-1')
    expect(JSON.stringify(input(1))).not.toContain('待核验操作 op-1')
    expect(transcript.map(item => item.role)).toEqual(['assistant', 'tool', 'assistant'])
  })

  it.each([
    ['空 JSON 内容', () => reply({ content: null })],
    ['空响应', () => Response.json({})],
    ['空流', () => stream([{ choices: [{ delta: {}, finish_reason: 'stop' }] }])],
    ['仅思考', () => stream([{ choices: [{ delta: { reasoning_content: '正在核对' }, finish_reason: 'stop' }] }])],
  ] as const)('%s 不成功收尾，也不重放已执行的操作', async (_label, response) => {
    const executeTool = vi.fn(async () => '{"ok":true}')
    const beforeComplete = vi.fn()
    api.request.mockResolvedValueOnce(reply({ tool_calls: [call('save_questions', 'call_0')] }))
      .mockResolvedValueOnce(response())
    await expect(runTextModel('请保存', undefined, { executeTool, maxRounds: 4, beforeComplete }))
      .rejects.toThrow('没有返回可见回答')
    expect(executeTool).toHaveBeenCalledOnce()
    expect(beforeComplete).not.toHaveBeenCalled()
    expect(api.request).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['openai-chat', () => reply({ refusal: '无法处理网络报告', content: null })],
    ['openai-chat', () => stream([{ choices: [{ delta: { refusal: '无法处理网络报告' }, finish_reason: 'stop' }] }])],
    ['openai-response', () => Response.json({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: '无法处理网络报告' }] }] })],
    ['openai-response', () => stream([{ type: 'response.refusal.delta', delta: '无法处理' },
      { type: 'response.refusal.delta', delta: '网络报告' }, { type: 'response.completed' }])],
    ['openai-response', () => stream([{ type: 'response.completed', response: {
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: '无法处理网络报告' }] }],
    } }])],
  ] as const)('%s 拒绝保留说明，不重试', async (protocol, response) => {
    api.model.apiProtocol = protocol
    api.request.mockResolvedValueOnce(response())
    await expect(runTextModel('查询')).rejects.toMatchObject({ name: 'ModelRefusalError', message: expect.stringContaining('无法处理网络报告') })
    expect(api.request).toHaveBeenCalledOnce()
  })

  it('保留模型有意返回的 JSON 文本', async () => {
    api.request.mockResolvedValueOnce(reply({ content: '{}' }))
    expect(await runTextModel('空对象')).toBe('{}')
  })
})

describe('工具调度与无进展保护', () => {
  it.each([true, false])('同批导航、安装与发现依赖最新站点，安装成功为 %s', async success => {
    const catalog = 'browser_site_demo__catalog'
    const batch = ['browser_navigate', 'install_website_repository', 'load_agent_tools',
      'read_agent_skill_file', catalog, 'get_file_info']
    const calls: string[] = []
    const resolve = (name: string) => ({ type: 'function' as const, function: { name, parameters: { type: 'object' } } })
    let page = 'previous', installed = false, localRead = false
    api.request.mockResolvedValueOnce(reply({ tool_calls: batch.map((name, i) => call(name, 'id' + i)) }))
      .mockResolvedValueOnce(reply({ content: '已检查。' }))
    await runTextModel('打开测试网站并安装经验，再查目录', undefined, {
      maxRounds: 3, validateTools: true, tools: batch.filter(name => name !== catalog).map(resolve),
      resolveAvailableTool: async name => {
        calls.push('resolve:' + installed)
        return installed && name === catalog ? resolve(name) : undefined
      },
      executeTool: async ({ name }) => {
        if (name === 'get_file_info') {
          localRead = true
          return '{"ok":true}'
        }
        if (name === 'browser_navigate') {
          await Promise.resolve()
          page = 'target'
          calls.push('arrived')
        } else if (name === 'install_website_repository') {
          calls.push('install:' + page)
          await new Promise<void>(done => setTimeout(done, 0))
          installed = success
          calls.push('installed:' + installed + '/local:' + localRead)
          return JSON.stringify({ ok: success })
        } else calls.push(name + ':' + installed)
        return '{"ok":true}'
      },
    })
    expect(calls).toEqual(['arrived', 'install:target', 'installed:' + success + '/local:true', 'load_agent_tools:' + success,
      'read_agent_skill_file:' + success, 'resolve:' + success, ...(success ? [catalog + ':true'] : [])])
    const messages = input(1).messages.filter((row: any) => row.role === 'tool')
    expect(messages.map((row: any) => row.tool_call_id)).toEqual(batch.map((_, i) => 'id' + i))
    if (!success) expect(messages[4].content).toContain('无此工具')
  })

  it('异步解析工具期间被用户停止时不再派发', async () => {
    const abort = new AbortController()
    const executeTool = vi.fn()
    api.request.mockResolvedValueOnce(reply({ tool_calls: [call('browser_click', 'late', { ref: 'e2' })] }))
    await expect(runTextModel('检查网页', undefined, {
      signal: abort.signal, executeTool, validateTools: true,
      resolveAvailableTool: async name => {
        abort.abort()
        return { type: 'function', function: { name, parameters: { type: 'object' } } }
      },
    })).rejects.toMatchObject({ name: 'ModelStoppedError' })
    expect(executeTool).not.toHaveBeenCalled()
  })

  it.each(['list_folders', 'get_file_info'])('重复 %s 限制模型请求，提醒不累积', async name => {
    const events: ModelRunEvent[] = []
    const executeTool = vi.fn(async () => '{"ok":true}')
    api.request.mockImplementation(async () => reply({ tool_calls: [call(name, 'call_0')] }))
    await expect(runTextModel('查询', undefined, { maxRounds: 80, executeTool, onEvent: e => events.push(e) }))
      .rejects.toMatchObject({ name: 'RunBudgetError', message: expect.stringContaining('只读查询') })
    expect(executeTool).toHaveBeenCalledOnce()
    expect(api.request).toHaveBeenCalledTimes(DEFAULT_RUN_LIMITS.noProgressActions + 1)
    expect(events.filter(e => e.type === 'tool_stalled')).toHaveLength(DEFAULT_RUN_LIMITS.noProgressActions)
    expect(input(api.request.mock.calls.length - 1).messages.filter((m: any) => m.role === 'system' && m.content.includes('相同的只读查询'))).toHaveLength(1)
  })

  it('并行只读任务彼此不阻塞，同一回复中的建目录、写题与核对按声明顺序执行', async () => {
    const calls: string[] = []
    const first = ['list_questions', 'search_questions']
    const writes = ['create_folder', 'attach_study_subject', 'save_questions', 'present_quiz', 'list_folders']
    api.request.mockResolvedValueOnce(reply({ tool_calls: first.map((name, i) => call(name, 'r' + i)) }))
      .mockResolvedValueOnce(reply({ tool_calls: writes.map((name, i) => call(name, 'w' + i)) }))
      .mockResolvedValueOnce(reply({ content: '已完成' }))
    await runTextModel('处理', undefined, { maxRounds: 3, executeTool: async ({ name }) => {
      calls.push('start ' + name)
      await Promise.resolve()
      calls.push('end ' + name)
      return '{"ok":true}'
    } })
    expect(calls).toEqual([...first.map(name => 'start ' + name), ...first.map(name => 'end ' + name),
      ...writes.flatMap(name => ['start ' + name, 'end ' + name])])
  })

  it('同一协议 ID 在多轮调用时，归档引用相互独立，出站请求里的协议 ID 始终成对', async () => {
    const ids: string[] = []
    const transcript: any[] = []
    for (const file of ['甲', '乙']) api.request.mockResolvedValueOnce(reply({ tool_calls: [call('get_file_info', 'call_0', { file })] }))
    api.request.mockResolvedValueOnce(reply({ content: '已核对' }))
    await runTextModel('查文件', undefined, { independentToolStepIds: true, compactBrowserContext: true, maxRounds: 4,
      executeTool: async c => { ids.push(c.id); return JSON.stringify({ sample: 'x'.repeat(18000) }) },
      onTurnTranscript: items => transcript.push(...items) })
    expect(new Set(ids).size).toBe(2)
    expect(ids).not.toContain('call_0')
    expect(transcript.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(ids)
    expect(transcript.flatMap(m => m.tool_calls?.map((t: any) => t.id) || [])).toEqual(ids)
    for (const i of [1, 2]) {
      const messages = input(i).messages
      const replies = messages.filter((m: any) => m.role === 'tool')
      const sent = messages.flatMap((m: any) => m.tool_calls?.map((t: any) => t.id) || [])
      expect(sent.at(-1)).toBe('call_0')
      expect(new Set(sent).size).toBe(i)
      expect(replies.map((m: any) => m.tool_call_id)).toEqual(sent)
      expect(replies.map((m: any) => JSON.parse(m.content).history_ref)).toEqual(ids.slice(0, i))
    }
  })
})

describe('跨轮图片预算', () => {
  it('选择跳过历史图只影响回放，仍能传输本次新图，再开启时可以恢复历史图', async () => {
    api.model.hasVision = true
    api.request.mockImplementation(async () => reply({ content: '已收到' }))
    const messages = [{
      id: 'previous', role: 'user' as const, content: '之前的图', status: 'done' as const, steps: [],
      attachments: [{ fileName: 'old.png', filePath: 'image:previous', imageUrl: image('previous').image_url.url }],
    }]
    for (const skip of [true, false]) {
      await runTextModel('查新图', undefined, { history: buildModelHistory(messages, skip), userContent: [image('current')] })
    }
    const skipped = JSON.stringify(input(0))
    expect(skipped).not.toContain('base64,previous')
    expect(skipped).toContain('之前的图')
    expect(skipped).toContain('消息ID：previous')
    expect(skipped).toContain('base64,current')
    expect(JSON.stringify(input(1))).toContain('base64,previous')
  })

  it('使用纯文本模型时剔除历史图，保留来源、文字和结论，仍拒绝本轮主动发图', async () => {
    api.request.mockResolvedValueOnce(reply({ content: '你好' }))
    const messages = history(1)
    await runTextModel('你好', undefined, { history: messages, compactBrowserContext: true })
    const sent = JSON.stringify(input(0))
    expect(sent).not.toContain('data:image/')
    expect(sent).toContain('消息编号0')
    expect(sent).toContain('识别结论0')
    expect(JSON.stringify(messages)).toContain('data:image/')
    await expect(runTextModel('新图', undefined, { userContent: [image('new')] })).rejects.toThrow('未配置视觉能力')
    expect(api.request).toHaveBeenCalledOnce()
  })

  it('默认窗口中十余轮图片后，继续发图和纯文字都不会超限', async () => {
    api.model.hasVision = true
    api.request.mockImplementation(async () => reply({ content: '已完成' }))
    for (const userContent of [[image('new')], '你好']) {
      await runTextModel('查询', undefined, { history: history(12), userContent, compactBrowserContext: true, executeTool: vi.fn() })
    }
    expect(api.request).toHaveBeenCalledTimes(2)
    for (const index of [0, 1]) {
      const request = input(index)
      expect(estimateContextTokens(request)).toBeLessThanOrEqual(resolveContextBudget().inputLimit)
      const text = JSON.stringify(request)
      expect(text).not.toContain('base64,old0')
      expect(text).toContain('base64,old11')
      expect(text.includes('base64,new')).toBe(index === 0)
    }
  })

  it('整组历史图无法容纳时保留文字，避免混淆图片顺序', () => {
    const messages = [{ role: 'user', content: [image('one'), image('two'), { type: 'text', text: '两图对比' }] }]
    const result = JSON.stringify(projectHistoryImages(messages, 1))
    expect(result).toContain('两图对比')
    expect(result).not.toContain('data:image/')
  })
})
