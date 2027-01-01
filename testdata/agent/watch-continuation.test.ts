// @vitest-environment jsdom
vi.mock('../../src/services/model/providers', () => ({ createBuiltinProvider: () => null }))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  vision: false, disabledTools: new Set<string>(), read: vi.fn(), write: vi.fn(), redact: vi.fn(), subjects: vi.fn(), run: vi.fn(), claim: vi.fn(), fetch: vi.fn(), tick: vi.fn(), watchRead: vi.fn(), bind: vi.fn(), flush: vi.fn(), drop: vi.fn(), stopWatch: vi.fn(), execute: vi.fn(), recoverPause: vi.fn(), pageUrl: vi.fn(),
}))
vi.mock('../../src/services/security/secureStore', () => ({
  readSecureDocument: api.read, writeSecureDocument: api.write, redactNative: api.redact, isNativeSecureStore: () => false,
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: { listStudySubjects: api.subjects } }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: api.pageUrl, isBrowserHome: (url: string) => !url || url === 'zerror://home' }))
vi.mock('../../src/services/agent/agentBrowser', () => ({
  ensureAgentBrowser: async (sessionId: string) => (await import('../../src/services/agent/chatStore')).liveSession(sessionId)?.browserId || 'watched-video',
  requestAgentBrowserReveal: vi.fn(), releaseChatBrowsers: vi.fn(),
}))
vi.mock('../../src/services/browser/control', async () => {
  const state: Record<string, any> = (await import('vue')).reactive({})
  return { browserControlState: state, claimBrowserForNewMessage: api.claim, browserControlRevision: () => 0,
    controlForSession: (id: string) => state[id], userControlsBrowser: (id: string) => state[id]?.owner === 'user' }
})
vi.mock('../../src/services/model/config', () => ({
  modelHasVision: () => api.vision,
  modelConfigManager: { ready: Promise.resolve(), getPlatformApiKey: () => 'test-key', getSelectedAgentModel: () => ({ id: 'test-model' }),
    getSelectedTextModel: () => ({ id: 'test-model' }),
    getSettings: () => ({ platforms: [{ id: 'test', apiKey: 'test-key', baseUrl: 'https://model.test', models: [{ id: 'test-model' }] }] }) },
}))
vi.mock('../../src/services/model/protocol', () => ({ resolveRuntimeModelId: () => 'test-model',
  resolveExecutableModelJsCode: () => "async function processModel(input, config, fetch, signal) { return fetch('https://model.test', {signal, body: JSON.stringify({ tools: input.tools, messages: input.messages })}); }" }))
vi.mock('../../src/services/security/secureFetch', () => ({ secureFetch: api.fetch }))
// 此处的逐轮响应与请求次数专属主任务，独立的标题请求在 chat-first-send 和桌面导入回归中验证。
vi.mock('../../src/services/agent/chatTitleGeneration', () => ({ summarizeChatTitle: vi.fn() }))
vi.mock('../../src/services/study/graphStream', () => ({ studyGraphStream: { value: null }, finishStudyGraphStream: vi.fn() }))
vi.mock('../../src/services/study/timelineSummary', () => ({ finalizeStudySessionSummary: vi.fn() }))
vi.mock('../../src/services/agent/agentProfiles', () => ({ getActiveAgentProfile: () => ({}) }))
vi.mock('../../src/services/agent/agentSkills', () => ({ getEnabledSkillCatalog: () => [] }))
vi.mock('../../src/services/agent/browserLoop', () => ({ formatBrowserLiveContext: () => '' }))
vi.mock('../../src/services/platform', () => ({ bindAllWatchAgents: api.bind, flushAllWatchAfterTurn: api.flush, dropAllWatchQueues: api.drop }))
vi.mock('../../src/services/platform/panelAccess', async () => ({
  packAgentPanel: () => null,
  videoWatchFor: api.watchRead,
  chapterStateFor: () => null,
}))
vi.mock('../../src/services/platform/watchBind', () => ({ flushAllWatchAfterTurn: api.flush }))
vi.mock('../../src/services/agent/activity', () => ({ describeActivity: (name: string) => ({ label: name }) }))
vi.mock('../../src/services/agent/import', () => ({ parseQuestions: () => [] }))
vi.mock('../../src/utils/question/quizPractice', () => ({ getQuizCards: () => [], parseQuizCards: () => [], resolveQuizTitle: () => '', saveQuizTitle: vi.fn() }))
vi.mock('../../src/services/agent/executeChatTool', () => ({ executeChatTool: async ({ call, ctx }: any) => {
  if (api.execute.getMockImplementation()) return api.execute(call, ctx)
  if (call.name === 'browser_watch') {
    const { startNativeWatch } = await import('../../src/services/browser/videoWatch')
    startNativeWatch('watched-video', ctx.sessionId, { current: 10, duration: 7200, paused: false }, { readTick: api.tick })
    return JSON.stringify({ ok: true, watching: true })
  }
  const { status, summary } = JSON.parse(call.arguments)
  return JSON.stringify({ ok: true, status, summary, finished: status !== 'watching', awaitingVideo: status === 'watching' })
} }))
vi.mock('../../src/services/agent/chatWatch', () => ({ stopWatchFor: api.stopWatch }))
vi.mock('../../src/services/agent/agentApproval', async importOriginal => ({ ...await importOriginal<typeof import('../../src/services/agent/agentApproval')>(), cancelApprovalsForSession: vi.fn() }))

vi.mock('../../src/services/agent/subagent/owner', () => ({ abortChildrenOf: vi.fn() }))
vi.mock('../../src/services/agent/chatStudy', () => ({
  browserStatePrefix: async () => '', studyStatePrefix: async () => '', lastUserText: () => '',
  maybeCompactContext: vi.fn(), modelUserContent: (text: string) => text,
  scheduleStudyProgressEval: vi.fn(), clearStudyEvalCooldown: vi.fn(), shouldAutoEvalStudy: () => ({ yes: false }), toMultimodalUserContent: vi.fn(),
}))
vi.mock('../../src/services/agent/context', () => ({
  contextSummaryPrompt: () => '', splitCompactedHistory: () => ({ kept: [] }),
}))
vi.mock('../../src/services/agent/debugLog', () => ({ clipAgentDebug: (text: string) => text, logAgentDebug: vi.fn(), writeBrowserTranscript: vi.fn(), writeDebugDump: vi.fn() }))
vi.mock('../../src/services/agent/tools', async () => {
  const { BROWSER_PRIMITIVE_TOOLS } = await import('../../src/services/agent/toolDefs/browserPrimitiveTools')
  const { PROTECT_CREDENTIALS_TOOL } = await import('../../src/services/agent/toolDefs/credentialTools')
  const { PRACTICE_QUIZ_TOOLS } = await import('../../src/services/agent/toolDefs/practiceQuizTools')
  return { assembleAgentTools: () => [PROTECT_CREDENTIALS_TOOL, ...BROWSER_PRIMITIVE_TOOLS,
    ...PRACTICE_QUIZ_TOOLS.filter(tool => ['question_server', 'get_question_server_config'].includes(tool.function.name)),
    ...['get_file_info', 'save_questions', 'run_file_script', 'browser_site_academy__study', 'web_search'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } })),
    { type: 'function', function: { name: 'browser_site_academy__login', parameters: { type: 'object', properties: { captcha_id: { type: 'string' }, captcha_code: { type: 'string' } } } } }], availableAgentTools: (tools: any[]) => tools.filter(tool => !api.disabledTools.has(tool.function.name)) }
})
vi.mock('../../src/services/app/settings', () => ({ useSettings: () => ({ settings: {} }), settingsManager: { get: () => 0 } }))

vi.mock('../../src/services/browser/engine', () => ({ isWaitTruthy: () => false, waitForResponse: async () => null }))
vi.mock('../../src/services/browser/eval', () => ({ asObject: (value: any) => value || {}, withIdleEval: async (job: any) => job() }))
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let hydration: ReturnType<typeof deferred<any>>
let store: typeof import('../../src/services/agent/chatStore')
let send: typeof import('../../src/services/agent/chatLoop')['sendChatMessage']

beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers()
  hydration = deferred()
  api.vision = false; api.disabledTools.clear()
  api.read.mockReturnValue(hydration.promise)
  api.write.mockResolvedValue(undefined)
  api.redact.mockImplementation(async value => value)
  api.subjects.mockResolvedValue([])
  api.claim.mockResolvedValue(false)
  api.pageUrl.mockReturnValue('')
  api.fetch.mockReset(); api.execute.mockReset(); api.tick.mockResolvedValue(null)
  store = await import('../../src/services/agent/chatStore')
  const agent = await import('../../src/services/browser/videoWatchAgent')
  const watch = await import('../../src/services/browser/videoWatch')
  api.bind.mockImplementation(agent.bindNativeWatchAgent)
  api.flush.mockImplementation(agent.flushNativeWatchAfterTurn)
  api.drop.mockImplementation(agent.dropNativeWatchQueue)
  api.stopWatch.mockImplementation(watch.stopNativeWatch)
  api.watchRead.mockImplementation(watch.nativeWatchFor)
  send = (await import('../../src/services/agent/chatLoop')).sendChatMessage
})

describe('same task completion through the real chat loop and model runner', () => {
  const init = async () => {
    hydration.resolve(null); await store.chatStoreReady
    const session = store.createChat({ browserId: 'task-browser' })
    api.execute.mockImplementation(async (call: any, ctx: any) => {
      const args = JSON.parse(call.arguments)
      if (call.name === 'browser_todo') {
        const { applyBrowserTodo } = await import('../../src/services/agent/browserTodo')
        const result = applyBrowserTodo(ctx.getTodos(), args)
        if (result.ok) ctx.setTodos(result.todos)
        return JSON.stringify(result)
      }
      if (call.name === 'browser_finish') {
        if (args.status === 'done' && ctx.getTodos().some((item: any) => item.status === 'pending')) {
          return JSON.stringify({ ok: false, finished: false, error: '清单未完成' })
        }
        return JSON.stringify({ ok: true, finished: true, status: args.status, summary: args.summary })
      }
      return JSON.stringify({ ok: true, text: '页面显示已提交' })
    })
    return session
  }
  it('多轮请求中用户目标只发一份，已发送的清单不重复写入网页提示', async () => {
    await init()
    const goal = '打开学习页检查示例课时进度'
    const todo = '核对课时目录中的完成标记'
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'plan', { action: 'set', items: [todo] }))
      .mockResolvedValueOnce(tool('browser_get_page', 'inspect'))
      .mockResolvedValueOnce(tool('browser_todo', 'done', { action: 'check', index: 1 }))
      .mockResolvedValueOnce(tool('browser_finish', 'receipt', { status: 'done', summary: '已核对目录。' }))
      .mockResolvedValueOnce({ content: '检查完毕。' })
    const pending = send(goal)
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(5)
    expect(store.activeChat.value!.messages.at(-1)?.status).toBe('done')
    for (const [, options] of api.fetch.mock.calls) {
      const messages = JSON.parse(options.body).messages
      expect(JSON.stringify(messages).split(goal)).toHaveLength(2)
    }
    const second = JSON.parse(api.fetch.mock.calls[1][1].body).messages
    expect(JSON.stringify(second.filter((item: any) => item.role === 'system')).split(todo)).toHaveLength(2)
  })
  it('即使用户提及当前页，也必须由模型先决定是否读取', async () => {
    await init()
    api.disabledTools.add('browser_site_academy__login')
    api.disabledTools.add('browser_site_academy__study')
    api.pageUrl.mockReturnValue('https://example.test/list')
    api.fetch.mockResolvedValueOnce({ content: '英文翻译是 View this page。' })
    const pending = send('查看本页这个说法的英文翻译')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.execute).not.toHaveBeenCalled()
    const input = JSON.parse(api.fetch.mock.calls[0][1].body)
    expect(input.messages.some((item: any) => item.role === 'tool')).toBe(false)
    expect(input.tools.some((item: any) => item.function.name === 'browser_get_page')).toBe(true)
  })
  it('已附加的页面发生变化时，不读取新页面，也不把消息悄悄改成普通请求', async () => {
    await init()
    api.disabledTools.clear()
    api.disabledTools.add('browser_site_academy__login')
    api.disabledTools.add('browser_site_academy__study')
    api.pageUrl.mockReturnValue('https://example.test/after')
    const pending = send('介绍一下', undefined, { openingPage: { id: 'task-browser', url: 'https://example.test/before', revision: 0 } })
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.execute).not.toHaveBeenCalled()
    expect(api.fetch).not.toHaveBeenCalled()
    expect(store.activeChat.value!.messages.at(-1)?.error).toContain('无法附加当前网页')
  })
  it('用户显式附加当前页时，首个请求含一次真实工具回执，日期核对和历史记录都能使用', async () => {
    await init()
    api.disabledTools.add('browser_site_academy__login')
    api.disabledTools.add('browser_site_academy__study')
    const url = 'https://example.test/list'
    api.pageUrl.mockReturnValue(url)
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, url,
      snapshot: '- heading "报名" [ref=e1]\n- text "报名截止时间：2026/04/18 19:30"\n- textbox "姓名" [ref=e2] value="测试私密输入"' }))
    api.fetch.mockResolvedValueOnce({ content: '报名截止时间为 2026/04/19 19:30。' })
    const pending = send('报名截止时间是什么？', undefined, { openingPage: { id: 'task-browser', url, revision: 0 } })
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(1)
    const messages = JSON.parse(api.fetch.mock.calls[0][1].body).messages
    const index = messages.findIndex((row: any) => row.role === 'tool' && row.name === 'browser_get_page')
    expect(index).toBeGreaterThan(0)
    expect(messages[index - 1].tool_calls[0].id).toBe(messages[index].tool_call_id)
    expect(messages[index].content).toContain('2026/04/18 19:30')
    expect(JSON.stringify(messages)).not.toContain('测试私密输入')
    const answer = store.activeChat.value!.messages.at(-1)!
    expect(answer.steps.filter(step => step.name === 'browser_get_page')).toHaveLength(1)
    expect(JSON.stringify(answer.steps)).not.toContain('测试私密输入')
    expect(JSON.stringify(answer.steps)).not.toContain('报名截止时间：')
    expect(JSON.parse(answer.steps.find(step => step.name === 'browser_get_page')!.result!)).toMatchObject({
      attachment_only: true, observed_browser_id: 'task-browser',
    })
    expect(answer.transcript?.some(item => item.role === 'tool' || item.tool_calls?.length)).toBeFalsy()
    expect(answer.content).toContain('2026/04/18 19:30')
    expect(answer.content).not.toContain('2026/04/19')
    expect(answer.status).toBe('done')
    expect(answer.run?.status).toBe('completed')
  })
  it('正文变化重新计数，同页连续三次等待超时后暂停，不让模型反复重读', async () => {
    await init()
    for (let i = 1; i <= 5; i++) {
      api.execute.mockResolvedValueOnce(JSON.stringify({ url: 'https://example.test/list',
        snapshot: (i < 3 ? '准备中' : '入口已显示') + ' [ref=e' + i + ']', busy: true, pageLoadTimedOut: true }))
      api.fetch.mockResolvedValueOnce(tool('browser_get_page', 'read-' + i))
    }
    const pending = send('只读目录的正文，加载失败就告诉我')
    await vi.advanceTimersByTimeAsync(0); await pending
    const answer = store.activeChat.value!.messages.at(-1)!
    expect(api.fetch).toHaveBeenCalledTimes(5)
    expect(api.execute).toHaveBeenCalledTimes(5)
    expect(answer.run?.status).toBe('blocked')
    expect(answer.content).toContain('连续三次等待')
    expect(answer.steps.every(step => step.name === 'browser_get_page' && step.status === 'done')).toBe(true)
  })
  it.each([false, true])('在流式展示、收尾和存档前核对网页日期，不新增操作或请求 (模型主动收尾 %s)', async explicit => {
    await init()
    const url = 'https://example.test/list'
    const source = '项目甲 截止时间：2025/12/07 23:00'
    const wrong = '项目甲的截止时间为 2025/12/14 23:00'
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, url, snapshot: source }))
    api.fetch.mockResolvedValueOnce(tool('browser_navigate', 'open', { url }))
    if (explicit) api.fetch.mockResolvedValueOnce(tool('browser_finish', 'receipt', { status: 'done', summary: wrong }))
    const visible: string[] = []
    api.fetch.mockResolvedValueOnce((async function* () {
      for (const content of ['已查看清单。\n', '项目甲的截止时间为 2025/12/', '14 23:00']) {
        yield { content }
        await vi.advanceTimersByTimeAsync(20)
        visible.push(store.activeChat.value!.messages.at(-1)?.content || '')
      }
    })())
    const task = send('打开项目列表并告诉我截止日期')
    await vi.advanceTimersByTimeAsync(0); await task
    const answer = store.activeChat.value!.messages.at(-1)!
    expect(answer.status).toBe('done')
    expect(answer.content).toContain('2025/12/07 23:00')
    expect(visible[0]).toContain('已查看清单')
    expect(visible.join('')).not.toContain('2025/12/14')
    expect(JSON.stringify([answer.content, answer.steps, answer.transcript])).not.toContain('12/14')
    expect(answer.steps.map(step => step.name)).toEqual(['browser_navigate', 'browser_finish'])
    expect(JSON.parse(answer.steps[1].result!).summary).toContain('2025/12/07 23:00')
    expect(api.fetch).toHaveBeenCalledTimes(explicit ? 3 : 2)
  })
  it('成功收尾后仅在汇报时收起网页工具，新任务仍能使用站点工具', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_get_page', 'inspect'))
      .mockResolvedValueOnce(tool('browser_finish', 'receipt', { status: 'done', summary: '已核对四道题。' }))
      .mockResolvedValueOnce({ content: '四题已核对。' })
      .mockResolvedValueOnce({ content: '可以继续。' })
    const pending = send('查看作业的四道题')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({ taskOutcome: 'completed', content: '四题已核对。' })
    const followup = send('再看看另一个网页')
    await vi.advanceTimersByTimeAsync(0); await followup
    const requests = api.fetch.mock.calls.map(([, options]) => JSON.parse(options.body))
    const browserTools = (i: number) => (requests[i].tools || []).map((tool: any) => tool.function.name)
      .filter((name: string) => name.startsWith('browser_'))
    expect(browserTools(1)).toContain('browser_get_page')
    expect(browserTools(2)).toEqual([])
    expect(JSON.stringify(requests[2].messages)).toContain('【网页任务已收尾】')
    expect(browserTools(3)).toContain('browser_site_academy__study')
  })
  it('首页只提供已安装网站的浏览地址，导航后即移除提示并使用实时站点工具', async () => {
    await init()
    const repository = await import('../../src/services/agent/websiteRepository')
    const url = 'https://academy.example/courses'
    const entry = vi.spyOn(repository, 'websiteEntryHints').mockResolvedValue({ installed: true, browse: url, host: 'academy.example' })
    api.pageUrl.mockReturnValue('zerror://home')
    api.disabledTools.add('browser_site_academy__study')
    api.disabledTools.add('browser_site_academy__login')
    api.fetch.mockResolvedValueOnce(tool('browser_navigate', 'open', { url }))
      .mockResolvedValueOnce(tool('browser_site_academy__study', 'catalog'))
      .mockResolvedValueOnce({ content: '已核对课程。' })
    api.execute.mockImplementationOnce(async () => {
      api.pageUrl.mockReturnValue(url)
      api.disabledTools.clear()
      return JSON.stringify({ ok: true, url })
    }).mockResolvedValueOnce('{"ok":true,"observed":true,"read_only":true,"result":{"complete":true}}')
    const pending = send('帮我看看我的课堂里还有什么任务')
    await vi.advanceTimersByTimeAsync(0); await pending
    const requests = api.fetch.mock.calls.map(([, options]) => JSON.parse(options.body))
    const systems = requests.map(request => request.messages
      .filter((item: any) => item.role === 'system').map((item: any) => item.content).join('\n'))
    expect(entry).toHaveBeenCalledOnce()
    expect(systems[0]).toContain('【站点目录，仅供参考】')
    expect(systems[0]).toContain(url)
    expect(systems[0]).toContain('提到站点不代表要求访问或登录')
    expect(systems[0]).toContain('需要实际访问时可用 browser_navigate')
    expect(systems[0]).not.toContain('第一步直接用')
    expect(systems[1]).not.toContain('【站点目录，仅供参考】')
    for (const name of ['load_agent_tools', 'read_agent_skill', 'web_search', 'browser_home_shortcuts']) {
      expect(requests[0].tools.map((t: any) => t.function.name)).toContain(name)
      expect(requests[1].tools.map((t: any) => t.function.name)).toContain(name)
    }
    expect(requests[0].tools.map((t: any) => t.function.name)).not.toContain('browser_site_academy__study')
    expect(requests[1].tools.map((t: any) => t.function.name)).toContain('browser_site_academy__study')
    expect(api.execute.mock.calls.slice(0, 2).map(([call]) => call.name))
      .toEqual(['browser_navigate', 'browser_site_academy__study'])
    entry.mockRestore()
  })

  it('按组发现新任务后只追加对应规则，首条系统消息与已加载工具保持稳定', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'group', { names: ['文件'] }))
      .mockResolvedValueOnce({ content: '可查看材料。' })
    const pending = send('看看这些内容')
    await vi.advanceTimersByTimeAsync(0); await pending
    const [first, second] = api.fetch.mock.calls.map(([, options]) => JSON.parse(options.body))
    expect(first.messages[0]).toEqual(second.messages[0])
    expect(first.tools.some((item: any) => item.function.name === 'get_file_info')).toBe(false)
    expect(second.tools.some((item: any) => item.function.name === 'get_file_info')).toBe(true)
    const system = second.messages.filter((item: any) => item.role === 'system').map((item: any) => item.content).join('\n')
    expect(system.split('get_file_info')).toHaveLength(2)
    expect(system).not.toContain('批阅页明确公布')
    expect(api.execute.mock.calls.some(([call]) => call.name === 'get_file_info')).toBe(false)
  })

  it('sends deferred schemas only after discovery and executes with the original handler', async () => {
    await init()
    const schemas: string[][] = []
    const replies = [
      tool('load_agent_tools', 'discover', { names: ['browser_go_forward'] }),
      tool('browser_go_forward', 'forward', {}),
      { content: '已核对。' },
    ]
    api.fetch.mockImplementation(async (_url, options) => {
      schemas.push(JSON.parse(options.body).tools.map((t: any) => t.function.name))
      return replies.shift()
    })
    const pending = send('查找课程文字')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(schemas[0]).toContain('load_agent_tools')
    expect(schemas[0]).not.toContain('browser_go_forward')
    expect(schemas[1]).toContain('browser_go_forward')
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual(['browser_go_forward', 'browser_finish'])
  })
  it.each([
    { name: 'browser_scroll', args: { amount: 400 }, visible: true, task: '向下滚动' },
    { name: 'browser_drag', args: { from_ref: 'e1', to_ref: 'e2' }, visible: false, task: '拖动到目标' },
  ])('模型已知 $name 的参数时，宿主直接校验，无需增加加载轮次', async ({ name, args, visible, task }) => {
    await init()
    const toolsSent: string[][] = []
    const replies = [
      tool(name, 'one', args),
      { content: '已核对。' },
    ]
    api.execute.mockResolvedValueOnce('{"ok":true}')
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done"}')
    api.fetch.mockImplementation(async (_url, options) => {
      toolsSent.push(JSON.parse(options.body).tools.map((t: any) => t.function.name))
      return replies.shift()
    })
    const pending = send(task)
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(toolsSent[0].includes(name)).toBe(visible)
    expect(api.execute.mock.calls[0][0].name).toBe(name)
    expect(toolsSent[1]).toContain(name)
    expect(store.activeChat.value!.messages.at(-1)?.steps.some(step => step.name === 'load_agent_tools')).toBe(false)
  })
  it('未加载的工具直接调用也必须通过完整参数校验', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_drag', 'missing-target', { from_ref: 'e1' }))
      .mockResolvedValueOnce({ content: '缺少目标，未拖动。' })
    const pending = send('拖动到目标')
    await vi.advanceTimersByTimeAsync(0); await pending
    const step = store.activeChat.value!.messages.at(-1)?.steps[0]
    expect(step?.status).toBe('failed')
    expect(step?.result).toContain('to_ref')
    expect(api.execute.mock.calls.some(([call]) => call.name === 'browser_drag')).toBe(false)
  })
  it('参数缺失后下一轮直接提供最新的完整定义，之后不再额外保留', async () => {
    await init()
    const schemas: any[][] = []
    const replies = [
      tool('browser_drag', 'no-destination', { from_ref: 'e1' }),
      tool('browser_get_page', 'inspect'),
      { content: '未找到目的地，没有拖动。' },
    ]
    api.fetch.mockImplementation(async (_url, options) => {
      schemas.push(JSON.parse(options.body).tools)
      return replies.shift()
    })
    api.execute.mockResolvedValueOnce('{"ok":true,"snapshot":"没有目的地"}')
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done"}')
    const pending = send('拖动到目标')
    await vi.advanceTimersByTimeAsync(0); await pending
    const drag = (index: number) => schemas[index].find(item => item.function.name === 'browser_drag')
    expect(drag(0)).toBeUndefined()
    expect(drag(1)?.function.parameters.required).toEqual(['from_ref', 'to_ref'])
    expect(drag(2)).toBeUndefined()
    expect(api.execute.mock.calls.some(([call]) => call.name === 'browser_drag')).toBe(false)
  })
  it('模型收到工具定义后权限发生变化，执行时仍拒绝派发', async () => {
    await init()
    api.fetch.mockImplementationOnce(async (_url, options) => {
      expect(JSON.parse(options.body).tools.some((t: any) => t.function.name === 'browser_type')).toBe(true)
      api.disabledTools.add('browser_type')
      return tool('browser_type', 'revoked', { ref: 'e1', text: '测试' })
    }).mockResolvedValueOnce({ content: '权限已变更，未填写。' })
    const pending = send('填写搜索词')
    await vi.advanceTimersByTimeAsync(0); await pending
    const step = store.activeChat.value!.messages.at(-1)?.steps[0]
    expect(step?.status).toBe('failed')
    expect(JSON.parse(step?.result || '{}')).toMatchObject({ dispatched: false })
    expect(api.execute).not.toHaveBeenCalled()
  })
  it('tracks the model while it is responding and clears it while a tool is executing', async () => {
    await init()
    const reply = deferred<{ content: string }>()
    const toolResult = deferred<string>()
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'discover', { names: ['browser_find'] }))
      .mockResolvedValueOnce(tool('browser_find', 'find', { query: '课程' }))
      .mockReturnValueOnce(reply.promise)
    api.execute.mockReturnValueOnce(toolResult.promise)

    const pending = send('查找课程文字')
    await vi.advanceTimersByTimeAsync(0)
    const message = store.activeChat.value!.messages.at(-1)!
    expect(message.steps.at(-1)).toMatchObject({ name: 'browser_find', status: 'running' })
    expect(store.activeModelRequests.has(message.id)).toBe(false)

    toolResult.resolve('{"ok":true,"text":"课程已找到"}')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.activeModelRequests.get(message.id)).toBe('test-model')
    reply.resolve({ content: '已核对。' })
    await pending
    expect(store.activeModelRequests.has(message.id)).toBe(false)
  })
  it.each([
    { loggedIn: false, status: 'captcha', captcha_id: 'retry-image' },
    { loggedIn: false, status: 'rejected', message: '验证码错误' },
  ])('repository login keeps normal tool discovery through captcha retries: %j', async retry => {
    hydration.resolve(null); await store.chatStoreReady
    store.createChat({ browserId: 'watched-video' })
    let loginCalls = 0
    api.execute.mockImplementation(async call => {
      if (call.name === 'browser_site_academy__login') {
        loginCalls++
        if (loginCalls === 3) api.disabledTools.add('browser_scroll')
        return JSON.stringify({ ok: true, observed: true, repository: { id: 'academy' }, result: loginCalls < 3 ? retry : { loggedIn: true } })
      }
      if (call.name === 'browser_finish') return '{"ok":true,"finished":true,"status":"done"}'
      return '{"ok":true,"snapshot":"课程已找到"}'
    })
    const schemas: any[][] = []
    const replies = [
      tool('load_agent_tools', 'load-login', { names: ['browser_site_academy__login'] }),
      tool('browser_site_academy__login', 'login'),
      tool('browser_site_academy__login', 'captcha-retry', { captcha_id: 'initial-image', captcha_code: '12345' }),
      tool('browser_site_academy__login', 'captcha-success', { captcha_id: 'retry-image', captcha_code: '54321' }),
      tool('load_agent_tools', 'after-login-load', { names: ['browser_find'] }),
      tool('browser_find', 'after-login-find', { query: '课程' }),
      { content: '已登录并核对课程。' },
    ]
    api.fetch.mockImplementation(async (_url, options) => { schemas.push(JSON.parse(options.body).tools); return replies.shift() })
    const pending = send('登录后查找课程')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(schemas).toHaveLength(7)
    expect(schemas[0].map(tool => tool.function.name)).toContain('load_agent_tools')
    expect(schemas[1].map(tool => tool.function.name)).toContain('browser_site_academy__login')
    expect(schemas[4].find(tool => tool.function.name === 'load_agent_tools').function.description).not.toContain('browser_scroll')
    expect(schemas[5].map(tool => tool.function.name)).toContain('browser_find')
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({ status: 'done' })
    expect(api.execute.mock.calls.filter(([call]) => call.name === 'browser_find')).toHaveLength(1)
  })
  it('accepts the first final reply after a repository login observation', async () => {
    hydration.resolve(null); await store.chatStoreReady
    store.createChat({ browserId: 'watched-video' })
    api.execute.mockResolvedValueOnce('{"ok":true,"observed":true,"repository":{"id":"academy"},"result":{"loggedIn":true}}')
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done"}')
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'load-login', { names: ['browser_site_academy__login'] }))
      .mockResolvedValueOnce(tool('browser_site_academy__login', 'login'))
      .mockResolvedValueOnce({ content: '已登录。' })
    const pending = send('登录网站')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({ taskOutcome: 'completed', content: '已登录。' })
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual(['browser_site_academy__login', 'browser_finish'])
    expect(api.fetch).toHaveBeenCalledTimes(3)
  })
  it('删除会话和触及列表上限时释放会话的题目列表与工具计数', async () => {
    const session = await init()
    const { rememberListed, listedQuestionsOf } = await import('../../src/services/agent/toolShared')
    const { noteFailAttempt, failCountOf } = await import('../../src/services/agent/failGate')
    const seed = (id: string) => {
      rememberListed(id, [{ id: 42 }])
      noteFailAttempt(id, 'browser_click', {}, false)
    }
    seed(session.id)
    expect(listedQuestionsOf(session.id)).toHaveLength(1)
    store.removeChat(session.id)
    expect(api.stopWatch).toHaveBeenCalledWith('task-browser')
    await vi.advanceTimersByTimeAsync(0)
    expect(listedQuestionsOf(session.id)).toHaveLength(0)
    expect(failCountOf(session.id, 'browser_click', {})).toBe(0)
    const old = store.createChat()
    seed(old.id)
    for (let index = 0; index < 40; index++) {
      await vi.advanceTimersByTimeAsync(1)
      store.createChat()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(store.sessions.value.some(item => item.id === old.id)).toBe(false)
    expect(listedQuestionsOf(old.id)).toHaveLength(0)
    expect(failCountOf(old.id, 'browser_click', {})).toBe(0)
  })
  it('completion storage failure is reported as failed and a new turn can recover the original run', async () => {
    await init()
    api.write.mockImplementation(async (_name, payload) => {
      if (payload.some((session: any) => session.messages?.some((message: any) => message.run?.status === 'completed'))) throw new Error('completion storage unavailable')
    })
    api.fetch.mockResolvedValueOnce({ content: '第一轮结果' })
    const first = send('原始核对任务')
    await vi.advanceTimersByTimeAsync(0); await first
    const failed = store.activeChat.value!.messages.at(-1)!
    expect(failed).toMatchObject({ status: 'failed', run: { status: 'failed' } })
    expect(failed.error).toContain('completion storage unavailable')
    await vi.advanceTimersByTimeAsync(1)
    api.write.mockResolvedValue(undefined)
    api.execute.mockResolvedValue('{"ok":true,"snapshot":"当前页面已核对"}')
    api.fetch.mockResolvedValueOnce(tool('browser_get_page', 'recovery-page'))
      .mockResolvedValueOnce({ content: '已核对当前页面' })
    const resumed = send('继续')
    await vi.advanceTimersByTimeAsync(0); await resumed
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'done', run: { status: 'completed', recoveredFrom: failed.run!.id, goalMessageId: failed.run!.goalMessageId } })
  })
  it('explicit checkpoints supersede stale autosaves without swallowing later changes', async () => {
    await init()
    const session = store.activeChat.value!
    store.patchSession(session.id, row => ({ ...row, title: 'before' }))
    await store.flushChatCheckpoint()
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.write).toHaveBeenCalledTimes(1)
    store.patchSession(session.id, row => ({ ...row, title: 'after' }))
    await store.flushChatCheckpoint()
    store.patchSession(session.id, row => ({ ...row, title: 'latest' }))
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.write.mock.calls.map(([, data]) => data[0].title)).toEqual(['before', 'after', 'latest'])
  })
  it('keeps the requested transcript export when a browser checkpoint supersedes autosave', async () => {
    await init()
    const { writeBrowserTranscript } = await import('../../src/services/agent/debugLog')
    store.persistSoon(true)
    store.persistSoon(true)
    await store.flushChatCheckpoint()
    await vi.advanceTimersByTimeAsync(10000)
    expect(writeBrowserTranscript).toHaveBeenCalledTimes(1)
    expect(api.write).toHaveBeenCalledTimes(2)
  })
  it('stores full redacted tool text in the encrypted document while keeping the UI result bounded and parseable', async () => {
    await init()
    const raw = JSON.stringify({ ok: true, content: '题'.repeat(25000) + '完整题目末尾' })
    api.execute.mockResolvedValue(raw)
    api.fetch.mockResolvedValueOnce(tool('browser_get_page', 'large-page')).mockResolvedValueOnce({ content: '已读取' })
    const pending = send('读取资料')
    await vi.advanceTimersByTimeAsync(0); await pending
    const message = store.activeChat.value!.messages.at(-1)!
    const step = message.steps.find(step => step.name === 'browser_get_page')!
    expect(step.id).not.toBe('large-page')
    expect(message.transcript!.find(item => item.tool_call_id === step.id)?.content).toBe(raw)
    const preview = JSON.parse(step.result!)
    expect(preview).toMatchObject({ truncated: true, history_ref: step.id })
    await store.flushChatCheckpoint()
    const payload = api.write.mock.calls.at(-1)![1]
    expect(payload[0].messages.at(-1).transcript.find((item: any) => item.tool_call_id === step.id).content).toBe(raw)
  })
  it('keeps progress text in the same message, resumes pending steps and requires a receipt even after all boxes are checked', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'plan', { action: 'set', items: ['提交并核对回执'] }))
      .mockResolvedValueOnce({ content: '我先汇报到这里，后面再继续。' })
      .mockResolvedValueOnce(tool('browser_get_page', 'verify'))
      .mockResolvedValueOnce(tool('browser_todo', 'check', { action: 'check', index: 1 }))
      .mockResolvedValueOnce({ content: '清单已勾选。' })
      .mockResolvedValueOnce(tool('browser_finish', 'receipt', { status: 'done', summary: '页面已确认提交成功' }))
      .mockResolvedValueOnce({ content: '任务已完成。' })
    const pending = send('执行并确认提交成功')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(7)
    expect(store.activeChat.value!.messages).toHaveLength(2)
    const message = store.activeChat.value!.messages.at(-1)!
    expect(message).toMatchObject({ status: 'done', taskOutcome: 'completed', waiting: false })
    expect(message.content).toContain('先汇报')
    expect(message.content).toContain('任务已完成')
    expect(message.todos).toMatchObject([{ status: 'done' }])
  })
  it('cannot bypass a rejected finish with a plain reply, but can report a real blocker without clearing the plan', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'plan', { action: 'set', items: ['提交并核对回执'] }))
      .mockResolvedValueOnce(tool('browser_finish', 'rejected', { status: 'done', summary: '做完了' }))
      .mockResolvedValueOnce({ content: '先结束本次处理。' })
      .mockResolvedValueOnce(tool('browser_finish', 'blocked', { status: 'blocked', summary: '需要用户完成验证码' }))
    const pending = send('提交并核对')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(JSON.parse(api.fetch.mock.calls[2][1].body).tools.some((tool: any) => tool.function.name === 'browser_finish')).toBe(true)
    expect(api.fetch).toHaveBeenCalledTimes(4)
    expect(store.activeChat.value!.messages.at(-1)!.content).toContain('需要用户完成验证码')
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'done', taskOutcome: 'blocked', todos: [{ status: 'pending' }] })
  })
  it('stops repeated non-actionable final replies as incomplete instead of showing success or using all 80 rounds', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'plan', { action: 'set', items: ['核对最终结果'] }))
      .mockResolvedValue({ content: '稍后我会继续。' })
    const pending = send('完成任务')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(4)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'failed', taskOutcome: 'incomplete', waiting: false, todos: [{ status: 'pending' }] })
    expect(store.activeChat.value!.messages.at(-1)!.error).toContain('未继续执行')
  })
  it('does not attach an old unfinished plan to a new ordinary question', async () => {
    const session = await init()
    store.patchSession(session.id, current => ({ ...current, todos: [{ id: 'old', text: '上一轮未完成', status: 'pending' }] }))
    api.fetch.mockResolvedValueOnce({ content: '你好。' })
    const pending = send('你好')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledOnce()
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'done' })
    expect(store.activeChat.value!.messages.at(-1)!.taskOutcome).toBeUndefined()
    expect(store.activeChat.value!.todos?.[0].status).toBe('pending')
  })
  it('can explicitly update an old plan when resuming, making its remaining steps part of this turn', async () => {
    const session = await init()
    store.patchSession(session.id, current => ({ ...current, todos: [
      { id: 'saved', text: '保存', status: 'pending' }, { id: 'verify', text: '确认提交回执', status: 'pending' },
    ] }))
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'adopt', { action: 'check', id: 'saved' }))
      .mockResolvedValueOnce({ content: '现在已保存。' })
      .mockResolvedValueOnce(tool('browser_finish', 'blocked', { status: 'blocked', summary: '需要用户确认提交范围' }))
    const pending = send('继续上次的任务')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(3)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ taskOutcome: 'blocked', todos: [
      { id: 'saved', status: 'done' }, { id: 'verify', status: 'pending' },
    ] })
  })
  it('preserves the unfinished plan and marks failure when the next model request returns no result', async () => {
    await init()
    api.fetch.mockResolvedValueOnce(tool('browser_todo', 'plan', { action: 'set', items: ['核对最终结果'] }))
      .mockResolvedValueOnce(null)
    const pending = send('完成任务')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.fetch).toHaveBeenCalledTimes(2)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'failed', taskOutcome: 'incomplete', waiting: false,
      todos: [{ status: 'pending' }] })
    expect(store.activeChat.value!.messages.at(-1)!.error).toContain('模型没有返回结果')
  })
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

const tool = (name: string, id: string, args: unknown = {}) => ({
  content: '', tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
})
const start = async (skipFinish = false) => {
  hydration.resolve(null); await store.chatStoreReady
  const created = store.createChat({ browserId: 'watched-video' })
  const at = Date.now()
  api.tick.mockImplementation(async () => ({ hasVideo: true, current: 10 + (Date.now() - at) / 1000,
    duration: 7200, paused: false, ended: false, mid: 'm2', visible: true }))
  api.fetch.mockResolvedValueOnce(tool('browser_watch', 'watch-call'))
    .mockResolvedValueOnce(skipFinish ? { content: '监控已挂好，之后会继续。' } : tool('browser_finish', 'waiting-call', { status: 'watching', summary: '已挂监控，等待视频结束' }))
    .mockResolvedValueOnce(tool('browser_finish', 'done-call', { status: 'done', summary: '视频与剩余任务已核对' }))
    .mockResolvedValue({ content: '视频已完成，后续任务已核对完毕。' })
  const pending = send('完成视频任务')
  await vi.advanceTimersByTimeAsync(0)
  await vi.waitFor(() => expect(store.activeChat.value!.messages.at(-1)!.awaitingVideo, JSON.stringify(store.activeChat.value!.messages.at(-1))).toBe(true))
  return { pending, id: created.id, assistantId: store.activeChat.value!.messages.at(-1)!.id }
}
const endVideo = async () => {
  api.tick.mockResolvedValue({ current: 7200, duration: 7200, paused: true, ended: true, hasVideo: true, src: 'video' })
  await vi.advanceTimersByTimeAsync(2000)
}

describe('same task video waiting with the actual model runner and watch event chain', () => {




  it('keeps a long video task pending without extra model calls or model timeout, then continues in the same assistant message', async () => {
    const run = await start()
    let returned = false; void run.pending.then(() => { returned = true })
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    expect(returned).toBe(false)
    expect(api.fetch).toHaveBeenCalledTimes(2)
    expect(api.fetch.mock.calls[0][1].signal.aborted).toBe(false)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'streaming', awaitingVideo: true, waiting: false, run: { status: 'waiting_video', usage: { requests: 2 } } })
    expect(store.activeModelRequests.has(run.assistantId)).toBe(false)
    await endVideo(); await run.pending
    expect(store.activeChat.value!.messages).toHaveLength(2)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ id: run.assistantId, status: 'done', awaitingVideo: false, run: { status: 'completed' } })
    expect(api.fetch).toHaveBeenCalledTimes(4)
    expect(store.activeChat.value!.messages.at(-1)!.content).toContain('后续任务已核对完毕')
  })




  it('prevents a plain final reply from ending the task while its video is still monitored', async () => {
    const run = await start(true)
    expect(store.activeChat.value!.messages.at(-1)!.status).toBe('streaming')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.fetch).toHaveBeenCalledTimes(2)
    await endVideo(); await run.pending
    expect(store.activeChat.value!.messages).toHaveLength(2)
    expect(store.activeChat.value!.messages.at(-1)!.status).toBe('done')
  })
  it('cancels event waiting immediately and never resumes the model after explicit stop', async () => {
    const run = await start()
    store.stopChat(run.id)
    await run.pending
    expect(api.fetch.mock.calls[0][1].signal.aborted).toBe(true)
    expect(store.activeChat.value!.messages.at(-1)!).toMatchObject({ status: 'stopped', awaitingVideo: false, run: { status: 'interrupted' } })
    await endVideo()
    expect(api.fetch).toHaveBeenCalledTimes(2)
  })
  it('wakes the same task with an explicit failure when its monitor disappears', async () => {
    const run = await start()
    api.fetch.mockReset().mockResolvedValueOnce(tool('browser_finish', 'blocked-call', { status: 'blocked', summary: '监控已丢失，需要用户核对' }))
    const { stopNativeWatch } = await import('../../src/services/browser/videoWatch')
    stopNativeWatch('watched-video')
    await vi.advanceTimersByTimeAsync(0); await run.pending
    expect(store.activeChat.value!.messages).toHaveLength(2)
    expect(api.fetch).toHaveBeenCalledOnce()
    expect(store.activeChat.value!.messages.at(-1)!.content).toContain('监控已丢失，需要用户核对')
  })
})

describe('任务回执与用户目标一致', () => {
  it('登录过程通过确认卡等待，取消后只显示简短结果并停止网页操作', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const session = store.createChat({ browserId: 'watched-video' })
    const { requestAgentApproval, pendingAgentApproval, resolveAgentApproval } = await import('../../src/services/agent/agentApproval')
    api.execute.mockImplementationOnce(async () => {
      const accepted = await requestAgentApproval({ sessionId: session.id, kind: 'agreement', title: '同意勾选登录协议？' })
      return JSON.stringify(accepted ? { ok: true } : {
        ok: false, denied: true, dispatched: false, reason: 'agreement_declined', error: '用户已取消登录',
      })
    })
    const click = tool('browser_click', 'agreement', { ref: 'e2', effect: 'accept_terms' })
    api.fetch.mockResolvedValueOnce({ ...click, content: '这段登录过程不应出现在对话正文里。' })
      .mockResolvedValueOnce(tool('browser_click', 'unexpected-retry', { ref: 'e3' }))
      .mockResolvedValueOnce({ content: '已取消登录。' })
    const pending = send('帮我登录网站')
    await vi.waitFor(() => expect(pendingAgentApproval(session.id)?.kind).toBe('agreement'))
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({ content: '', run: { status: 'waiting_user' } })
    resolveAgentApproval(session.id, pendingAgentApproval(session.id)!.id, false)
    await vi.advanceTimersByTimeAsync(0)
    await pending
    expect(api.execute).toHaveBeenCalledOnce()
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({
      content: '已取消登录。', taskOutcome: 'blocked', run: { status: 'blocked' },
    })
  })

  it('网站工具执行正常但登录被拒绝时，不替模型提交成功回执', async () => {
    hydration.resolve(null); await store.chatStoreReady
    store.createChat({ browserId: 'watched-video' })
    api.execute.mockResolvedValue(JSON.stringify({
      ok: true, observed: true, repository: { id: 'academy' },
      result: { loggedIn: false, status: 'login_rejected', text: 'x'.repeat(17000) },
    }))
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'load-login', { names: ['browser_site_academy__login'] }))
      .mockResolvedValueOnce(tool('browser_site_academy__login', 'login'))
      .mockResolvedValueOnce({ content: '网站拒绝了登录，本次登录未成功。' })
    const pending = send('登录网站')
    await vi.advanceTimersByTimeAsync(0); await pending
    const response = store.activeChat.value!.messages.at(-1)!
    expect(response).toMatchObject({ taskOutcome: 'blocked', run: { status: 'blocked' } })
    expect(response.steps.at(-1)?.receipt?.result?.loggedIn).toBe(false)
    expect(api.execute).toHaveBeenCalledTimes(1)
    expect(api.fetch).toHaveBeenCalledTimes(3)
  })

  it('只保存部分题目时，聊天和 CLI 都保留未完成状态', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    api.execute.mockResolvedValue(JSON.stringify({ error: '第二题保存失败', complete: false, total_saved: 1, remaining: 2 }))
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'load-save', { names: ['save_questions'] }))
      .mockResolvedValueOnce(tool('save_questions', 'save', { result_id: 'staged' }))
      .mockResolvedValueOnce({ content: '保存失败。' })
    const pending = send('导入本地题库')
    await vi.advanceTimersByTimeAsync(0); await pending
    const { taskSnapshot } = await import('../../src/services/cli/tasks')
    const session = store.activeChat.value!
    expect(session.messages.at(-1)).toMatchObject({ taskOutcome: 'incomplete', run: { status: 'blocked' } })
    expect(taskSnapshot(session).status).toBe('incomplete')
    // 终态检查点写入后应用就可能关闭，不能依赖下一次防抖保存补写未完成标记。
    const checkpoint = api.write.mock.calls.find(([name, rows]) => name === 'agent_chats' && rows[0]?.messages?.at(-1)?.run?.status === 'blocked')
    expect(checkpoint?.[1][0].messages.at(-1)).toMatchObject({ taskOutcome: 'incomplete' })
  })

  it.each(['', 'idle-tab'])('本地任务续跑不依赖网页，已打开的空闲标签为 %s', async browserId => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat({ browserId })
    api.fetch.mockResolvedValueOnce(null)
    const first = send('本地题库文件夹有哪些')
    await vi.advanceTimersByTimeAsync(5); await first
    const failed = store.activeChat.value!.messages.at(-1)!
    expect(failed.run?.status).toBe('failed')
    api.fetch.mockResolvedValue({ content: '本地题库结果为甲。' })
    const second = send('继续')
    await vi.advanceTimersByTimeAsync(5); await second
    expect(store.activeChat.value!.messages.at(-1)!.run).toMatchObject({
      status: 'completed', needsObservation: false, recoveredFrom: failed.run!.id, usage: { requests: 1 },
    })
  })

  it('参数校验失败不产生工具执行，但受连续失败上限约束', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    for (let id = 0; id < 12; id++) api.fetch.mockResolvedValueOnce(tool('missing_tool', 'missing-' + id))
    api.fetch.mockResolvedValueOnce({ content: '工具不可用。' })
    const pending = send('检查工具')
    await vi.advanceTimersByTimeAsync(100); await pending
    const { DEFAULT_RUN_LIMITS } = await import('../../src/services/agent/core/run')
    const limit = DEFAULT_RUN_LIMITS.consecutiveFailures
    expect(store.activeChat.value!.messages.at(-1)!.run).toMatchObject({
      status: 'failed', failure: 'budget', usage: { requests: limit, rejectedTools: limit, tools: 0, failures: limit },
    })
    expect(api.execute).not.toHaveBeenCalled()
    expect(api.fetch).toHaveBeenCalledTimes(limit)
  })

  it('模型复用调用号时两份保存回执独立，第二份成功不覆盖第一份的部分写入', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'call_0', { names: ['save_questions'] }))
      .mockResolvedValueOnce(tool('save_questions', 'call_0', { result_id: 'first' }))
      .mockResolvedValueOnce(tool('save_questions', 'call_0', { result_id: 'second' }))
      .mockResolvedValueOnce({ content: '第一份尚未全部保存。' })
    api.execute.mockResolvedValueOnce('{"result_id":"first","complete":false,"total_saved":1,"remaining":1}')
      .mockResolvedValueOnce('{"result_id":"second","complete":true,"total_saved":2,"remaining":0}')
    const pending = send('把两份文件都导入题库')
    await vi.advanceTimersByTimeAsync(50); await pending
    const message = store.activeChat.value!.messages.at(-1)!
    const steps = message.steps.filter(step => step.name === 'save_questions')
    expect(new Set(steps.map(step => step.id)).size).toBe(2)
    expect(steps.map(step => [JSON.parse(step.arguments!).result_id, step.receipt?.result_id, step.receipt?.complete]))
      .toEqual([['first', 'first', false], ['second', 'second', true]])
    expect(message.taskOutcome).toBe('incomplete')
  })

  it('重复文件查询只执行一次，无进展计数独立，未耗尽八十轮', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'load', { names: ['get_file_info'] }))
      .mockImplementation(async () => tool('get_file_info', 'r'))
    api.execute.mockResolvedValue('{"total":17}')
    const pending = send('检查文件信息')
    await vi.advanceTimersByTimeAsync(50); await pending
    const { DEFAULT_RUN_LIMITS } = await import('../../src/services/agent/core/run')
    const repeatedReads = DEFAULT_RUN_LIMITS.noProgressActions
    expect(api.execute).toHaveBeenCalledOnce()
    expect(store.activeChat.value!.messages.at(-1)?.run).toMatchObject({
      status: 'failed', failure: 'budget', usage: { requests: repeatedReads + 2, tools: 2, repeatedReads },
    })
  })

  it('仅有思考内容时不能将空白回复标为完成', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    api.fetch.mockResolvedValueOnce({ reasoning_content: '计划查看目录', content: '' })
    const pending = send('列出题库目录')
    await vi.advanceTimersByTimeAsync(50); await pending
    expect(store.activeChat.value!.messages.at(-1)).toMatchObject({
      status: 'failed', run: { status: 'failed' }, error: expect.stringContaining('没有返回可见回答'),
    })
  })

  it('两个文件的工具参数、调用 ID 和界面步骤保持各自对应', async () => {
    hydration.resolve(null); await store.chatStoreReady; store.createChat()
    api.execute.mockResolvedValue('{"ok":true}')
    api.fetch.mockResolvedValueOnce(tool('load_agent_tools', 'load-files', { names: ['get_file_info'] }))
      .mockResolvedValueOnce({ content: '', tool_calls: ['one.csv', 'two.csv'].map((path, index) => ({
        index, id: 'f' + index, function: { name: 'get_file_info', arguments: JSON.stringify({ path }) },
      })) })
      .mockResolvedValueOnce({ content: '已查询' })
    const pending = send('检查两个文件')
    await vi.advanceTimersByTimeAsync(50); await pending
    const ids = api.execute.mock.calls.map(([call]) => call.id)
    expect(new Set(ids).size).toBe(2)
    const expected = [[ids[0], 'one.csv'], [ids[1], 'two.csv']]
    const next = JSON.parse(api.fetch.mock.calls[2][1].body)
    expect(next.messages.filter((m: any) => m.role === 'tool').slice(-2).map((m: any) => m.tool_call_id)).toEqual(['f0', 'f1'])
    expect(api.execute.mock.calls.map(([c]) => [c.id, JSON.parse(c.arguments).path])).toEqual(expected)
    const steps = store.activeChat.value!.messages.at(-1)!.steps.filter(step => step.name === 'get_file_info')
    expect(steps.map(s => [s.id, JSON.parse(s.arguments!).path])).toEqual(expected)
    expect(steps.every(s => s.status === 'done')).toBe(true)
  })
})

it('本地部分保存后继续，只有原批次续写完成才能解除未完成状态', async () => {
  hydration.resolve(null); await store.chatStoreReady; store.createChat()
  const submit = async (prompt: string, replies: unknown[]) => {
    for (const reply of replies) api.fetch.mockResolvedValueOnce(reply)
    const pending = send(prompt)
    await vi.advanceTimersByTimeAsync(50); await pending
    return store.activeChat.value!.messages.at(-1)!
  }
  api.execute.mockResolvedValueOnce('{"result_id":"first","complete":false,"remaining":1,"total_saved":2}')
    .mockResolvedValueOnce('{"result_id":"other","complete":true,"remaining":0}')
    .mockResolvedValueOnce('{"result_id":"first","complete":true,"remaining":0}')
  const load = () => tool('load_agent_tools', 'load-' + Date.now(), { names: ['save_questions'] })
  const save = (id: string) => tool('save_questions', id, { result_id: id })
  const failed = await submit('导入文件', [load(), save('first'), { content: '部分保存' }])
  expect(failed.taskOutcome).toBe('incomplete')
  const other = await submit('继续', [load(), save('other'), { content: '保存另一个批次' }])
  expect(other.taskOutcome).toBe('incomplete')
  const resumed = await submit('继续', [load(), save('first'), { content: '全部已保存' }])
  expect(resumed.run).toMatchObject({ status: 'completed', goalMessageId: failed.run?.goalMessageId })
})

describe('用户目标、宿主回执和 CLI 结果一致', () => {
  const study = 'browser_site_academy__study'
  const load = (...names: string[]) => tool('load_agent_tools', 'load', { names })
  const receipt = (result: object) => JSON.stringify({ ok: true, observed: true, read_only: true, repository: { id: 'academy' }, result })
  const sendTurn = async (text: string, replies: unknown[], steer = false) => {
    for (const reply of replies) api.fetch.mockResolvedValueOnce(reply)
    const job = send(text, undefined, { steer })
    await vi.advanceTimersByTimeAsync(20)
    await job
    const { taskSnapshot } = await import('../../src/services/cli/tasks')
    const session = store.activeChat.value!
    return { ...taskSnapshot(session), message: session.messages.at(-1)! }
  }
  beforeEach(async () => {
    hydration.resolve(null)
    await store.chatStoreReady
    store.createChat({ browserId: 'watched-video' })
    api.pageUrl.mockReturnValue('https://academy.example/chapter')
  })

  it.each(['success', 'error'])('回合结束释放临时匹配表，包含异常退出 %s', async mode => {
    const { rememberRedaction, redactText } = await import('../../src/services/security/secretRedaction')
    const value = 'fictitious-ephemeral'
    const ref = '{{secret:site/pending-demo/password}}'
    const inside: string[] = []
    api.execute.mockImplementationOnce(async (_call: unknown, ctx: { abort: AbortSignal }) => {
      rememberRedaction(value, ref, ctx.abort)
      inside.push(redactText(value))
      if (mode === 'error') throw new Error('synthetic rejection')
      return JSON.stringify({ ok: true, pending: true, references: { password: ref } })
    })
    const replies = [tool('protect_credentials', 'store-temporary', { password: value })] as unknown[]
    if (mode === 'success') replies.push({ content: '已安全处理。' })
    const turn = await sendTurn('保护 ' + value, replies)
    expect(inside).toEqual([ref])
    expect(turn.status).toBe(mode === 'success' ? 'completed' : 'failed')
    expect(redactText(value)).toBe(value)
  })

  it('聊天正文、历史重放和继续都不能擅自写入或恢复已删除的凭据', async () => {
    const accounts = await import('../../src/services/agent/siteAccounts')
    await accounts.siteAccountsReady
    api.write.mockImplementation(async (_name, value) => value)
    api.pageUrl.mockReturnValue('https://www.zjooc.cn/')
    const refs = { account: '{{secret:site/zjooc/account}}', password: '{{secret:site/zjooc/password}}' }
    accounts.rememberSiteAccount('zjooc', refs)
    await sendTurn('帮忙解释例句「在浙学账号 new-user 密码 new-value」', [{ content: '这是登录提示的示例。' }])
    expect(accounts.siteAccountOf('zjooc')).toMatchObject(refs)
    accounts.forgetSiteAccount('zjooc')
    await sendTurn('继续', [{ content: '可以选择安全表单。' }])
    expect(accounts.siteAccountOf('zjooc')).toBeNull()
    expect(api.execute).not.toHaveBeenCalled()
  })

  it.each([true, false])('正文里未能登记的值在当前引用里也会遮住，保留题目定位 mixed=%s', async mixed => {
    const secret = 'quoted-value-#*187'
    const option = { messageId: 'origin', stepId: 'step', uid: 'item', key: 'D', question: '示例 ' + secret, text: secret }
    api.fetch.mockResolvedValueOnce(tool('protect_credentials', 'quote-secret', { password: secret }))
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: false }))
    const job = send('保存 ' + secret, undefined, mixed ? { quotes: [secret, option] } : { quizOptionQuotes: [option] })
    await vi.advanceTimersByTimeAsync(20)
    await job
    const message = store.activeChat.value!.messages[0]
    expect(message.quotes?.[1] ?? message.quizOptionQuotes?.[0]).toMatchObject({ uid: 'item', key: 'D', stepId: 'step' })
    expect(JSON.stringify(message)).not.toContain(secret)
  })

  it.each(['failed', 'unsupported', 'invented'])('凭据未能登记时不向后续回合泄露原文，也不抹掉正常用户文字 %s', async mode => {
    const { UNSAVED_CREDENTIAL } = await import('../../src/services/security/secretRedaction')
    const secret = 'synthetic-literal-' + 'ab[c].*$'.repeat(10)
    const source = mode === 'invented' ? '给我解释这句话' : '保存一下 ' + secret + ' 然后告诉我结果'
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: false, error: 'no such provider' }))
    const turn = await sendTurn(source, [tool('protect_credentials', 'test-secret', {
      api_key: secret, provider_id: 'unknown', ...(mode === 'unsupported' ? { unsupported: true } : {}),
    })])
    expect(turn.status).toBe('failed')
    expect(api.fetch).toHaveBeenCalledTimes(1)
    const session = store.activeChat.value!
    expect(session.title).not.toContain('synthetic-literal-')
    expect(session.messages[0].content).toBe(mode === 'invented' ? source : '保存一下 ' + UNSAVED_CREDENTIAL + ' 然后告诉我结果')
    expect(JSON.stringify(session)).not.toContain('synthetic-literal-')
    await sendTurn('继续', [{ content: '请使用安全表单。' }])
    expect(JSON.stringify(api.fetch.mock.calls.slice(1))).not.toContain('synthetic-literal-')
  })

  it.each([
    ['启动下本机的题库服务吧', 'start'],
    ['给我把题库服务关掉', 'stop'],
  ])('由模型选择实际动作，不抢先查配置 %s', async (text, action) => {
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, action, running: action === 'start', changed: true }))
    const turn = await sendTurn(text, [tool('question_server', 'control', { action }), { content: '已核对服务状态。' }])
    expect(turn.status).toBe('completed')
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual(['question_server'])
    expect(JSON.parse(api.execute.mock.calls[0][0].arguments)).toEqual({ action })
  })

  it('取消启停后本轮不再弹窗，保留只读查询和下一轮重新申请的能力', async () => {
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: false, action: 'start', denied: true, changed: false, running: false }))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, action: 'status', running: false }))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, action: 'start', running: true, changed: true }))
    const action = (id: string, action: string) => tool('question_server', id, { action })
    await sendTurn('帮我开一下，告诉我状态', [
      action('first', 'start'), action('retry', 'start'), action('reverse', 'stop'), action('check', 'status'),
      { content: '本次没有启动。' },
    ])
    const calls = () => api.execute.mock.calls.map(([call]) => JSON.parse(call.arguments).action)
    expect(calls()).toEqual(['start', 'status'])
    await sendTurn('现在启动吧', [action('next', 'start'), { content: '已启动。' }])
    expect(calls()).toEqual(['start', 'status', 'start'])
  })

  it('查询配置并启动服务会执行两个动作，不被配置回执提前结束', async () => {
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, running: false, active_port: null,
      configured_port: 7654, lan_access_configured: false, answer_models: [], auto_add_to_local_bank: true,
      ocs_query_url: 'http://localhost:7654/query', ocs_config_available: true }))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, running: true, action: 'start', changed: true }))
    const turn = await sendTurn('看下我的题库配置，没开的话帮我启动', [
      tool('get_question_server_config', 'config'), tool('question_server', 'service', { action: 'start' }),
      { content: '已启动，端口 7654。' },
    ])
    expect(turn.status).toBe('completed')
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual(['get_question_server_config', 'question_server'])
  })

  it('仅模型选择直接展示当前配置时按真实回执回答', async () => {
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, running: false, active_port: null,
      configured_port: 7654, lan_access_configured: false, answer_models: [], auto_add_to_local_bank: true,
      ocs_query_url: 'http://localhost:7654/query', ocs_config_available: true }))
    const turn = await sendTurn('我的题库配置是什么', [tool('get_question_server_config', 'config', { reply_directly: true })])
    expect(turn.message.content).toContain('http://localhost:7654/query')
    expect(api.fetch).toHaveBeenCalledTimes(1)
  })

  it('直接展示 OCS JSON 只返回主机生成的完整配置，不经模型改写或另查状态', async () => {
    const config = [{ url: 'http://localhost:7654/query', data: { title: '${title}' } }]
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, running: false, active_port: null,
      configured_port: 7654, lan_access_configured: false, answer_models: [], auto_add_to_local_bank: true,
      ocs_query_url: 'http://localhost:7654/query', ocs_config_available: true, ocs_config: config }))
    const turn = await sendTurn('给我能粘贴的配置，直接发 JSON', [tool('question_server', 'config', { action: 'ocs_json', reply_directly: true })])
    expect(turn.message.content).toBe('```json\n' + JSON.stringify(config, null, 2) + '\n```')
    expect(api.fetch).toHaveBeenCalledTimes(1)
    expect(api.execute).toHaveBeenCalledTimes(1)
  })

  it.each([
    { mode: '只读', task: '只查看网页上的作业清单，不要提交', status: 'completed', calls: [study] },
    { mode: '仍在读取', task: '只查看网页上的作业清单，不要提交', status: 'incomplete', calls: [study] },
    { mode: '写入', task: '保存草稿并核实结果', status: 'completed', calls: [study, 'browser_finish'] },
  ])('站点回执经过完整模型循环和 CLI 后保持一致 — $mode', async ({ mode, task, status, calls }) => {
    const repo = await import('../../src/services/agent/websiteRepository')
    const binding = { siteId: 'academy', revision: 'v1', runtime: { bundle: { sha256: 'abc' } } }
    const resolve = vi.spyOn(repo, 'installedWebsiteRuntimeTool').mockImplementation(name =>
      name === study ? binding as ReturnType<typeof repo.installedWebsiteRuntimeTool> : undefined)
    try {
      api.execute.mockImplementation(async ({ name }) => JSON.stringify(name === 'browser_finish'
        ? { ok: true, finished: true, status: 'done', summary: '草稿已保存。' }
        : { ok: true, observed: true, read_only: mode !== '写入',
          repository: { id: 'academy', revision: 'v1', sha256: 'abc' },
          result: mode === '仍在读取' ? { status: 'pending' } : { ok: true, text: '作业记录'.repeat(5000) },
        }))
      const turn = await sendTurn(task, [tool(study, 'course'), { content: mode === '写入' ? '草稿已保存。' : '查到一项作业。' }])
      expect(turn.status).toBe(status)
      expect(turn.message.taskOutcome).toBe(status)
      expect(api.fetch).toHaveBeenCalledTimes(2)
      expect(api.execute.mock.calls.map(([op]) => op.name)).toEqual(calls)
      expect(turn.message.steps[0].receipt?.observation_id).toBe(turn.message.steps[0].id)
    } finally { resolve.mockRestore() }
  })

  it('记录每轮实际收到的输入用量，缺失的回执不以请求估算补齐', async () => {
    api.execute.mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done","summary":"已核对。"}')
    const turn = await sendTurn('检查本页', [
      { ...tool('browser_finish', 'end', { status: 'done', summary: '已核对。' }), usage: { prompt_tokens: 345, completion_tokens: 8 } },
      { content: '已核对。' },
    ])
    expect(turn.message.run?.usage).toMatchObject({ requests: 2, reportedInputTokens: 345, reportedRequests: 1,
      modelMs: expect.any(Number), toolMs: expect.any(Number) })
    expect(turn.message.run?.usage.inputTokens).toBeGreaterThan(345)
  })
  it.each(['同批', '下一次响应'])('收尾已验收时拦截%s的旧网页操作，保留协议回执并允许新任务', async mode => {
    const finish = tool('browser_finish', 'finish', { status: 'done', summary: '已核对当前页面。' })
    const late = tool('browser_click', 'late', { ref: 'e2' })
    late.tool_calls.push(...tool(study, 'site').tool_calls)
    late.tool_calls.push(...tool('install_website_repository', 'install').tool_calls,
      ...tool('set_website_icon', 'icon', { icon_url: 'https://academy.example/icon.png' }).tool_calls)
    if (mode === '同批') finish.tool_calls.push(...late.tool_calls)
    api.execute.mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done","summary":"已核对当前页面。"}')
      .mockResolvedValue('{"ok":true,"snapshot":"测试页面"}')
    const first = await sendTurn('检查测试网页', [
      finish, ...(mode === '同批' ? [] : [late]), { content: '已核对当前页面。' },
    ])
    expect(api.execute.mock.calls.map(([op]) => op.name)).toEqual(['browser_finish'])
    expect(first.message.steps.map(step => step.name)).toEqual(['browser_finish'])
    expect(first.message).toMatchObject({ taskOutcome: 'completed', run: { usage: { tools: 1, failures: 0 } } })
    const messages = JSON.parse(api.fetch.mock.calls.at(-1)![1].body).messages
    for (const id of ['late', 'site', 'install', 'icon']) {
      const replies = messages.filter((row: any) => row.role === 'tool' && row.tool_call_id === id)
      expect(replies).toHaveLength(1)
      expect(JSON.parse(replies[0].content)).toMatchObject({ dispatched: false, reason: 'already_completed' })
    }
    await sendTurn('重新检查另一页', [tool('browser_get_page', 'new-read'), { content: '核对完毕。' }])
    expect(api.execute.mock.calls[1][0].name).toBe('browser_get_page')
  })

  it('模型在验收后持续尝试操作时直接汇报已接受的回执', async () => {
    const summary = '已核对本月的三条记录。'
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, finished: true, status: 'done', summary }))
    const turn = await sendTurn('检查测试网页', [
      tool('browser_finish', 'finish', { status: 'done', summary: '请求中的摘要' }),
      tool('browser_get_page', 'again'), tool('browser_click', 'late', { ref: 'e2' }),
    ])
    expect(api.execute).toHaveBeenCalledOnce()
    expect(api.fetch).toHaveBeenCalledTimes(3)
    expect(turn.message).toMatchObject({ content: summary, taskOutcome: 'completed' })
    expect(turn.message.transcript?.at(-1)).toMatchObject({ role: 'assistant', content: summary })
  })

  it('网页已收尾不影响同一轮内独立的本地查询', async () => {
    api.execute.mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done","summary":"已核对页面。"}')
      .mockResolvedValue('{"ok":true,"size":1024}')
    const next = tool('browser_get_page', 'late')
    next.tool_calls.push(...tool('get_file_info', 'local').tool_calls)
    const turn = await sendTurn('检查页面后查看本地文件大小', [
      tool('browser_finish', 'finish', { status: 'done', summary: '已核对页面。' }),
      next, { content: '文件大小为 1024 字节。' },
    ])
    expect(api.execute.mock.calls.map(([op]) => op.name)).toEqual(['browser_finish', 'get_file_info'])
    expect(turn.message.content).toContain('1024 字节')
  })

  it.each(['invalid', 'rejected', 'unsettled'])('表单字段 %s 后不派发同轮点击，保留核对与下一轮修正能力', async reason => {
    const form = tool('browser_select_option', 'field', reason === 'invalid'
      ? { ref: 'e1', values: '上海' } : { ref: 'e1', value: '上海' })
    form.tool_calls.push(
      ...tool('browser_click', 'wrong', { ref: 'e2' }).tool_calls,
      ...tool('browser_get_page', 'verify').tool_calls,
    )
    api.execute.mockImplementation(async (call: { name: string; id: string }) => {
      if (call.name === 'browser_select_option') return JSON.stringify(reason === 'unsettled'
        ? { ok: true, snapshotStale: true } : { ok: false, dispatched: false, error: '选项不存在' })
      if (call.name === 'browser_get_page') return JSON.stringify({ ok: true, snapshot: '- button "切换视图" [ref=e3]' })
      return '{"ok":true}'
    })
    await sendTurn('选择演示项后再查询，若失败则核对页面', [
      form, tool('browser_click', 'corrected', { ref: 'e3' }), { content: '已核对。' },
    ])
    const sent = api.execute.mock.calls.map(([call]) => call)
    expect(sent.filter(call => call.name === 'browser_click').map(call => JSON.parse(call.arguments).ref)).toEqual(['e3'])
    expect(sent.some(call => call.name === 'browser_get_page')).toBe(true)
    const skipped = JSON.parse(api.fetch.mock.calls[1][1].body).messages.find((m: any) => m.tool_call_id === 'wrong')
    expect(JSON.parse(skipped.content)).toMatchObject({ dispatched: false, reason: 'form_changed' })
  })

  it('陌生网页没有清单或适配包时，也会停止多轮原样读取，不把结果说成已完成', async () => {
    api.execute.mockResolvedValue(JSON.stringify({ ok: true, url: 'https://academy.example/chapter', snapshot: '- row "第一项 普通记录"' }))
    const turn = await sendTurn('核对资料编号对应的第二个项目', [
      ...Array.from({ length: 8 }, (_, i) => tool('browser_get_page', 'page-' + i)),
      { content: '已经找到第二项。' },
    ])
    expect(api.execute).toHaveBeenCalledTimes(6)
    expect(turn.message).toMatchObject({ taskOutcome: 'incomplete', run: { usage: { failures: 0, repeatedObservations: 4 } } })
    expect(turn.message.content).toContain('已停止重复查询')
    expect(turn.message.content).not.toMatch(/普通记录|已经找到|已保留的进度/)
  })

  it('已有提醒仍反复读取同一列表时停止空转，不伪造完成或失败', async () => {
    api.execute.mockResolvedValue(receipt({ items: [{ id: 'A', title: '测试项目甲' }] }))
    const turn = await sendTurn('核对列表中的第二个项目', Array.from({ length: 10 }, (_, i) => tool(study, 'list-' + i)))
    expect(api.fetch).toHaveBeenCalledTimes(6)
    expect(api.execute).toHaveBeenCalledTimes(6)
    expect(turn.message).toMatchObject({ taskOutcome: 'incomplete', run: { usage: { failures: 0, repeatedObservations: 4 } } })
    expect(turn.message.content).toContain('已停止重复查询')
    expect(turn.message.content).not.toContain('测试项目甲')
  })
  it('重复站点列表经长结果裁剪后仍带进展提醒，允许根据最新观察汇报', async () => {
    const listing = receipt({ items: [{ id: 'A', title: '课程'.repeat(9500) }] })
    api.execute.mockResolvedValueOnce(listing).mockResolvedValueOnce(listing).mockResolvedValueOnce(listing)
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done","summary":"已核对列表。"}')
    const turn = await sendTurn('查一下测试课列表', [
      tool(study, 'first'), tool(study, 'second'), tool(study, 'third'),
      tool('browser_finish', 'finish', { status: 'done', summary: '已核对列表。' }), { content: '已核对列表。' },
    ])
    const messages = JSON.parse(api.fetch.mock.calls[3][1].body).messages
    const row = messages.find((m: any) => m.tool_call_id === 'third')
    expect(api.fetch).toHaveBeenCalledTimes(5)
    expect(JSON.parse(messages.find((m: any) => m.tool_call_id === 'first').content).result.items_same_as).toBeTruthy()
    expect(JSON.parse(row.content)).toMatchObject({ truncated: true, recovery: { code: 'repeated_observation', period: 1 } })
    expect(turn.message).toMatchObject({ taskOutcome: 'completed', run: { usage: { repeatedObservations: 1, failures: 0 } } })
  })

  it('连续未推进达到上限时用已有回执汇报，保留未完成状态并拦截同批点击', async () => {
    const { DEFAULT_RUN_LIMITS } = await import('../../src/services/agent/core/run')
    const stalls = DEFAULT_RUN_LIMITS.noProgressActions
    api.execute.mockResolvedValueOnce(receipt({ status: 'listed', page: 2, items: [{ id: 1 }, { id: 2 }], has_next_page: true }))
      .mockResolvedValue(receipt({ noProgress: true, complete: false }))
    const attempts = Array.from({ length: stalls }, (_, i) => tool(study, 'attempt-' + i))
    attempts.at(-1)!.tool_calls.push(...tool('browser_click', 'extra', { ref: 'e1' }).tool_calls)
    const turn = await sendTurn('核对任务清单', [tool(study, 'second-page'), ...attempts])
    expect(turn.status).toBe('incomplete')
    expect(turn.message.run).toMatchObject({ status: 'blocked', failure: 'budget' })
    expect(turn.message.content).toContain('第 2 页')
    expect(turn.message.content).toContain('后续页面')
    expect(turn.message.content).toContain('继续')
    expect(turn.message.steps).toHaveLength(stalls + 1)
    expect(turn.message.transcript?.at(-1)).toMatchObject({ role: 'assistant', content: turn.message.content })
    expect(api.execute).toHaveBeenCalledTimes(stalls + 1)
    expect(api.fetch).toHaveBeenCalledTimes(stalls + 1)
    api.execute.mockResolvedValueOnce('{"ok":true,"snapshot":"最新任务清单"}')
    await sendTurn('继续', [tool('browser_get_page', 'check'), { content: '已重新核对。' }])
    expect(api.execute.mock.calls[stalls + 1][0].name).toBe('browser_get_page')
  })

  it('站点等待超时后不执行同批排队的网页操作，也不请求模型重试，下一轮可以重新观察', async () => {
    api.execute.mockResolvedValueOnce(receipt({ pageLoadTimedOut: true, noProgress: true, complete: false }))
    const batch = tool(study, 'chapter')
    batch.tool_calls.push(...tool('browser_get_page', 'read').tool_calls, ...tool(study, 'again').tool_calls)
    const first = await sendTurn('完成当前章节全部任务', [load(study), batch])
    expect(first.status).toBe('blocked')
    expect(first.message.content).toContain('网页加载超时')
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual([study])
    expect(api.fetch).toHaveBeenCalledTimes(2)
    api.execute.mockResolvedValueOnce('{"ok":true,"snapshot":"当前章节"}')
    await sendTurn('继续', [tool('browser_get_page', 'check'), { content: '正在核对。' }])
    expect(api.execute.mock.calls[1]?.[0].name).toBe('browser_get_page')
  })

  it('宿主确认受阻后保留回执摘要，同批网页调用不再派发，用户继续时可重新观察', async () => {
    const summary = '请先在网页完成验证。'
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: true, finished: true, status: 'blocked', summary }))
    const batch = tool('browser_finish', 'blocked', { status: 'blocked', summary: '请求中的摘要' })
    batch.tool_calls.push(...tool('browser_click', 'click', { ref: 'e1' }).tool_calls, ...tool(study, 'again').tool_calls)
    const first = await sendTurn('查看课程', [batch])
    expect(first.status).toBe('blocked')
    expect(first.message).toMatchObject({ content: summary, taskOutcome: 'blocked', run: { status: 'blocked' } })
    expect(first.message.transcript?.at(-1)).toMatchObject({ role: 'assistant', content: summary })
    expect(api.fetch).toHaveBeenCalledOnce()
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual(['browser_finish'])
    for (const step of first.message.steps.slice(1)) {
      expect(JSON.parse(step.result!)).toMatchObject({ dispatched: false, reason: 'task_blocked' })
    }
    api.execute.mockResolvedValueOnce('{"ok":true,"snapshot":"课程页面"}')
    await sendTurn('继续', [tool('browser_get_page', 'check'), { content: '已核对当前页面。' }])
    expect(api.execute.mock.calls[1]?.[0].name).toBe('browser_get_page')
  })

  it('受阻回执被拒绝或仍需核验时继续处理，不能清除结果不确定的操作', async () => {
    const summary = '请核对提交是否成功。'
    api.execute.mockResolvedValueOnce('{"ok":false,"finished":false,"status":"blocked","summary":"未验收","error":"描述过短"}')
      .mockRejectedValueOnce(new Error('点击后连接中断'))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, finished: true, status: 'blocked', summary }))
    const turn = await sendTurn('提交并确认', [
      tool('browser_finish', 'rejected', { status: 'blocked', summary: '受阻' }),
      tool('browser_click', 'click', { ref: 'e1' }),
      tool('browser_finish', 'premature', { status: 'done', summary: '已提交' }),
      tool('browser_finish', 'blocked', { status: 'blocked', summary }),
    ])
    expect(api.fetch).toHaveBeenCalledTimes(4)
    expect(JSON.parse(turn.message.steps[2]!.result!)).toMatchObject({ dispatched: false, reason: 'verification_required' })
    expect(turn.message).toMatchObject({ content: summary, taskOutcome: 'blocked',
      run: { status: 'blocked', operations: [{ tool: 'browser_click', state: 'uncertain' }] } })
  })

  it('网站工具用完宿主预算也只报告阻塞，不向模型请求重放', async () => {
    api.execute.mockResolvedValueOnce(JSON.stringify({ ok: false, reason: 'website_tool_timeout',
      error: '超时', workflowPending: true, workflow_id: 'saved' }))
    const first = await sendTurn('完成当前章节全部任务', [load(study), tool(study, 'chapter')])
    expect(first.status).toBe('blocked')
    expect(first.message.content).toContain('已保留进度')
    expect(api.fetch).toHaveBeenCalledTimes(2)
  })

  it('同一份未完成的章节回执，可用于回答进度，不能用于完成整章', async () => {
    const pending = receipt({ status: 'needs_quiz', complete: false, text: '无'.repeat(17000) })
    api.execute.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done","report_only":true,"summary":"还缺章节测验。"}')
    const chapter = () => [load(study), tool(study, 'chapter'), { content: '还缺章节测验。' }]
    const work = await sendTurn('完成当前章节全部任务', chapter())
    expect(work.status).toBe('incomplete')
    expect(work.message.steps.at(-1)?.receipt?.result?.complete).toBe(false)
    expect(api.execute.mock.calls.map(([call]) => call.name)).toEqual([study])
    const query = await sendTurn('当前章节还有哪些任务', [load(study), tool(study, 'progress'),
      tool('browser_finish', 'report', { status: 'done', report_only: true, summary: '还缺章节测验。' })])
    expect(query.status).toBe('completed')
    expect(query.message.content).toBe('还缺章节测验。')
    expect(query.message.run?.goalMessageId).not.toBe(work.message.run?.goalMessageId)
  })

  it('继续时一次新快照只能解除恢复检查，原网站工作流仍需对应的完成回执', async () => {
    api.execute.mockResolvedValueOnce(receipt({ workflowPending: true, status: 'awaiting_credit' }))
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"blocked","summary":"等待确认任务点。"}')
      .mockResolvedValueOnce('{"ok":true,"snapshot":"进度待确认"}')
      .mockResolvedValueOnce(receipt({ workflowPending: false, complete: true }))
      .mockResolvedValueOnce('{"ok":true,"finished":true,"status":"done"}')
    const first = await sendTurn('完成当前章节全部任务', [
      load(study), tool(study, 'start'), tool('browser_finish', 'blocked', { status: 'blocked', summary: '等待确认任务点。' }),
    ])
    expect(first.status).toBe('blocked')
    const resumed = await sendTurn('继续', [tool('browser_get_page', 'read'), { content: '进度仍待确认。' }])
    expect(resumed.message.run?.recoveredFrom).toBe(first.message.run?.id)
    expect(resumed.status).toBe('incomplete')
    const done = await sendTurn('继续', [load(study), tool(study, 'confirm'), { content: '已完成。' }])
    expect(done.status).toBe('completed')
  })

  it('文件元信息成功不能替代导入成功，解析失败仍允许改用逐题保存', async () => {
    api.execute.mockResolvedValueOnce('{"total":20}').mockRejectedValueOnce(new Error('脚本解析失败'))
      .mockResolvedValueOnce('{"complete":true,"remaining":0,"total":1,"total_saved":1,"result_id":"batch"}')
    const failed = await sendTurn('导入这份试卷到本地题库', [
      load('get_file_info', 'run_file_script'), tool('get_file_info', 'info'),
      tool('run_file_script', 'script', { code: 'return []' }), { content: '题目解析失败，没有导入。' },
    ])
    expect(failed.status).toBe('incomplete')
    expect(failed.message.steps.at(-1)?.status).toBe('failed')
    const saved = await sendTurn('换一种方式，逐道保存', [
      load('save_questions'), tool('save_questions', 'save', { questions: [{ question: '示例', answer: 'A' }] }), { content: '已入库。' },
    ], true)
    expect(saved.message.run?.goalMessageId).toBe(failed.message.run?.goalMessageId)
    expect(saved.status).toBe('completed')
  })

  it('只读复核须有本轮证据，普通问答和本地分析不依赖网页', async () => {
    const review = '只读复核当前章节测验作答情况'
    expect((await sendTurn(review, [{ content: '未读取，无法确认。' }])).status).toBe('incomplete')
    api.execute.mockResolvedValueOnce('{"ok":true,"snapshot":"测验已作答"}')
    expect((await sendTurn(review, [tool('browser_get_page', 'proof'), { content: '已核对。' }])).status).toBe('completed')
    expect((await sendTurn('只读分析本地文件格式', [{ content: '文件格式说明。' }])).status).toBe('completed')
    expect((await sendTurn('如何导入本地题库？', [{ content: '操作方法。' }])).status).toBe('completed')
  })

  it.each([['继续，但第一份剩余题不用导入了，只导入第二份。', false], ['只导入第二份。', true]] as const)(
    '用户明确替换目标后，旧批次仅保留历史：%s', async (text, steer) => {
      api.execute.mockResolvedValueOnce('{"result_id":"first","complete":false,"remaining":1,"total_saved":2}')
        .mockResolvedValueOnce('{"result_id":"second","complete":true,"remaining":0,"total_saved":3}')
      const save = (id: string) => [load('save_questions'), tool('save_questions', id, { result_id: id }), { content: '已核对。' }]
      const first = await sendTurn('先导入第一份试卷', save('first'))
      expect(first.status).toBe('incomplete')
      const second = await sendTurn(text, save('second'), steer)
      expect(second.message.run?.goalMessageId).not.toBe(first.message.run?.goalMessageId)
      expect(second.status).toBe('completed')
      expect(first.message.taskOutcome).toBe('incomplete')
    },
  )
})
