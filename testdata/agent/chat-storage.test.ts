// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentChatMessage, AgentChatSession } from '../../src/services/agent/chatTypes'
import { newRun, traceRun } from '../../src/services/agent/core/run'

const io = vi.hoisted(() => ({
  read: vi.fn(), write: vi.fn(), release: vi.fn(), checkpoints: vi.fn(), remove: vi.fn(),
}))
vi.mock('../../src/services/security/secureStore', () => ({ readSecureDocument: io.read, writeSecureDocument: io.write }))
vi.mock('../../src/services/agent/websiteRuntime/checkpoints', () => ({ websiteCheckpoints: { sessionIds: io.checkpoints, removeSession: io.remove } }))
vi.mock('../../src/services/agent/agentBrowser', () => ({ releaseChatBrowsers: io.release }))
vi.mock('../../src/services/browser/control', () => ({ browserControlState: {} }))
vi.mock('../../src/services/browser/appBrowser', () => ({ saveTemporaryBrowsers: vi.fn() }))
vi.mock('../../src/services/platform', () => ({ dropAllWatchQueues: vi.fn() }))
vi.mock('../../src/services/agent/debugLog', () => ({ writeBrowserTranscript: vi.fn() }))
vi.mock('../../src/services/agent/chatWatch', () => ({ stopWatchFor: vi.fn() }))
vi.mock('../../src/services/agent/agentWait', () => ({ wakeAgentWait: vi.fn() }))
vi.mock('../../src/services/agent/subagent/owner', () => ({ abortChildrenOf: vi.fn() }))
vi.mock('../../src/services/agent/toolShared', () => ({ clearListedQuestions: vi.fn() }))
vi.mock('../../src/services/agent/questionImport', () => ({ clearQuestionImportResults: vi.fn() }))
vi.mock('../../src/services/agent/browserTask', () => ({ clearBrowserTaskIntent: vi.fn() }))
vi.mock('../../src/services/agent/failGate', () => ({ clearFailGate: vi.fn() }))
vi.mock('../../src/services/agent/browserTodo', () => ({ clearTodoRounds: vi.fn() }))
vi.mock('../../src/services/agent/chatStudy', () => ({ clearStudyEvalCooldown: vi.fn() }))

const reply = (status: AgentChatMessage['status'] = 'done'): AgentChatMessage => ({
  id: 'reply', role: 'assistant', steps: [], status, content: '',
})
const picture = (imageUrl: string) => ({ kind: 'image' as const, fileName: 'test.png', filePath: 'image:test', imageUrl })
const load = async (rows: AgentChatSession[] = []) => {
  vi.resetModules()
  io.read.mockResolvedValue(rows)
  const store = await import('../../src/services/agent/chatStore')
  await store.chatStoreReady
  return store
}
const lastSnapshot = () => io.write.mock.calls.at(-1)![1] as AgentChatSession[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  io.write.mockResolvedValue(undefined)
  io.checkpoints.mockResolvedValue(new Set())
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('会话保留与运行检查点', () => {
  it('发现新的凭据后会再次脱敏历史回执中的嵌套 JSON，不复用上次未脱敏的行', async () => {
    const store = await load()
    const session = store.createChat()
    const content = JSON.stringify({ result: JSON.stringify({ text: 'example-sensitive-value' }) })
    session.messages.push({ ...reply(), content })
    await store.flushChatCheckpoint()
    expect(lastSnapshot()[0].messages[0].content).toBe(content)
    const { rememberRedaction } = await import('../../src/services/security/secretRedaction')
    rememberRedaction('example-sensitive-value', '{{secret:test/field}}')
    await store.flushChatCheckpoint()
    expect(lastSnapshot()[0].messages[0].content).toContain('{{secret:test/field}}')
    expect(JSON.stringify(lastSnapshot())).not.toContain('example-sensitive-value')
    expect(session.messages[0].content).toBe(content)
  })

  it('第 41 个会话不会停止或清理较早运行的任务，结束的历史按最后活动时间回收', async () => {
    const store = await load()
    const old = store.createChat({ browserId: 'active-tab' })
    old.messages.push(reply('streaming'))
    const abort = new AbortController()
    store.chatAborts.set(old.id, abort)
    const recent = store.createChat()
    const disposable = store.createChat()
    recent.updatedAt += 10
    for (let i = 0; i < 37; i++) store.createChat()
    store.selectChat(null)
    store.commitNewChatDraft()
    await store.flushChatCheckpoint()
    expect(store.sessions.value).toHaveLength(40)
    expect(store.liveSession(disposable.id)).toBeUndefined()
    expect(store.liveSession(recent.id)).toBeDefined()
    expect(store.liveSession(old.id)?.messages[0].status).toBe('streaming')
    expect(abort.signal.aborted).toBe(false)
    expect(io.remove).not.toHaveBeenCalled()
    expect(io.release).not.toHaveBeenCalled()
    const restored = await load(lastSnapshot())
    expect(restored.sessions.value).toHaveLength(40)
    expect(restored.liveSession(old.id)?.messages[0].status).toBe('failed')
  })

  it('所有会话仍待恢复时允许超过上限，重启后仍能找到旧任务和独立网站检查点', async () => {
    const store = await load()
    const first = store.createChat()
    first.messages.push(reply())
    io.checkpoints.mockResolvedValue(new Set([first.id]))
    const blocked = store.createChat()
    blocked.messages.push({ ...reply(), taskOutcome: 'blocked' })
    const pending = store.createChat()
    pending.messages.push({ ...reply('stopped'), run: { ...newRun('pending'), status: 'interrupted' } })
    for (let i = 0; i < 38; i++) store.createChat().messages.push(reply('failed'))
    await store.flushChatCheckpoint()
    expect(lastSnapshot()).toHaveLength(41)
    const restored = await load(lastSnapshot())
    expect(restored.liveSession(first.id)).toBeDefined()
    expect(restored.liveSession(blocked.id)).toBeDefined()
    expect(restored.liveSession(pending.id)).toBeDefined()
    io.checkpoints.mockRejectedValueOnce(new Error('locked'))
    await restored.flushChatCheckpoint()
    expect(lastSnapshot()).toHaveLength(41)
    io.checkpoints.mockResolvedValue(new Set())
    await restored.flushChatCheckpoint()
    expect(lastSnapshot()).toHaveLength(40)
    expect(restored.liveSession(first.id)).toBeUndefined()
  })

  it('按调用 ID 而非工具名展示不同的文件查询，同一调用的重复事件仍只保留一次', async () => {
    const store = await load()
    const session = store.createChat()
    session.messages.push(reply())
    for (const id of ['a', 'b', 'a']) {
      store.addStep(session.id, 'reply', { id, kind: 'tool', name: 'get_file_info', label: id,
        arguments: JSON.stringify({ path: id + '.csv' }), status: 'running', startedAt: Date.now() })
      store.patchStep(session.id, 'reply', id, { status: 'done', result: id })
    }
    expect(session.messages[0].steps.map(step => step.result)).toEqual(['a', 'b'])
  })
})

describe('加密图片附件与检查点', () => {
  it('响应式对话里原地更新的嵌套回执和新消息会进入下一份独立快照', async () => {
    const store = await load()
    const chat = store.createChat()
    chat.messages.push(reply())
    store.addStep(chat.id, 'reply', { id: 'lookup', kind: 'tool', name: 'catalog',
      label: '查目录', status: 'running', startedAt: 1 })
    await store.flushChatCheckpoint()
    const before = lastSnapshot()[0]
    const live = store.liveSession(chat.id)!
    live.messages[0].steps[0].result = '{"status":"listed"}'
    live.messages.push({ ...reply(), id: 'next' })
    await store.flushChatCheckpoint()
    expect(before.messages).toHaveLength(1)
    expect(before.messages[0].steps[0].result).toBeUndefined()
    expect(lastSnapshot()[0].messages).toHaveLength(2)
    expect(lastSnapshot()[0].messages[0].steps[0].result).toBe('{"status":"listed"}')
  })

  it('恢复已有 CLI 工作流时去掉重复诊断事件并保留独立工具回执', async () => {
    const first = newRun('first')
    first.status = 'completed'
    traceRun(first, 'tool', { tool: 'browser_get_page' }, 10)
    traceRun(first, 'observation', {}, 11)
    first.observation = { id: 'seen', browserId: 'tab', at: 11, sequence: first.sequence }
    const second = structuredClone(first)
    second.id = 'second'
    traceRun(second, 'tool', { tool: 'browser_click' }, 12)
    const old: AgentChatSession = { id: 'a', title: '旧 CLI 会话', createdAt: 1, updatedAt: 1, messages: [
      { ...reply(), id: 'first', kind: 'tool', run: first },
      { ...reply(), id: 'second', kind: 'tool', run: second,
        steps: [{ id: 'clicked', kind: 'tool', name: 'browser_click', label: '选择选项', result: '{"ok":true}', startedAt: 12, status: 'done' }] },
    ] }
    const store = await load([old])
    expect(store.liveSession('a')?.messages[0].run?.trace).toEqual(first.trace)
    expect(store.liveSession('a')?.messages[1].run?.trace).toEqual(second.trace.slice(-1))
    await store.flushChatCheckpoint()
    expect(lastSnapshot()[0].messages[1].run?.observation?.id).toBe('seen')
    expect(lastSnapshot()[0].messages[1].steps[0].result).toBe('{"ok":true}')
  })
  it('旧内联图片迁移一次，同图去重，其它会话写入仅携带引用，重启不重传', async () => {
    const image = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)
    const old: AgentChatSession = { id: 'a', title: '旧会话', createdAt: 1, updatedAt: 1,
      messages: [{ ...reply(), attachments: [picture(image), picture(image)] }] }
    const store = await load([old])
    const other = store.createChat()
    const first = store.flushChatCheckpoint()
    other.updatedAt++
    const second = store.flushChatCheckpoint()
    await Promise.all([first, second])
    const [, firstRows, options, images] = io.write.mock.calls[0]
    expect(options).toEqual({ ackOnly: true })
    expect(Object.values(images)).toHaveLength(1)
    expect(Object.values(images)[0] === image).toBe(true)
    expect(JSON.stringify(firstRows).length).toBeLessThan(2000)
    expect(JSON.stringify(io.write.mock.calls[1]).length).toBeLessThan(2000)
    expect(store.liveSession('a')?.messages[0].attachments?.[0].imageUrl === image).toBe(true)
    const hydrated = lastSnapshot()
    for (const item of hydrated.find(row => row.id === 'a')!.messages[0].attachments!) item.imageUrl = images[item.imageRef!.id]
    const restored = await load(hydrated)
    await restored.flushChatCheckpoint()
    expect(io.write.mock.calls.at(-1)).toHaveLength(3)
    expect(JSON.stringify(lastSnapshot()).length).toBeLessThan(2000)
  })

  it('持久化失败仍重传原图，删除再添加不能引用已回收的文件', async () => {
    const store = await load()
    const image = 'data:image/png;base64,YQ=='
    const chat = store.createChat({ attachments: [picture(image)] })
    io.write.mockRejectedValueOnce(new Error('storage locked'))
    await expect(store.flushChatCheckpoint()).rejects.toThrow('storage locked')
    await store.flushChatCheckpoint()
    const [, rows, , images] = io.write.mock.calls.at(-1)!
    const firstId = rows[0].attachments[0].imageRef.id
    expect(images[firstId]).toBe(image)
    store.removeChat(chat.id)
    await store.flushChatCheckpoint()
    expect(lastSnapshot()).toEqual([])
    store.createChat({ attachments: [picture(image)] })
    await store.flushChatCheckpoint()
    const [, nextRows, , nextImages] = io.write.mock.calls.at(-1)!
    const nextId = nextRows[0].attachments[0].imageRef.id
    expect(nextId).not.toBe(firstId)
    expect(nextImages[nextId]).toBe(image)
  })
})

it('移除会话后练习副本、标题和笔记一并清理，其他会话的题保留',async()=>{
  const store = await load()
  const quiz = await import('../../src/utils/question/quizPractice')
  const session = store.createChat()
  session.messages.push({...reply(),steps:[{id:'practice-a',kind:'tool',name:'present_quiz',status:'done',label:'练习',startedAt:1}]})
  const card = { uid:'q-7',question_id:7,question:'样例',options:'',answer:'A' }
  quiz.saveQuizCards('practice-a',[card])
  quiz.saveQuizCards('practice-b',[card])
  quiz.saveQuizTitle('practice-a','本轮练习')
  quiz.setQuizAnswer('practice-a','q-7',{selected:['B'],submitted:true,note:'笔记'})
  quiz.setQuizAnswer('reply-md','md-0-示例:A:B',{selected:['A'],submitted:true,note:'随文题'})
  store.removeChat(session.id)
  await store.flushChatCheckpoint()
  await vi.runAllTimersAsync()
  vi.resetModules()
  const fresh = await import('../../src/utils/question/quizPractice')
  expect(fresh.getQuizCards('practice-a')).toEqual([])
  expect(fresh.getQuizCards('practice-b')).toEqual([card])
  expect(fresh.getQuizTitle('practice-a','')).toBe('')
  expect(fresh.getQuizAnswer('practice-a','q-7')).toBeUndefined()
  expect(fresh.getQuizAnswer('reply-md','md-0-示例:A:B')).toBeUndefined()
  fresh.releaseQuizSteps(new Set(['practice-b']))
})
