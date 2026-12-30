// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'fixture-grant') }))

const api = vi.hoisted(() => ({
  title: vi.fn(), selected: vi.fn(),
  read: vi.fn(), write: vi.fn(), redact: vi.fn(), subjects: vi.fn(), run: vi.fn(), claim: vi.fn(), context: vi.fn((text: string) => text),
}))
vi.mock('../../src/services/security/secureStore', () => ({
  readSecureDocument: api.read, writeSecureDocument: api.write, redactNative: api.redact,
}))
vi.mock('../../src/services/app/database', () => ({ databaseService: { listStudySubjects: api.subjects } }))
vi.mock('../../src/services/browser/appBrowser', () => ({
  peekAppBrowserUrl: () => '',
  isBrowserHome: (url: string) => !url || url === 'zerror://home',
}))
vi.mock('../../src/services/browser/control', async () => ({ browserControlState: (await import('vue')).reactive({}), claimBrowserForNewMessage: api.claim }))
vi.mock('../../src/services/model/runner', () => ({ isModelStopped: () => false, runTextModel: api.title }))
vi.mock('../../src/services/model/config', () => ({ modelConfigManager: {
  ready: Promise.resolve(), getSettings: () => ({ platforms: [] }), getSelectedAgentModel: api.selected,
} }))
vi.mock('../../src/services/study/graphStream', () => ({ studyGraphStream: { value: null }, finishStudyGraphStream: vi.fn() }))
vi.mock('../../src/services/study/timelineSummary', () => ({ finalizeStudySessionSummary: vi.fn() }))
vi.mock('../../src/services/agent/agentProfiles', () => ({ getActiveAgentProfile: () => ({}) }))
vi.mock('../../src/services/agent/agentSkills', () => ({ getEnabledSkillCatalog: () => [] }))
vi.mock('../../src/services/agent/browserLoop', () => ({ formatBrowserLiveContext: () => '' }))
vi.mock('../../src/services/agent/browserTask', () => ({ rememberBrowserTaskIntent: vi.fn() }))
vi.mock('../../src/services/platform', () => ({ bindAllWatchAgents: vi.fn(), flushAllWatchAfterTurn: vi.fn(), dropAllWatchQueues: vi.fn() }))
vi.mock('../../src/services/platform/panelAccess', () => ({ packAgentPanel: vi.fn() }))
vi.mock('../../src/services/chaoxing/browser/playback', () => ({ ensureStudyWatch: vi.fn(), liveStudyPlayback: () => ({ playing: false }) }))
vi.mock('../../src/services/agent/chatWatch', () => ({ stopWatchFor: vi.fn() }))
vi.mock('../../src/services/agent/agentApproval', () => ({ cancelApprovalsForSession: vi.fn() }))
vi.mock('../../src/services/agent/agentWait', () => ({ wakeAgentWait: vi.fn() }))
vi.mock('../../src/services/agent/subagent/owner', () => ({ abortChildrenOf: vi.fn() }))
vi.mock('../../src/services/agent/chatStudy', () => ({
  browserStatePrefix: async () => '', studyStatePrefix: async () => '', lastUserText: () => '',
  loadLiveExploreRefs: vi.fn(), maybeCompactContext: vi.fn(), modelUserContent: api.context,
  scheduleStudyProgressEval: vi.fn(), shouldAutoEvalStudy: () => ({ yes: false }), toMultimodalUserContent: vi.fn(),
}))
vi.mock('../../src/services/agent/context', () => ({
  contextSummaryPrompt: () => '', splitCompactedHistory: () => ({ kept: [] }),
}))
vi.mock('../../src/services/agent/debugLog', () => ({ clipAgentDebug: (text: string) => text, logAgentDebug: vi.fn(), writeBrowserTranscript: vi.fn() }))
vi.mock('../../src/services/agent/modelHistory', () => ({ buildModelHistory: () => [], clipToolText: (text: string) => text, clipTranscript: (items: unknown) => items }))
vi.mock('../../src/services/agent/subagent/runtime', () => ({ runAgentTurnLoop: api.run }))
vi.mock('../../src/services/agent/tools', () => ({ assembleAgentTools: () => [], availableAgentTools: () => [] }))
vi.mock('../../src/services/app/settings', () => ({ useSettings: () => ({ settings: {} }) }))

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
  api.read.mockReturnValue(hydration.promise)
  api.write.mockResolvedValue(undefined)
  api.redact.mockImplementation(async value => value)
  api.subjects.mockResolvedValue([])
  api.claim.mockResolvedValue(false)
  api.run.mockResolvedValue({ text: '回复', aborted: false })
  api.selected.mockReturnValue(null)
  api.title.mockResolvedValue('文件导入')
  store = await import('../../src/services/agent/chatStore')
  send = (await import('../../src/services/agent/chatLoop')).sendChatMessage
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('会话标题', () => {
  const finish = async (text: string, options?: Parameters<typeof send>[2]) => {
    const pending = send(text, undefined, options)
    await vi.advanceTimersByTimeAsync(0)
    await pending
    await vi.advanceTimersByTimeAsync(1)
  }
  const setup = async () => {
    hydration.resolve(null)
    await store.chatStoreReady
    store.selectChat(null)
    api.selected.mockReturnValue({ id: 'agent' })
  }

  it('先显示本地标题，完成后只概括一次，切换会话不串写或改变排序', async () => {
    await setup()
    const title = deferred<string>()
    api.title.mockReturnValue(title.promise)
    const pending = send('帮我看下英语的 Unit 6 听力作业，先别交', undefined, { modelText: '工具内部上下文' })
    const session = store.activeChat.value!
    expect(session.title).toBe('英语 Unit 6 听力作业')
    expect(api.title).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(store.sessionIsStreaming(session)).toBe(false)
    expect(store.chatAborts.has(session.id)).toBe(false)
    expect(api.title).toHaveBeenCalledOnce()
    const [prompt, , opts] = api.title.mock.calls[0]
    expect(prompt).toContain('Unit 6')
    expect(prompt).not.toContain('工具内部上下文')
    expect(opts).toMatchObject({ contextModel: { id: 'agent' }, tools: [], maxRounds: 1, retryNetwork: false, disableThinking: true })
    expect(opts.history).toBeUndefined()
    await finish('检查一下答案')
    const time = session.updatedAt
    const next = store.createChat({ title: '另一个对话' })
    title.resolve('标题：“英语 Unit 6 听力”')
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.title).toHaveBeenCalledOnce()
    expect(session).toMatchObject({ title: '英语 Unit 6 听力', titleSource: 'model', updatedAt: time })
    expect(store.activeChat.value?.id).toBe(next.id)
    expect(store.chatSessions.value.map(s => s.title)).toEqual(['另一个对话', '英语 Unit 6 听力'])
    expect(api.write.mock.calls.at(-1)?.[1]).toContainEqual(expect.objectContaining({ title: '英语 Unit 6 听力', titleSource: 'model' }))
  })

  it.each(['rename', 'remove', 'clear'])('%s 取消标题任务并忽略迟到的结果', async action => {
    await setup()
    const title = deferred<string>()
    api.title.mockReturnValue(title.promise)
    await finish('整理错题')
    const session = store.activeChat.value!
    const signal = api.title.mock.calls[0][2].signal
    if (action === 'rename') store.renameChat(session.id, '自定名称')
    if (action === 'remove') store.removeChat(session.id)
    if (action === 'clear') {
      session.browserId = 'browser'
      store.clearBrowserChat('browser')
    }
    expect(signal.aborted).toBe(true)
    title.resolve('迟到的内容')
    await vi.advanceTimersByTimeAsync(1)
    expect(store.titleRequests.size).toBe(0)
    expect(store.liveSession(session.id)?.title).toBe(action === 'rename' ? '自定名称' : action === 'clear' ? '新对话' : undefined)
  })

  it('跳过问候、主动命名、监控钩子和中止或失败的主任务', async () => {
    await setup()
    await finish('你好！')
    await finish('监控已结束', { kind: 'watch', sessionId: store.activeChat.value!.id })
    const named = store.createChat({ title: '阅读资料' })
    await finish('解释附件')
    expect(named.title).toBe('阅读资料')
    for (const result of [{ text: '', aborted: true }, { text: '', failed: '网络故障' }]) {
      store.selectChat(null)
      api.run.mockResolvedValueOnce(result)
      await finish('整理错题')
    }
    expect(api.title).not.toHaveBeenCalled()
  })

  it('概括失败保留本地标题，重试由用户发起，不把自动摘要作为消息', async () => {
    await setup()
    api.title.mockRejectedValueOnce(new Error('超时'))
    await finish('你好')
    await finish('帮我查看订单')
    const session = store.activeChat.value!
    expect(session.title).toBe('查看订单')
    expect(session.messages.at(-1)?.status).toBe('done')
    await finish('补充配送时间')
    expect(api.title).toHaveBeenCalledOnce()
    api.title.mockResolvedValueOnce('订单配送时间')
    const { summarizeChatTitle } = await import('../../src/services/agent/chatTitleGeneration')
    await summarizeChatTitle(session.id)
    expect(api.title.mock.calls[1][0]).toContain('补充配送时间')
    expect(session.title).toBe('订单配送时间')
    expect(session.messages).toHaveLength(6)
  })

  it('模型选择变化后不会把上一轮请求交给新提供商', async () => {
    await setup()
    api.run.mockImplementationOnce(async () => {
      api.selected.mockReturnValue({ id: 'other' })
      return { text: '回复', aborted: false }
    })
    await finish('帮我分析材料')
    expect(store.activeChat.value?.title).toBe('分析材料')
    expect(api.title).not.toHaveBeenCalled()
  })

  it('重载只在本地整理旧首句，不重新请求模型或重写自定义标题', async () => {
    api.selected.mockReturnValue({ id: 'agent' })
    const content = '帮我看下英语的 Unit 6 听力作业，先别交，等我检查'
    const messages = [{ role: 'user', content, id: 'm', status: 'done', steps: [] }]
    hydration.resolve([{ id: 'old', title: content.slice(0, 24), messages },
      { id: 'cli', title: content.slice(0, 40), messages },
      { id: 'custom', title: content, titleSource: 'custom', messages },
      { id: 'model', title: '之前的标题', titleSource: 'model', messages }])
    await store.chatStoreReady
    expect(store.chatSessions.value.map(s => s.title)).toEqual(['英语 Unit 6 听力作业', '英语 Unit 6 听力作业', content, '之前的标题'])
    expect(api.title).not.toHaveBeenCalled()
    expect(api.write).not.toHaveBeenCalled()
  })
})

describe('first message preparation', () => {
  it('新用户未安装目标网站时只提示查找对应快捷入口，保留先别交的限制', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const goal = '帮我把在浙学的作业做一下，先别交，我看下'
    const pending = send(goal)
    await vi.advanceTimersByTimeAsync(0); await pending
    const turn = api.run.mock.calls[0][0]
    expect(turn.modelPrompt).toContain(goal)
    expect(turn.hasWebsiteEntry).toBeUndefined()
    const first = await turn.liveContext()
    expect(first).toContain('zjooc.cn')
    expect(first).toContain('browser_home_shortcuts(action=list)')
    expect(first).not.toContain('browser_site_zjooc__')
    const assistant = store.activeChat.value!.messages.find(m => m.id === turn.assistantId)!
    assistant.steps = [{ name: 'browser_home_shortcuts', kind: 'tool', status: 'done', result: '{}' } as any]
    expect(await turn.liveContext()).not.toContain('目标站点是 zjooc.cn')
  })

  it('聊天中重复输入其他网站的已知密码时，不把该站引用送给模型', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const { rememberRedaction, UNBOUND_SITE_CREDENTIAL } = await import('../../src/services/security/secretRedaction')
    rememberRedaction('known-password-in-new-chat', '{{secret:site/chaoxing/password}}')
    const pending = send('在浙学的密码是 known-password-in-new-chat')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.redact).toHaveBeenCalledWith(expect.stringContaining(UNBOUND_SITE_CREDENTIAL), { unboundSiteCredentials: true })
    expect(api.run.mock.calls[0][0].modelPrompt).toContain(UNBOUND_SITE_CREDENTIAL)
    expect(JSON.stringify(api.run.mock.calls)).not.toContain('chaoxing/password')
    expect(JSON.stringify(api.run.mock.calls)).not.toContain('known-password-in-new-chat')
    expect(store.activeChat.value?.messages[0].content).toContain(UNBOUND_SITE_CREDENTIAL)
  })

  it('首页文件导入无需预选文件夹，交由 Agent 根据本地目录归类', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const { startFileImportChat } = await import('../../src/services/agent/chatStarters')
    const pending = startFileImportChat({ filePath: '/tmp/学习强国初赛题库.docx' })
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(store.activeChat.value?.attachments).toEqual([
      expect.objectContaining({ kind: 'file', fileName: '学习强国初赛题库.docx', folderId: undefined }),
    ])
    expect(api.run).toHaveBeenCalledWith(expect.objectContaining({
      modelPrompt: expect.stringContaining('导入本地题库'),
    }))
    expect(api.context).toHaveBeenCalledWith(expect.stringContaining('自行选择合适的位置创建文件夹'), expect.anything())
  })

  it('prefills a graph request for the selected subject without creating or sending a chat', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const { draftStudyGraphChat } = await import('../../src/services/agent/chatStarters')
    const navigate = vi.fn()
    const prefill = vi.fn()
    window.addEventListener('navigate-tab', navigate)
    window.addEventListener('prefill-agent-composer', prefill)
    try {
      draftStudyGraphChat({ subjectId: 7, subjectName: '劳动经济学' })
      expect(navigate.mock.calls[0][0].detail).toBe('agent')
      expect(prefill.mock.calls[0][0].detail).toBe('请绘制或完善「劳动经济学」的知识图谱。')
      expect(store.newChatSelected.value).toBe(true)
      expect(store.activeChat.value).toMatchObject({ studySubjectId: 7, messages: [] })
      expect(store.chatSessions.value).toHaveLength(0)
      expect(api.run).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('navigate-tab', navigate)
      window.removeEventListener('prefill-agent-composer', prefill)
    }
    const pending = send('请只补充劳动需求这一章。')
    await vi.advanceTimersByTimeAsync(0)
    await pending
    expect(api.run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      streamSubjectId: 7, modelPrompt: expect.stringContaining('请只补充劳动需求这一章。'),
    }))
  })

  it('passes an attached image into the Agent model input', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const imageUrl = 'data:image/png;base64,aW1hZ2U='
    const pending = send('请看我附上的图片。', [{
      kind: 'image', filePath: 'image:test', fileName: '截图.png', imageUrl,
    }])
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.run.mock.calls[0][0].userContent).toEqual([
      { type: 'image_url', image_url: { url: imageUrl, detail: 'high' } },
      { type: 'text', text: expect.stringContaining('请看我附上的图片。') },
    ])
  })

  it('引用原文和正文分开保留，发给模型和回放的内容一致且包含全部段落', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const quotes = ['第一段\n\n第二段', '另一处原文']
    const pending = send('帮我对比', undefined, { quotes })
    await vi.advanceTimersByTimeAsync(0); await pending
    const modelContent = '> 第一段\n> \n> 第二段\n\n> 另一处原文\n\n帮我对比'
    const message = store.activeChat.value!.messages[0]
    expect(message).toMatchObject({ quotes, content: '帮我对比', modelContent })
    expect(api.run.mock.calls[0][0].modelPrompt).toBe(`【消息ID：${message.id}】\n${modelContent}`)
  })

  it('只发文字引用时保留引用并脱敏，标题不会带上引用符号', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const { rememberRedaction, UNBOUND_SITE_CREDENTIAL } = await import('../../src/services/security/secretRedaction')
    rememberRedaction('known-quote-value', '{{secret:site/example/password}}')
    const pending = send('', undefined, { quotes: ['案例分析。known-quote-value', '原文中的隐藏值'] })
    expect(JSON.stringify(store.activeChat.value!.messages[0])).not.toContain('known-quote-value')
    api.redact.mockImplementation(async data => JSON.parse(JSON.stringify(data).replace('隐藏值', '已脱敏')))
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.redact).toHaveBeenCalledWith({
      content: '', quotes: [{ text: '案例分析。' + UNBOUND_SITE_CREDENTIAL }, { text: '原文中的隐藏值' }],
    }, { unboundSiteCredentials: true })
    expect(store.activeChat.value!.title).toBe('案例分析')
    const message = store.activeChat.value!.messages[0]
    expect(message.content).toBe('')
    expect(message.quotes).toEqual(['案例分析。' + UNBOUND_SITE_CREDENTIAL, '原文中的已脱敏'])
    expect(message.modelContent).toContain('> 原文中的已脱敏')
    expect(api.run.mock.calls[0][0].modelPrompt).not.toContain('隐藏值')
  })

  it('sends an option quote by itself with its question and preserves the card target', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const quote = {
      messageId: 'quiz-message', stepId: 'quiz-step', uid: 'q-1',
      question: '哪一项正确？', key: 'B', text: '选项正文',
    }
    const pending = send('', undefined, { quizOptionQuotes: [quote] })
    expect(store.activeChat.value?.messages[0]).toMatchObject({ content: '', quizOptionQuotes: [quote] })
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(api.run.mock.calls[0][0].modelPrompt).toContain('引用题目：哪一项正确？\n选项 B：选项正文')
    expect(store.activeChat.value?.messages[0].modelContent).toContain('选项 B：选项正文')
  })

  it('keeps the blank chat selected across hydration and saves it only after the first message', async () => {
    store.selectChat(null)
    const draftId = store.activeChatId.value
    hydration.resolve([{ id: 'older', title: '旧对话', messages: [] }])
    await store.chatStoreReady
    store.setChatStudySubject(7)
    await send('   ')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.newChatSelected.value).toBe(true)
    expect(store.chatSessions.value.map(session => session.id)).toEqual(['older'])
    expect(api.write).not.toHaveBeenCalled()

    store.selectChat('older')
    expect(store.newChatSelected.value).toBe(false)
    store.selectChat(null)
    expect(store.activeChatId.value).toBe(draftId)
    const pending = send('第一条消息')
    expect(store.newChatSelected.value).toBe(false)
    expect(store.activeChat.value).toMatchObject({ id: draftId, title: '第一条消息', studySubjectId: 7 })
    expect(store.chatSessions.value.map(session => session.id)).toEqual([draftId, 'older'])
    expect(store.liveSession('older')?.messages).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    await pending
  })

  it('定期保存仍在运行的对话和工具记录，避免长任务中断后丢失整轮', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const model = deferred<any>()
    api.run.mockReturnValue(model.promise)
    const pending = send('继续课程')
    await vi.advanceTimersByTimeAsync(0)
    const session = store.activeChat.value!
    const reply = session.messages[1]
    store.patchMessage(session.id, reply.id, { content: '视频播放中' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.write).toHaveBeenCalledWith('agent_chats', expect.arrayContaining([
      expect.objectContaining({ messages: expect.arrayContaining([
        expect.objectContaining({ status: 'streaming', content: '视频播放中' }),
      ]) }),
    ]), { ackOnly: true })
    model.resolve({ text: '完成', aborted: false }); await pending
  })
  it('distinguishes user browser takeover from normal generation completion', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const model = deferred<any>()
    api.run.mockReturnValue(model.promise)
    const pending = send('监控视频')
    await vi.advanceTimersByTimeAsync(0)
    const id = store.activeId.value!
    const { browserControlState } = await import('../../src/services/browser/control')
    browserControlState[id] = { sessionId: id, owner: 'user', epoch: 1, revision: 1 }
    expect(store.activeChat.value?.messages[1]).toMatchObject({ status: 'stopped', stopReason: 'browser-takeover' })
    model.resolve({ text: '', aborted: true }); await pending
    expect(store.activeChat.value?.messages[1].stopReason).toBe('browser-takeover')
  })
  it('shows the message immediately and keeps the active streaming turn when old history finishes loading', async () => {
    const model = deferred<any>()
    api.run.mockReturnValue(model.promise)
    const pending = send('第一条问题')
    const current = store.activeChat.value!
    expect(current.messages.map(message => message.role)).toEqual(['user', 'assistant'])
    expect(current.messages[0].content).toBe('第一条问题')
    expect(current.messages[1]).toMatchObject({ status: 'streaming', waiting: true })
    expect(api.redact).not.toHaveBeenCalled()
    expect(api.subjects).not.toHaveBeenCalled()
    expect(api.run).not.toHaveBeenCalled()
    hydration.resolve([{ id: 'older', title: '旧对话', messages: [{ id: 'old-reply', status: 'streaming', steps: [] }] }])
    await vi.advanceTimersByTimeAsync(0)
    expect(store.activeId.value).toBe(current.id)
    expect(store.liveSession(current.id)?.messages[1].status).toBe('streaming')
    expect(store.liveSession('older')?.messages[0].status).toBe('failed')
    expect(api.run).toHaveBeenCalledOnce()
    model.resolve({ text: '回复', aborted: false })
    await pending
  })

  it('can stop during history loading without ever starting redaction, database queries or the model', async () => {
    const pending = send('先显示这条消息')
    store.stopChat()
    await vi.advanceTimersByTimeAsync(0)
    await pending
    expect(store.activeChat.value?.messages[1].status).toBe('stopped')
    expect(api.redact).not.toHaveBeenCalled()
    expect(api.subjects).not.toHaveBeenCalled()
    expect(api.run).not.toHaveBeenCalled()
    hydration.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.run).not.toHaveBeenCalled()
  })

  it('waits for native redaction, rejects duplicate sends, and ignores a late subject match after stopping', async () => {
    hydration.resolve(null); await store.chatStoreReady
    const redaction = deferred<string>(), subjects = deferred<any[]>()
    api.redact.mockReturnValue(redaction.promise)
    api.subjects.mockReturnValue(subjects.promise)
    const pending = send('测试科目 synthetic-private')
    await send('重复点击发送')
    expect(store.activeChat.value?.messages).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.run).not.toHaveBeenCalled()
    expect(api.subjects).not.toHaveBeenCalled()
    redaction.resolve('测试科目 {{secret:site/example/password}}')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.activeChat.value?.messages[0].content).not.toContain('synthetic-private')
    store.stopChat(); await pending
    subjects.resolve([{ id: 7, name: '测试科目' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(store.activeChat.value?.studySubjectId).toBeUndefined()
    expect(api.run).not.toHaveBeenCalled()
  })

  it('passes only redacted text to the model and retains automatic subject selection', async () => {
    hydration.resolve(null); await store.chatStoreReady
    api.redact.mockResolvedValue('测试科目 {{secret:site/example/password}}')
    api.subjects.mockResolvedValue([{ id: 7, name: '测试科目' }])
    const pending = send('测试科目 synthetic-private')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(store.activeChat.value?.studySubjectId).toBe(7)
    expect(api.run.mock.calls[0][0]).toMatchObject({ streamSubjectId: 7 })
    expect(api.run.mock.calls[0][0].modelPrompt).toContain('{{secret:site/example/password}}')
    expect(api.run.mock.calls[0][0].modelPrompt).not.toContain('synthetic-private')
  })

  it('shows initialization failures in the chat and never bypasses failed native redaction', async () => {
    hydration.resolve(null); await store.chatStoreReady
    api.redact.mockRejectedValue(new Error('安全存储暂不可用'))
    const pending = send('问题')
    await vi.advanceTimersByTimeAsync(0); await pending
    expect(store.activeChat.value?.messages[1]).toMatchObject({ status: 'failed', error: '安全存储暂不可用' })
    expect(api.subjects).not.toHaveBeenCalled()
    expect(api.run).not.toHaveBeenCalled()
  })
})

it('rehydrates an interrupted video checkpoint without restarting timers, and restores its original goal on explicit continuation', async () => {
  const run = { version: 1, id: 'old-run', goalMessageId: 'goal', status: 'waiting_video', updatedAt: 1, needsObservation: false, operations: [], trace: [], sequence: 0, usage: { requests: 2, inputTokens: 100, outputTokens: 10, tools: 2, failures: 0 } }
  hydration.resolve([{ id: 'old', title: 'old', createdAt: 1, updatedAt: 1, messages: [
    { id: 'goal', role: 'user', status: 'done', content: '完成第一至第三章，包括测验', steps: [] },
    { id: 'answer', role: 'assistant', status: 'streaming', awaitingVideo: true, waiting: true, content: '等待视频', steps: [], run },
  ] }])
  await store.chatStoreReady
  const previous = store.liveSession('old')!.messages[1]
  expect(previous).toMatchObject({ status: 'failed', awaitingVideo: false, waiting: false, run: { status: 'interrupted', needsObservation: true } })
  const pending = send('继续', undefined, { sessionId: 'old' })
  await vi.advanceTimersByTimeAsync(0); await pending
  expect(api.run).toHaveBeenCalledOnce()
  const args = api.run.mock.calls[0][0]
  expect(args.systemPrompt).toContain('完成第一至第三章，包括测验')
  expect(args.systemPrompt).toContain('不能复用旧 ref')
})

it('does not resurrect an older failed task when the latest run has already completed', async () => {
  const base = { version: 1, updatedAt: 1, needsObservation: false, operations: [], trace: [], sequence: 0, usage: { requests: 0, inputTokens: 0, outputTokens: 0, tools: 0, failures: 0 } }
  hydration.resolve([{ id: 'old', title: 'old', createdAt: 1, updatedAt: 1, messages: [
    { id: 'failed', role: 'assistant', status: 'failed', content: 'failed', steps: [], run: { ...base, id: 'failed-run', status: 'failed' } },
    { id: 'done', role: 'assistant', status: 'done', content: 'done', steps: [], run: { ...base, id: 'completed-run', status: 'completed' } },
  ] }])
  await store.chatStoreReady
  const pending = send('继续', undefined, { sessionId: 'old' })
  await vi.advanceTimersByTimeAsync(0); await pending
  expect(api.run.mock.calls[0][0].systemPrompt).not.toContain('任务恢复检查点')
})

it('短句导入仍携带当前对话已有附件引用，不要求用户再次提供文件',async()=>{
  hydration.resolve(null);await store.chatStoreReady
  const attachment={kind:'file' as const,fileName:'题库.docx',filePath:'/tmp/题库.docx'}
  const session=store.createChat({attachments:[attachment]})
  const pending=send('导入下',undefined,{sessionId:session.id})
  await vi.advanceTimersByTimeAsync(0);await pending
  // 真实上下文构建将既有附件继续交给 modelUserContent；不依赖历史消息是否被压缩。
  expect(api.context).toHaveBeenCalledWith('导入下',expect.arrayContaining([expect.objectContaining({filePath:'/tmp/题库.docx'})]))
})

describe('运行中的补充和排队', () => {
  beforeEach(async () => {
    hydration.resolve(null); await store.chatStoreReady
  })
  function finish(status: 'completed' | 'blocked' = 'completed') {
    return async (input:any) => {
      const run = store.liveSession(input.sessionId)!.messages.find(row => row.id === input.assistantId)!.run!
      run.status = status
      return { text: '回复', aborted: false, taskOutcome: status }
    }
  }
  it('补充优先，先中断并等旧操作退出，再沿用原目标，排队内容最后发', async () => {
    const old = deferred<any>()
    api.run.mockImplementationOnce(() => old.promise).mockImplementation(finish())
    const first = send('整理第一份')
    await vi.advanceTimersByTimeAsync(0)
    const id = store.activeId.value!
    const goal = store.liveSession(id)!.messages[0].id
    await send('然后再整理第二份', undefined, { whileBusy: 'queue' })
    expect(store.liveSession(id)!.messages).toHaveLength(2)
    await send('先核对数量', undefined, { whileBusy: 'steer' })
    expect(api.run.mock.calls[0][0].abort.signal.aborted).toBe(true)
    expect(api.run).toHaveBeenCalledOnce()
    store.createChat()
    old.resolve({ aborted: true, text: '' }); await first
    await vi.advanceTimersByTimeAsync(20)
    const messages = store.liveSession(id)!.messages
    expect(messages.filter(m => m.role === 'user').map(m => m.content)).toEqual(['整理第一份','先核对数量','然后再整理第二份'])
    expect(messages[1].stopReason).toBe('steer')
    expect(messages[3].run?.goalMessageId).toBe(goal)
    expect(messages[5].run?.goalMessageId).not.toBe(goal)
    expect(store.activeChat.value!.messages).toHaveLength(0)
  })
  it('排队时同时保留文字和题目选项引用，切换会话后仍发回原会话', async () => {
    api.run.mockImplementation(finish())
    const first = send('先处理当前任务')
    const id = store.activeId.value!
    const option = { messageId: 'q', stepId: 's', uid: '1', question: '题干', key: 'B', text: '选项内容' }
    const quotes = [option, '原文\n第二行']
    await send('这两处有关系吗', undefined, { whileBusy: 'queue', quotes })
    quotes.length = 0
    store.createChat()
    await vi.advanceTimersByTimeAsync(20); await first
    expect(store.activeChat.value!.messages).toHaveLength(0)
    expect(store.liveSession(id)!.messages[2]).toMatchObject({
      content: '这两处有关系吗', quotes: [option, '原文\n第二行'],
      modelContent: '引用题目：题干\n选项 B：选项内容\n\n> 原文\n> 第二行\n\n这两处有关系吗',
    })
  })
  it('受阻后暂停，支持取消指定消息和手动继续发送', async () => {
    api.run.mockImplementationOnce(finish('blocked')).mockImplementation(finish())
    const pending = send('第一件')
    const { pendingTurns, cancelQueuedTurn, queuePaused } = await import('../../src/services/agent/turnInbox')
    const { resumeQueuedTurn } = await import('../../src/services/agent/chatLoop')
    const id = store.activeId.value!
    await send('第二件', undefined, { whileBusy:'queue' })
    await send('第三件', undefined, { whileBusy:'queue' })
    cancelQueuedTurn(id, pendingTurns(id)[0].id)
    await vi.advanceTimersByTimeAsync(5); await pending
    expect(queuePaused(id)).toBe(true)
    expect(api.run).toHaveBeenCalledOnce()
    const resume = resumeQueuedTurn(id)
    await vi.advanceTimersByTimeAsync(5); await resume
    expect(store.activeChat.value!.messages[2].content).toBe('第三件')
    expect(pendingTurns(id)).toHaveLength(0)
  })
  it('明确停止后不发送后续任务', async () => {
    const current = send('第一件')
    await send('第二件', undefined, { whileBusy: 'queue' })
    store.stopChat()
    await vi.advanceTimersByTimeAsync(5); await current
    expect(api.run).not.toHaveBeenCalled()
    const { pendingTurns } = await import('../../src/services/agent/turnInbox')
    expect(pendingTurns(store.activeId.value)).toEqual([])
  })
})
