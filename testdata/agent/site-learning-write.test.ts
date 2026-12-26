// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ steps: [] as any[], read: vi.fn(), write: vi.fn(), saveFile: vi.fn(), approve: vi.fn(), policy: 'ask' }))
vi.mock('../../src/services/agent/websiteRepositoryOpen', async original => ({
  ...await original<typeof import('../../src/services/agent/websiteRepositoryOpen')>(), findOpenWebsite: async () => undefined,
}))
// These tool scenarios run after the user has installed the ZJOOC repository.
vi.mock('../../src/services/agent/websiteRepository', async original => {
  const repo = await original<typeof import('../../src/services/agent/websiteRepository')>()
  return {
    ...repo,
    hasWebsiteRepository: (host: string) => host === 'zjooc.cn' || repo.hasWebsiteRepository(host),
    installedExperienceHost: (host: string) => host === 'zjooc.cn' ? host : repo.installedExperienceHost(host),
  }
})
vi.mock('../../src/services/agent/browserTools', () => ({ executeBrowserTool: vi.fn() }))
vi.mock('../../src/services/agent/chatStore', () => ({ liveSession: () => ({ messages: [{ id: 'answer', steps: api.steps }] }) }))
vi.mock('../../src/services/browser/appBrowser', () => ({
  peekAppBrowserUrl: () => 'https://www.zjooc.cn/work',
  getBrowserState: async () => ({ url: 'https://www.zjooc.cn/work' }),
}))
vi.mock('../../src/services/agent/agentSkills', () => ({
  isSkillEditable: (id: string) => ['site-learn', 'chaoxing'].includes(id),
  skillFileWriteError: (_id: string, path: string) => path.includes('fixtures/') ? '网站不保存测试页面，请在真实网页验证' : null,
  placeSiteLearnPath: (path: string) => ({ path }), readAgentSkillFileContent: api.read, writeAgentSkillFileContent: api.write,
  saveSkillFileContent: api.saveFile,
  listSkillFiles: async () => ['SKILL.md', 'references/login.md'], skillSurfaceFiles: (files: string[]) => files,
}))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ writeSkills: api.policy }) }))
vi.mock('../../src/services/agent/agentApproval', () => ({ requestAgentApproval: api.approve }))
vi.mock('../../src/services/agent/finishGate', () => ({ collectFinishEvidence: vi.fn(), judgeFinish: vi.fn() }))
vi.mock('../../src/services/agent/toolHandlers/campus', () => ({ campusToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/folder', () => ({ folderToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/quiz', () => ({ quizToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/study', () => ({ studyToolHandlers: {} }))
vi.mock('../../src/services/agent/toolHandlers/search', () => ({ searchToolHandlers: {} }))
import { executeChatTool } from '../../src/services/agent/executeChatTool'
import { collectFinishEvidence, judgeFinish } from '../../src/services/agent/finishGate'
const path = 'sites/zjooc.cn/SKILL.md'
const run = async (content: string) => JSON.parse(await executeChatTool({
  call: { id: 'write', name: 'write_agent_skill_file', arguments: JSON.stringify({ skill_id: 'site-learn', path, content, base_version: 'revision:1' }) },
  ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
}))
describe('站点 Skill 写入的真实工具入口', () => {
  beforeEach(() => {
    vi.clearAllMocks(); api.policy = 'ask'
    api.steps = [{ id: 'read', name: 'read_agent_skill_file', status: 'done', arguments: JSON.stringify({ skill_id: 'site-learn', path }), result: JSON.stringify({ content: '# 原有步骤' }) }]
    api.read.mockResolvedValue({ content: '# 在线步骤\n\n## 本地补充经验\n\n# 原有步骤', local_experience: '# 原有步骤', repository_version: 'revision:1' })
    api.write.mockResolvedValue({ ok: true })
    api.approve.mockResolvedValue(true)
  })
  it('缺 path 时只返回索引，既不读取文件正文也不产生写入授权', async () => {
    const result = JSON.parse(await executeChatTool({
      call: { id: 'index', name: 'read_agent_skill_file', arguments: JSON.stringify({ skill_id: 'chaoxing' }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => '', abort: new AbortController().signal } as any,
    }))
    expect(result).toMatchObject({ ok: true, files: ['SKILL.md', 'references/login.md'] })
    expect(result).not.toHaveProperty('content')
    expect(result).not.toHaveProperty('write_scope')
    expect(api.read).not.toHaveBeenCalled()
  })
  it('首次访问的经验文件缺失是成功查询，随后创建并一次收尾；旧工具别名也保留有效证据', async () => {
    const host = 'menhu.haou.edu.cn'
    const target = `sites/${host}/SKILL.md`
    api.steps = ['browser_navigate', 'browser_click'].map((name, i) => ({
      id: `action-${i}`, name, status: 'done', result: '{"ok":true}',
    }))
    api.read.mockResolvedValue(null)
    vi.mocked(collectFinishEvidence).mockResolvedValue({ url: 'https://authserver.open.ha.cn/authserver/login' })
    vi.mocked(judgeFinish).mockReturnValue({ ok: true, status: 'done', summary: '登录成功' })
    const call = async (name: string, args: object) => {
      const result = await executeChatTool({
        call: { id: name, name, arguments: JSON.stringify(args) },
        ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
      })
      const parsed = JSON.parse(result)
      api.steps.push({ id: name, name, arguments: JSON.stringify(args), result, status: parsed.error || parsed.ok === false ? 'failed' : 'done' })
      return parsed
    }
    expect(await call('browser_read_agent_skill_file', { skill_id: 'chaoxing', path: 'sites/authserver.open.ha.cn/SKILL.md' }))
      .toMatchObject({ ok: true, exists: false, id: 'site-learn', path: target, content: '', hint: expect.stringContaining('用户要求记录') })
    expect(await call('browser_write_agent_skill_file', { skill_id: 'chaoxing', path: 'sites/authserver.open.ha.cn/SKILL.md', content: '# Verified portal login' }))
      .toMatchObject({ ok: true, id: 'site-learn', path: target })
    expect(await call('browser_finish', { status: 'done', summary: '登录成功', learning: { decision: 'updated', reason: '记录验证过的登录方法' } }))
      .toMatchObject({ ok: true, finished: true, learning: { decision: 'updated', path: target } })
    expect(api.write).toHaveBeenCalledWith('site-learn', target, '# Verified portal login')
    expect(api.approve).toHaveBeenCalledOnce()
  })
  it('真正读取失败不会被误报成首次创建，也不能作为写入原文证据', async () => {
    api.read.mockRejectedValueOnce(new Error('permission denied'))
    const result = JSON.parse(await executeChatTool({
      call: { id: 'read', name: 'read_agent_skill_file', arguments: JSON.stringify({ skill_id: 'site-learn', path }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }))
    expect(result).toMatchObject({ ok: false, id: 'site-learn', path })
    expect(result.error).toContain('permission denied')
    expect(result.exists).toBeUndefined()
    api.steps.push({ id: 'failed-read', name: 'read_agent_skill_file', status: 'failed', result: JSON.stringify(result) })
    expect(await run('replacement')).toHaveProperty('error')
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.write).not.toHaveBeenCalled()
  })
  it('未读原文不能直接覆盖文件，也不会申请写入授权', async () => {
    api.steps = []
    expect(await run('新内容')).toHaveProperty('error')
    expect(api.write).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })
  it('学习通的站点别名统一到仓库文件，保存本地笔记必须携带读取版本', async () => {
    const args = { skill_id: 'site-learn', path: 'sites/chaoxing.com/SKILL.md', content: '# 原有步骤\n\n## 新经验' }
    api.steps = [{ id: 'repo-read', name: 'read_agent_skill_file', status: 'done',
      arguments: JSON.stringify({ skill_id: 'site-learn', path: args.path }),
      result: JSON.stringify({ id: 'chaoxing', path: 'SKILL.md', content: '# 在线步骤', local_experience: '# 原有步骤', repository_version: 'revision:1' }) }]
    const write = async (extra = {}) => JSON.parse(await executeChatTool({
      call: { id: 'repo-write', name: 'write_agent_skill_file', arguments: JSON.stringify({ ...args, ...extra }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }))
    expect(await write()).toMatchObject({ ok: false, id: 'chaoxing', path: 'SKILL.md', error: expect.stringContaining('base_version') })
    expect(api.write).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
    expect(await write({ base_version: 'revision:1' })).toMatchObject({ ok: true, id: 'chaoxing', path: 'SKILL.md' })
    expect(api.write).toHaveBeenCalledWith('chaoxing', 'SKILL.md', args.content, 'revision:1')
  })
  it('只读内置 Skill 在授权前被拒绝', async () => {
    const result = JSON.parse(await executeChatTool({
      call: { id: 'write', name: 'write_agent_skill_file', arguments: JSON.stringify({ skill_id: 'campus-bank', path: 'SKILL.md', content: 'replacement' }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => null, abort: new AbortController().signal } as any,
    }))
    expect(result.error).toContain('只读')
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.write).not.toHaveBeenCalled()
  })
  it('写测试网页在申请授权之前被拒绝', async () => {
    const result = JSON.parse(await executeChatTool({
      call: { id: 'write', name: 'write_agent_skill_file', arguments: JSON.stringify({ skill_id: 'site-learn', path: 'sites/zjooc.cn/fixtures/page.html', content: '<html />' }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }))
    expect(result.error).toContain('真实网页验证')
    expect(api.approve).not.toHaveBeenCalled()
    expect(api.write).not.toHaveBeenCalled()
  })
  it('相同正文跳过写入和授权，返回 unchanged', async () => {
    expect(await run('# 原有步骤\n')).toMatchObject({ ok: true, unchanged: true, path })
    expect(api.write).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })
  it('在线图谱可读，但拒绝改节点或换主机，自建图谱可以保存', async () => {
    const call = async (args: object) => JSON.parse(await executeChatTool({
      call: { id: 'graph', name: 'browser_site_graph', arguments: JSON.stringify(args) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }))
    const original = await call({ action: 'get', siteId: 'chaoxing' })
    expect(original).toMatchObject({ ok: true, site: { id: 'chaoxing', editable: false } })
    expect(await call({ action: 'upsert_node', siteId: 'chaoxing', id: 'new' })).toMatchObject({ ok: false, error: expect.stringContaining('只读') })
    expect(await call({ action: 'upsert_site', siteId: 'cloud-copy', host: 'zjooc.cn' })).toMatchObject({ ok: false, error: expect.stringContaining('只读') })
    expect(await call({ action: 'get', siteId: 'chaoxing' })).toEqual(original)
    expect(api.saveFile).not.toHaveBeenCalled()
    expect(await call({ action: 'upsert_site', host: 'custom.example.com' })).toMatchObject({ ok: true, saved: true })
    expect(await call({ action: 'upsert_node', siteId: 'custom.example.com', id: 'entry', patterns: ['course'] })).toMatchObject({ ok: true, saved: true })
    expect(api.saveFile).toHaveBeenLastCalledWith('site-learn', 'sites/custom.example.com/site-graph.json', expect.stringContaining('entry'), { agentWrite: true })
  })
  it('有增量时沿用已有授权流程并持久化完整正文', async () => {
    expect(await run('# 原有步骤\n\n## 新的分组方法')).toMatchObject({ ok: true, id: 'site-learn', path })
    expect(api.approve).toHaveBeenCalledOnce()
    expect(api.write).toHaveBeenCalledWith('site-learn', path, '# 原有步骤\n\n## 新的分组方法', 'revision:1')
  })
  it('即使误选学习通，外站登录经验也归档到主网站，并执行原文检查', async () => {
    const path = 'sites/menhu.haou.edu.cn/SKILL.md'
    const input = {
      call: { id: 'write', name: 'write_agent_skill_file', arguments: JSON.stringify({ skill_id: 'chaoxing', path: 'sites/authserver.open.ha.cn/SKILL.md', content: '已验证的登录步骤' }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }
    api.steps = []
    expect(JSON.parse(await executeChatTool(input)).error).toContain('读取本站原文')
    expect(api.approve).not.toHaveBeenCalled()
    api.steps = [{ id: 'read', name: 'read_agent_skill_file', status: 'done', arguments: JSON.stringify({ skill_id: 'site-learn', path }), result: JSON.stringify({ content: '# 原文', id: 'site-learn', path }) }]
    expect(JSON.parse(await executeChatTool(input))).toMatchObject({ ok: true, id: 'site-learn', path })
    expect(api.write).toHaveBeenCalledWith('site-learn', path, '已验证的登录步骤')
  })
  it('用户拒绝后保留可核对的路径证据，绝不落盘', async () => {
    api.approve.mockResolvedValue(false)
    expect(await run('新内容')).toMatchObject({ denied: true, id: 'site-learn', path })
    expect(api.write).not.toHaveBeenCalled()
  })
  it('先确认策略下，真实确认队列等到用户明确允许才写入本站经验', async () => {
    const approval = await vi.importActual<typeof import('../../src/services/agent/agentApproval')>('../../src/services/agent/agentApproval')
    api.approve.mockImplementationOnce(approval.requestAgentApproval)
    vi.useFakeTimers()
    try {
      const task = run('本次新增的经验')
      await vi.waitFor(() => expect(approval.pendingAgentApproval('chat')?.detail).toContain(path))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(api.write).not.toHaveBeenCalled()
      approval.resolveAgentApproval('chat', approval.pendingAgentApproval('chat')!.id, true)
      await expect(task).resolves.toMatchObject({ ok: true })
      expect(api.write).toHaveBeenCalledExactlyOnceWith('site-learn', path, '本次新增的经验', 'revision:1')
    } finally {
      approval.cancelApprovalsForSession('chat')
      vi.useRealTimers()
    }
  })
  it('真实 finish 入口无需学习声明或读取经验即可完成', async () => {
    vi.mocked(collectFinishEvidence).mockResolvedValue({ url: 'https://www.zjooc.cn/work' })
    vi.mocked(judgeFinish).mockReturnValue({ ok: true, status: 'done', summary: '任务已提交' })
    api.steps.push(...['browser_eval', 'browser_eval'].map((name, index) => ({
      id: `eval-${index}`, name, status: 'done', arguments: JSON.stringify({ script: `方法${index}` }), result: '{"ok":true}',
    })))
    const finish = async () => JSON.parse(await executeChatTool({
      call: { id: 'finish', name: 'browser_finish', arguments: JSON.stringify({ status: 'done', summary: '任务已提交' }) },
      ctx: { sessionId: 'chat', assistantId: 'answer', browserId: () => 'tab', abort: new AbortController().signal } as any,
    }))
    expect(await finish()).toMatchObject({ ok: true, finished: true })
    expect(api.write).not.toHaveBeenCalled()
    expect(api.approve).not.toHaveBeenCalled()
  })
})
