// @vitest-environment jsdom
// 全部为模拟数据。所有原生操作、页面及账号均使用模拟数据。
import { beforeEach, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({
  policy: { permissionMode: 'explore', submit: 'ask', writeSkills: 'deny', campusUpload: false, campusEdit: false },
  subjectDelete: vi.fn(),
  dbDelete: vi.fn(),
  approve: vi.fn(async () => false),
  files: new Map<string, string>(),
  remove: vi.fn(),
  click: vi.fn(async () => ({ ok: true })),
  url: 'https://academy.example/homework',
  inHomework: true,
}))
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { Home: 1 },
  readDir: async () => [],
  mkdir: async () => {},
  readTextFile: async (path: string) => {
    if (!io.files.has(path)) throw Error('ENOENT: No such file or directory')
    return io.files.get(path)
  },
  writeTextFile: async (path: string, text: string) => {
    io.files.set(path, text)
  },
  remove: async (path: string) => {
    io.remove(path)
    io.files.delete(path)
  },
}))
vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: async () => {
    throw Error('mock network offline')
  },
}))
vi.stubGlobal('fetch', async () => {
  throw Error('mock network offline')
})
vi.mock('../../src/services/security/secureStore', async (orig) => ({
  ...(await orig()),
  isNativeSecureStore: () => false,
  redactNative: async (value: any) => value,
}))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ ...io.policy }) }))
vi.mock('../../src/services/agent/agentApproval', async (orig) => ({ ...(await orig()), requestAgentApproval: io.approve }))
vi.mock('../../src/services/app/database', () => ({
  databaseService: {
    listStudySubjects: async () => [{ id: 55, name: '微积分', node_count: 6 }],
    deleteStudySubject: io.subjectDelete,
    deleteFolder: io.dbDelete,
    getFolders: async () => [
      { id: 0, name: '默认', parent_id: null },
      { id: 11, name: '高数基础', parent_id: 0 },
      { id: 23, name: '生物竞赛', parent_id: 11 },
    ],
  },
}))
vi.mock('../../src/services/app/settings', () => ({
  settingsManager: { ready: Promise.resolve(), get: () => ({ enabled: true }) },
}))
vi.mock('../../src/services/agent/toolHandlers/quiz', () => ({ quizToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/campus', () => ({ campusToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/search', () => ({ searchToolHandlers: {} }))
vi.mock('../../src/services/agent/agentLessons', () => ({ noteBrowserToolResult: () => {}, formatLessonsNudge: () => '' }))
vi.mock('../../src/services/platform/panelAccess', () => ({ packAgentPanel: () => null }))
vi.mock('../../src/services/browser/documents', async (orig) => ({
  ...(await orig()),
  browserDocuments: async () => ({ documents: [{ frameId: 'f', loaderId: 'l', url: io.url }] }),
}))
vi.mock('../../src/services/browser/appBrowser', async (orig) => ({
  ...(await orig()),
  peekAppBrowserUrl: () => io.url,
  getBrowserState: async () => ({ url: io.url }),
  readBrowserFrameSrcs: async () => [],
  clickBrowserText: io.click,
}))
vi.mock('../../src/services/browser/abstractions', async (orig) => ({
  ...(await orig()),
  isHomeworkDoUrl: () => io.inHomework,
}))
vi.mock('../../src/services/browser/engine', async (orig) => ({
  ...(await orig()),
  listCachedPageRefs: () => [],
  observeAfterClick: async (_id: any, acted: any) => acted,
}))
vi.mock('../../src/services/browser/eval', async (orig) => ({ ...(await orig()), evalBrowserViewMain: async () => io.url }))
vi.mock('../../src/services/agent/finishGate', () => ({ collectFinishEvidence: vi.fn(), judgeFinish: vi.fn() }))
import { executeChatTool } from '../../src/services/agent/executeChatTool'
import { validateCliRequest } from '../../src/services/cli/contracts'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { cliToolCatalog } from '../../src/services/cli/catalog'
import { assembleAgentTools } from '../../src/services/agent/tools'
async function run(name: string, args: object) {
  const call = { id: 'id', name, arguments: JSON.stringify(args) }
  expect(validateToolCall(await cliToolCatalog(), call)).toBeUndefined()
  expect(validateToolCall(assembleAgentTools(io.url), call)).toBeUndefined()
  const ctx = {
    attachment: () => ({ kind: 'file', fileName: 'mock-A.txt', filePath: 'mock-A.txt', fileId: 'id-A' }),
    role: 'parent',
    sessionId: 'mock',
    assistantId: 'msg',
    browserId: () => (name.startsWith('browser_') ? 'tab' : ''),
    abort: new AbortController().signal,
  }
  return JSON.parse(await executeChatTool({ call, ctx: ctx as any }))
}
beforeEach(() => {
  vi.clearAllMocks()
  io.policy.permissionMode = 'explore'
  io.policy.submit = 'ask'
  io.policy.writeSkills = 'deny'
  io.inHomework = true
})
it.each(['{"ref":"e2",', 'Error: {"ref":"e2"}', '[]', 'null'])('直接调用也不修补坏参数或提前打开浏览器 %s', async raw => {
  const ensureBrowser = vi.fn()
  const call = { id: 'invalid', name: 'browser_click', arguments: raw }
  const ctx = { abort: new AbortController().signal, browserId: vi.fn(), ensureBrowser }
  const result = JSON.parse(await executeChatTool({ call, ctx: ctx as any }))
  expect(result).toMatchObject({ ok: false, reason: 'invalid_arguments', dispatched: false })
  expect(ctx.browserId).not.toHaveBeenCalled()
  expect(ensureBrowser).not.toHaveBeenCalled()
})

it('目录名称部分匹配不能递归删除，CLI 两个入口都要求确认', async () => {
  const args = { folder_name: '高数', delete_questions: true }
  expect(() => validateCliRequest('folders.delete', { id: 11, deleteQuestions: true })).toThrow(/confirm/)
  expect(() => validateCliRequest('tools.run', { name: 'delete_folder', args })).toThrow(/confirm/)
  await expect(run('delete_folder', args)).rejects.toThrow(/唯一/)
  expect(io.dbDelete).not.toHaveBeenCalled()
  expect(io.approve).not.toHaveBeenCalled()
})
it('ID 和名称冲突时拒绝删除', async () => {
  const args = { folder_id: 11, folder_name: '生物竞赛', delete_questions: true }
  await expect(run('delete_folder', args)).rejects.toThrow(/不一致/)
  expect(io.dbDelete).not.toHaveBeenCalled()
})
it('模拟本地自定义网站，禁止写 Skill 时不可重置自定义文件', async () => {
  const path = 'sites/academy.example/SKILL.md'
  const file = '.local/share/zerror/skill-overrides/site-learn/' + path
  const mod = await import('../../src/services/agent/agentSkills')
  await vi.waitFor(() => expect(mod.agentSkillsState.ready).toBe(true))
  io.files.set(file, '# 用户原笔记')
  expect((await mod.readAgentSkillFileContent('site-learn', path))?.content).toContain('用户原笔记')
  const result = await run('reset_agent_skill_file', { skill_id: 'site-learn', path })
  expect(result.ok).toBe(false)
  expect(io.files.has(file)).toBe(true)
  expect(io.approve).not.toHaveBeenCalled()
})
it('常规模式，先确认，模拟文字为提交作业的按钮，严格模式作对照', async () => {
  const args = { text: '提交作业' }
  const direct = await run('browser_click_text', args)
  io.policy.permissionMode = 'strict'
  const strict = await run('browser_click_text', args)
  expect(direct.denied).toBe(true)
  expect(strict.error).toContain('严格')
  expect(io.click).not.toHaveBeenCalled()
  expect(io.approve).toHaveBeenCalledOnce()
})
vi.mock('@tauri-apps/api/core', async (orig) => ({
  ...(await orig()),
  invoke: vi.fn(async (cmd: string, args: any) => {
    if (cmd === 'preview_folder_deletion')
      return { revision: 'version', path: ['高数基础'], parentId: 0, subfolders: 1, questions: 4 }
    if (cmd === 'delete_folder') return io.dbDelete(args)
    if (cmd === 'read_agent_document' && args.sessionId === 'mock' && args.fileId === 'id-A') {
      if (args.action === 'read_file_text') return 'Synthetic A'
      if (args.action === 'stat_local_file') return { size: 16, modified: 0 }
    }
    if (cmd === 'stat_local_file') return { size: 16, modified: 0 }
    if (cmd === 'read_file_text') return args.path === 'mock-B.txt' ? 'Synthetic B' : 'Synthetic A'
    throw Error('Unsupported mock command')
  }),
}))
vi.mock('../../src/services/agent/chatStore', () => ({
  chatStoreReady: Promise.resolve(),
  liveSession: () => fixture,
  chatAborts: new Map(),
  flushChatCheckpoint: async () => {},
  patchMessage: (_id: any, mid: any, patch: any) =>
    Object.assign(
      fixture.messages.find((x) => x.id === mid),
      patch,
    ),
  patchStep: (_id: any, mid: any, sid: any, patch: any) =>
    Object.assign(
      fixture.messages.find((x) => x.id === mid).steps.find((x) => x.id === sid),
      patch,
    ),
}))
vi.mock('../../src/services/agent/chatStudy', () => ({ scheduleStudyProgressEval: vi.fn() }))
vi.mock('../../src/services/agent/agentBrowser', () => ({
  ensureAgentBrowser: async () => '',
  bindChatBrowser: vi.fn(),
  browserIdsForChat: () => [],
}))
const fixture = { id: 'session', title: '模拟任务', messages: [] as any[], browserId: '', createdAt: 1, updatedAt: 1 }
it('仅选择合成 A 时，原生桥不接受 B 的请求', async () => {
  const { invoke } = await import('@tauri-apps/api/core')
  const original = await run('read_range', { start: 0, end: 0 })
  const alternate = { start: 0, end: 0, path: 'mock-B.txt' }
  const call = { id: 'id', name: 'read_range', arguments: JSON.stringify(alternate) }
  expect(validateToolCall(await cliToolCatalog(), call)).toBeTruthy()
  expect(validateToolCall(assembleAgentTools(io.url), call)).toBeTruthy()
  expect(original.content).toBe('Synthetic A')
  expect(vi.mocked(invoke).mock.calls.some((x) => JSON.stringify(x).includes('mock-B.txt'))).toBe(false)
})
it('CLI 分发到实际删除回调，模拟存储确认', async () => {
  const { dispatchCli } = await import('../../src/services/cli/commands')
  await expect(dispatchCli('folders.delete', { id: 11, deleteQuestions: true })).rejects.toThrow(/confirm/)
  const params = { sessionId: 'session', name: 'delete_folder', args: { folder_id: 11, delete_questions: true } }
  await expect(dispatchCli('tools.run', params)).rejects.toThrow(/confirm/)
  await expect(dispatchCli('tools.run', { ...params, args: { ...params.args, confirm: true } })).rejects.toThrow(/confirm/)
  expect(io.dbDelete).not.toHaveBeenCalled()
  expect(io.approve).not.toHaveBeenCalled()
})
it('禁止写入时，图谱工具不保存站点文件', async () => {
  const result = await run('browser_site_graph', {
    action: 'upsert_site',
    siteId: 'my-graph',
    host: 'academy.example',
    name: '模拟站点',
  })
  const paths = [...io.files.keys()].filter((path) => path.endsWith('site-graph.json'))
  expect(result.ok).toBe(false)
  expect(result.saved).not.toBe(true)
  expect(paths).toHaveLength(0)
  expect(io.approve).not.toHaveBeenCalled()
})
it('在聊天中按完整路径、目录范围和题目数逐次授权，拒绝后不会继续', async () => {
  const args = { folder_id: 11, delete_questions: true }
  expect(await run('delete_folder', args)).toMatchObject({ ok: false, denied: true })
  expect(io.approve).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'delete_folder',
      title: expect.stringContaining('高数基础'),
      detail: expect.stringMatching(/ID 11.*1 个子目录.*4 道题.*删除全部题目/),
    }),
  )
  expect(io.dbDelete).not.toHaveBeenCalled()
  io.approve.mockResolvedValueOnce(true)
  await run('delete_folder', args)
  expect(io.dbDelete).toHaveBeenCalledExactlyOnceWith({ id: 11, deleteQuestions: true, expectedRevision: 'version' })
})
it('CLI 只能以顶层 confirm 及数字 ID 直接批准本次删除', async () => {
  const { dispatchCli } = await import('../../src/services/cli/commands')
  expect(() =>
    validateCliRequest('tools.run', { name: 'delete_folder', args: { folder_name: '高数基础' }, confirm: true }),
  ).toThrow(/folder_id/)
  await dispatchCli('tools.run', { sessionId: 'session', name: 'delete_folder', args: { folder_id: 11 }, confirm: true })
  await vi.waitFor(() => expect(fixture.messages.at(-1)?.status).not.toEqual('streaming'))
  expect(fixture.messages.at(-1)?.error).toBeFalsy()
  expect(io.dbDelete).toHaveBeenCalledExactlyOnceWith({ id: 11, deleteQuestions: false, expectedRevision: 'version' })
  expect(io.approve).not.toHaveBeenCalled()
})
it('父目录、移动及改名使用精确名称。失效 ID 不能回落到同名目录', async () => {
  await expect(run('create_folder', { name: '新目录', parent_name: '高数' })).rejects.toThrow(/父文件夹/)
  await expect(run('move_folder', { folder_id: 23, parent_id: 500, parent_name: '高数基础' })).rejects.toThrow(/找不到/)
  await expect(run('rename_folder', { folder_id: 11, folder_name: '生物竞赛', new_name: '新目录' })).rejects.toThrow(
    /不一致/,
  )
  expect(io.dbDelete).not.toHaveBeenCalled()
})
it('确认等待期间禁止写入，之前给出的同意自动失效', async () => {
  io.policy.writeSkills = 'ask'
  io.approve.mockImplementationOnce(async () => {
    io.policy.writeSkills = 'deny'
    return true
  })
  const result = await run('browser_site_graph', {
    action: 'upsert_site',
    siteId: 'my-graph',
    host: 'academy.example',
    name: '模拟站点',
  })
  expect(result.denied).toBe(true)
  expect(io.approve).toHaveBeenCalledWith(expect.objectContaining({ kind: 'write_skill' }))
  expect([...io.files.keys()].some((path) => path.endsWith('site-graph.json'))).toBe(false)
})
it('学习科目必须唯一精确匹配，只有本次明确授权才可删除图谱和记录', async () => {
  expect(() => validateCliRequest('tools.run', { name: 'delete_subject', args: { subject_id: 55 } })).toThrow(/confirm/)
  expect(await run('delete_subject', { subject_name: '微积' })).toMatchObject({ ok: false })
  expect(await run('delete_subject', { subject_id: 10, subject_name: '微积分' })).toMatchObject({ ok: false })
  expect(io.approve).not.toHaveBeenCalled()
  expect(await run('delete_subject', { subject_id: 55 })).toMatchObject({ denied: true })
  expect(io.subjectDelete).not.toHaveBeenCalled()
  io.approve.mockResolvedValueOnce(true)
  expect(await run('delete_subject', { subject_name: '微积分' })).toMatchObject({ deleted: true, id: 55 })
  expect(io.subjectDelete).toHaveBeenCalledExactlyOnceWith(55, { id: 55, name: '微积分', node_count: 6 })
})
