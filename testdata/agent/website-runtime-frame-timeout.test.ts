import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
import { executeInstalledWebsiteTool } from '../../src/services/agent/websiteRuntime/installedTool'
import { runtimeBinding, runtimeFixture } from './fixtures/websiteRuntime'

const api = vi.hoisted(() => ({
  binding: vi.fn(), documents: vi.fn(), wait: vi.fn(), save: vi.fn(), remove: vi.fn(), active: vi.fn(),
}))
vi.mock('../../src/services/agent/websiteRepository', () => ({
  installedWebsiteRuntimeTool: api.binding, websiteRuntimeAuthorityActive: api.active, onWebsiteRepositoryChanged: () => () => {},
}))
vi.mock('../../src/services/browser/documents', async original => ({
  ...await original<typeof import('../../src/services/browser/documents')>(), browserDocuments: api.documents,
}))
vi.mock('../../src/services/browser/appBrowser', () => ({ onAppBrowserClosed: () => () => {} }))
vi.mock('../../src/services/agent/chatLogin', () => ({ requestChatLogin: vi.fn() }))
vi.mock('../../src/services/security/secureStore', () => ({ redactNative: async (value: unknown) => value }))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ permissionMode: 'default' }) }))
vi.mock('../../src/services/agent/websiteRuntime/services', () => ({ registerWebsiteServices: () => ({ dispose() {} }) }))
vi.mock('../../src/services/agent/websiteRuntime/pageEvents', () => ({ waitForWebsitePage: api.wait }))
vi.mock('../../src/services/agent/websiteRuntime/checkpoints', () => ({
  websiteCheckpoints: { list: async () => [], save: api.save, remove: api.remove },
}))

const timeout = '浏览器文档操作失败 [Page.getFrameTree: timeout]'
const document = { frameId: 'root', loaderId: 'one', url: 'https://academy.example/courses' }
const landed = { ...document, loaderId: 'two', url: 'https://academy.example/course' }
function setup(click = false, frames = false) {
  const action = click ? { op: 'document.click', args: { document, selector: '#course' } }
    : { op: 'document.navigate', args: { document, url: landed.url } }
  const runtime = runtimeFixture(`var ZErrorSitePackage = { *create() {
    yield {op:'workflow.checkpoint',args:{state:{phase:'verify'}}};
    yield ${JSON.stringify(action)};
    const page = yield ${JSON.stringify(frames ? { op: 'document.frames', args: { document: landed, selector: '#iframe' } } : { op: 'document.list', args: {} })};
    return {title:page.documents[0].loaderId};
  } };`)
  runtime.tools[0].commands = ['workflow.checkpoint', 'document.navigate', 'document.click', 'document.list', 'document.frames']
  api.binding.mockReturnValue(runtimeBinding(runtime))
  const invoke = vi.fn<(_name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, documents: [landed] })
  const controller = new AbortController()
  const ctx = { sessionId: 'frame-chat', browserId: () => 'frame-tab', abort: controller.signal, invokeHostTool: invoke } as unknown as ChatToolContext
  const run = async (args = {}) => JSON.parse(await executeInstalledWebsiteTool('browser_site_academy__read_catalog', args, ctx, 'frame-tab'))
  return { invoke, controller, run, actions: () => invoke.mock.calls.map(([, args]) => args.action) }
}

describe('WebView2 frame tree recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.active.mockReturnValue(true)
    api.documents.mockResolvedValue({ documents: [document], blockedFrames: 0 })
    api.wait.mockResolvedValue({ ok: false, reason: 'timeout' })
  })

  it('导航后的权限核对超时只重读文档，加载事件丢失也能继续', async () => {
    const { invoke, run, actions } = setup()
    invoke.mockImplementationOnce(async () => {
      api.documents.mockRejectedValueOnce(new Error(timeout)).mockResolvedValue({ documents: [landed] })
      return { ok: true, dispatched: true }
    })
    expect(await run()).toMatchObject({ ok: true, result: { title: 'two' }, workflowPending: false })
    expect(actions()).toEqual(['navigate', 'list'])
    expect(api.wait).toHaveBeenCalledExactlyOnceWith('frame-tab', expect.any(AbortSignal), 750)
    expect(api.remove).toHaveBeenCalledOnce()
  })

  it.each(['DOM.describeNode', 'DOM.getFrameOwner', 'Page.createIsolatedWorld', 'Runtime.evaluate'])('子文档定位 %s 超时只重读原位置，不重复打开小节', async method => {
    const { invoke, run, actions } = setup(true, true)
    invoke.mockResolvedValueOnce({ ok: true, dispatched: true })
      .mockResolvedValueOnce({ ok: false, error: '浏览器文档操作失败 [' + method + ': timeout]' })
    expect(await run()).toMatchObject({ ok: true, result: { title: landed.loaderId } })
    expect(actions()).toEqual(['click', 'frames', 'frames'])
    expect(api.wait).toHaveBeenCalledOnce()
  })

  it('丢失脚本执行回执时不重发点击', async () => {
    const { invoke, run, actions } = setup(true)
    invoke.mockRejectedValueOnce(new Error('浏览器文档操作失败 [Runtime.evaluate: timeout]'))
    expect(await run()).toMatchObject({ ok: false, reason: 'website_tool_timeout', workflowPending: true })
    expect(actions()).toEqual(['click'])
    expect(api.wait).not.toHaveBeenCalled()
  })

  it('只读命令连续超时保留检查点并结束当前调用', async () => {
    const { invoke, run, actions } = setup()
    invoke.mockResolvedValueOnce({ ok: true, dispatched: true })
      .mockRejectedValueOnce(timeout).mockResolvedValueOnce({ ok: false, error: timeout })
    expect(await run()).toMatchObject({ ok: false, reason: 'website_tool_timeout', workflowPending: true,
      workflow_id: expect.any(String), workflow_tool: 'browser_site_academy__read_catalog' })
    expect(actions()).toEqual(['navigate', 'list', 'list'])
    expect(api.wait).toHaveBeenCalledOnce()
    expect(api.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ state: { phase: 'verify' } }))
    expect(api.remove).not.toHaveBeenCalled()
  })

  it('导航后核对和运行包的读取共用一次重试机会', async () => {
    const { invoke, run, actions } = setup()
    invoke.mockImplementationOnce(async () => {
      api.documents.mockRejectedValueOnce(timeout).mockResolvedValue({ documents: [landed] })
      return { ok: true, dispatched: true }
    }).mockRejectedValueOnce(timeout)
    expect(await run()).toMatchObject({ ok: false, reason: 'website_tool_timeout', workflowPending: true })
    expect(api.wait).toHaveBeenCalledOnce()
    expect(actions()).toEqual(['navigate', 'list'])
  })

  it.each(['navigate', 'click'])('写操作 %s 的帧树超时不得重放或交给运行包继续', async action => {
    const { invoke, run, actions } = setup(action === 'click')
    if (action === 'click') invoke.mockResolvedValueOnce({ ok: false, error: timeout, resultUncertain: true })
    else invoke.mockRejectedValueOnce(new Error(timeout))
    expect(await run()).toMatchObject({ ok: false, reason: 'website_tool_timeout', workflowPending: true })
    expect(actions()).toEqual([action])
    expect(api.wait).not.toHaveBeenCalled()
  })

  it('重读后已离站，即使收到完成事件也不能把回执交给运行包', async () => {
    const { invoke, run, actions } = setup()
    api.wait.mockResolvedValueOnce({ ok: true, event: 'page.loaded' })
    invoke.mockImplementationOnce(async () => {
      api.documents.mockRejectedValueOnce(timeout).mockResolvedValueOnce({ documents: [{ ...landed, url: 'https://other.example/' }] })
      return { ok: true, dispatched: true }
    })
    expect(await run()).toMatchObject({ ok: false, error: expect.stringContaining('离开网站工具的域名范围') })
    expect(actions()).toEqual(['navigate'])
    expect(api.wait).toHaveBeenCalledOnce()
  })

  it('参数错误和其他原生错误不进入帧树重试或超时分支', async () => {
    const { invoke, run } = setup()
    expect(await run({ extra: true })).toMatchObject({ ok: false, error: expect.stringContaining('网站工具参数') })
    const error = '浏览器文档操作失败 [Page.getFrameTree: CDP -1]'
    api.documents.mockRejectedValueOnce(new Error(error))
    expect(await run()).toEqual({ ok: false, error })
    expect(invoke).not.toHaveBeenCalled()
    expect(api.wait).not.toHaveBeenCalled()
  })

  it('等待期间停止任务后不再读取或派发', async () => {
    const { invoke, controller, run } = setup()
    api.documents.mockRejectedValueOnce(timeout)
    api.wait.mockImplementationOnce(async () => { controller.abort(); return { ok: false, reason: 'timeout' } })
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(api.documents).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('等待期间失去站点执行权不能重读或派发', async () => {
    const { invoke, run } = setup()
    api.documents.mockRejectedValueOnce(timeout)
    api.wait.mockImplementationOnce(async () => { api.active.mockReturnValue(false); return { ok: true } })
    expect(await run()).toEqual({ ok: false, error: '网站工具的执行权已撤销' })
    expect(api.documents).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  })
})
