import { runtimeFixture } from './fixtures/websiteRuntime'
import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const storage = vi.hoisted(() => ({ value: null as any, packageState: null as any, checkpoints: null as any, documents: vi.fn(), native: false, request: vi.fn(), saves: vi.fn(), download: vi.fn(), discover: vi.fn() }))
vi.mock('../../src/services/security/secureStore', () => ({
  isNativeSecureStore: () => storage.native, readSecureDocument: async (name: string) => structuredClone(name === 'website_workflows' ? storage.checkpoints : name === 'website_package_state' ? storage.packageState : storage.value),
  writeSecureDocument: async (name: string, value: unknown) => { if (name === 'website_workflows') storage.checkpoints = structuredClone(value); else if (name === 'website_package_state') storage.packageState = structuredClone(value); else { storage.saves(name, value); storage.value = structuredClone(value) }; return value },
  redactNative: async (value: unknown) => value,
}))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: storage.request }))
vi.mock('../../src/services/browser/documents', async original => ({
  ...await original<typeof import('../../src/services/browser/documents')>(), browserDocuments: storage.documents,
}))
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { Home: 1 },
  readTextFile: async () => { throw new Error('ENOENT') },
  readDir: async () => [],
  writeTextFile: vi.fn(), mkdir: vi.fn(), remove: vi.fn(),
}))
vi.mock('../../src/services/agent/websiteRepositoryGitHub', async original => ({
  ...await original<typeof import('../../src/services/agent/websiteRepositoryGitHub')>(), downloadWebsiteRepository: storage.download, discoverWebsiteRepositories: storage.discover,
}))
const main = (id: string, text: string) => `---\nname: ${id}\ndescription: Website experience\n---\n# ${text}\n`
const snapshot = (id: string, host: string) => ({ revision: 'a'.repeat(40), checkedAt: 1000,
  website: { version: 1 as const, id, host, name: id, icon: 'assets/icon.png' }, icon: { path: 'assets/icon.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
  files: { 'SKILL.md': main(id, 'Upstream'), 'site-graph.json': JSON.stringify({ id, host, hostPattern: host.replaceAll('.', '\\.'), nodes: [], edges: [] }) } })
const candidate = (id = 'example', host = 'example.com') => ({
  source: { owner: 'owner', name: 'website', branch: 'main', root: `skills/${id}`, url: 'https://github.com/owner/website' },
  website: snapshot(id, host).website, icon: snapshot(id, host).icon, revision: 'c'.repeat(40),
})
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); storage.value = null; storage.native = false; storage.download.mockImplementation(async (_source, _previous, _request, identity) => snapshot(identity.id, identity.host)) })
beforeEach(() => {
  storage.checkpoints = null
  storage.packageState = null
  storage.documents.mockResolvedValue({ documents: [{ frameId: 'root', loaderId: 'one', url: 'https://academy.example/courses' }], blockedFrames: 0, childFramesSupported: true })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('website repository registry', () => {
  it('列表仅拉取 Open 目录，与显式安装共享目录缓存，刷新可发现新仓库', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const row = (id: string, host: string) => {
      const entry = candidate(id, host)
      return { ...entry.source, ...entry.website }
    }
    const sites = [row('academy', 'academy.example')]
    const fetcher = vi.fn(async (url: string) => url === root
      ? Response.json({ sites }) : Response.json(snapshot('academy', 'academy.example')))
    vi.stubGlobal('fetch', fetcher)
    const mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.listOpenWebsiteRepositories()).toEqual([
      { id: 'academy', name: 'academy', host: 'academy.example', url: 'https://github.com/owner/website' },
    ])
    expect(mod.hasWebsiteRepository('academy.example')).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await mod.installWebsiteExperience('https://academy.example')
    expect(mod.isOpenWebsiteRepository('academy.example')).toBe(true)
    sites.push(row('second', 'second.example'))
    expect(await mod.listOpenWebsiteRepositories(true)).toHaveLength(2)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([root, root + '/academy.example', root])
  })

  it('首页浏览从已安装仓库读取入口，不联网，不把登录或其他站点当作当前站点', async () => {
    const host = 'academy.example', id = 'academy'
    const { source } = candidate(id, host)
    const upstream = { ...snapshot(id, host), runtime: runtimeFixture() }
    const url = 'https://academy.example/courses'
    upstream.files['site-graph.json'] = JSON.stringify({ id, host, hostPattern: 'academy', edges: [],
      nodes: [{ id: 'home', title: '课程', path: '/courses', summary: '课程首页', row: 0, col: 0, patterns: ['/courses'], entryUrl: url }] })
    storage.value = { version: 2, entries: { [host]: { configuration: { id, host, name: '我的课堂', source },
      document: { version: 3, generation: 1, migrated: true, supplement: '', upstream } } } }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const mod = await import('../../src/services/agent/websiteRepository')
    for (const text of ['帮我看看我的课堂还有什么任务', '登录我的课堂', '我的课堂是什么', '别打开我的课堂']) {
      expect(await mod.websiteEntryHints(text)).toEqual({ host, installed: true, browse: url })
    }
    expect(await mod.websiteEntryHints('打开我的课堂和在浙学')).toBeUndefined()
    expect(await mod.websiteEntryHints('帮我把在浙学的作业做一下，先别交，我看下')).toEqual({ host: 'zjooc.cn', installed: false })
    expect(await mod.websiteEntryHints('打开在浙学')).toEqual({ host: 'zjooc.cn', installed: false })
    expect(fetch).not.toHaveBeenCalled()
    expect(storage.download).not.toHaveBeenCalled()
  })

  it('停止下载后释放安装队列，允许立即重试，迟到结果不会覆盖新版本', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const host = 'school.example', entry = candidate('school', host)
    const cloud = { ...snapshot('school', host), runtime: runtimeFixture() }
    let finish!: (value: Response) => void
    let networkSignal!: AbortSignal
    let downloads = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === root) return Response.json({ sites: [{ ...entry.website, ...entry.source }] })
      if (++downloads === 1) {
        networkSignal = init!.signal as AbortSignal
        return new Promise<Response>(resolve => { finish = resolve })
      }
      return Response.json({ ...cloud, revision: 'b'.repeat(40) })
    }))
    const mod = await import('../../src/services/agent/websiteRepository')
    const controller = new AbortController()
    const stopped = mod.installWebsiteExperience('https://' + host, controller.signal).then(value => ({ value }), error => ({ error }))
    await vi.waitFor(() => expect(networkSignal).toBeDefined())
    const retry = mod.experienceHostForPage('https://' + host)
    controller.abort()
    expect(await stopped).toMatchObject({ error: { name: 'AbortError' } })
    expect(networkSignal.aborted).toBe(true)
    expect(await retry).toBe(host)
    expect(downloads).toBe(2)
    expect(mod.websiteRepositoryStates[host]).toMatchObject({ ready: true, revision: 'b'.repeat(40) })
    const cancel = vi.fn()
    finish(new Response(new ReadableStream({ cancel })))
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    expect(mod.websiteRepositoryStates[host].revision).toBe('b'.repeat(40))
  })

  it('取消目录查询的一个等待者，不会中断其他安装者共用的目录请求', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const host = 'school.example', entry = candidate('school', host)
    const cloud = { ...snapshot('school', host), runtime: runtimeFixture() }
    let finish!: (value: Response) => void
    let catalogSignal!: AbortSignal
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== root) return Response.json(cloud)
      catalogSignal = init!.signal as AbortSignal
      return new Promise<Response>(resolve => { finish = resolve })
    })
    vi.stubGlobal('fetch', fetcher)
    const mod = await import('../../src/services/agent/websiteRepository')
    const controller = new AbortController()
    const stopped = mod.installWebsiteExperience('https://' + host, controller.signal).then(value => ({ value }), error => ({ error }))
    await vi.waitFor(() => expect(catalogSignal).toBeDefined())
    const other = mod.installWebsiteExperience('https://' + host)
    controller.abort()
    expect(await stopped).toMatchObject({ error: { name: 'AbortError' } })
    expect(catalogSignal.aborted).toBe(false)
    finish(Response.json({ sites: [{ ...entry.website, ...entry.source }] }))
    expect(await other).toMatchObject({ installed: true, host })
    expect(fetcher.mock.calls.filter(([url]) => url === root)).toHaveLength(1)
  })

  it('旧工具缓存不会阻断网站列表，重新从 Open 验证运行包后才恢复工具', async () => {
    const { CHAOXING_REPOSITORY } = await import('../../src/services/agent/websiteRepositoryGitHub')
    const host='chaoxing.com'
    const cached = {version:3,generation:4,migrated:true,supplement:'保留我的本地经验',upstream:{
      ...snapshot('chaoxing',host),tools:[{type:'function',function:{name:'old_tool'}}],
    }}
    storage.value={version:2,entries:{[host]:{configuration:{id:'chaoxing',name:'学习通',host,source:{...CHAOXING_REPOSITORY,branch:'main',distribution:undefined}},document:cached}}}
    const original=structuredClone(storage.value)
    const runtime=runtimeFixture()
    const fetch=vi.fn(async()=>Response.json({...snapshot('chaoxing',host),runtime}))
    vi.stubGlobal('fetch',fetch)
    const mod=await import('../../src/services/agent/websiteRepository')
    expect(await mod.websiteRepositoryHosts()).toContain(host)
    expect(mod.repositorySourceFor(host)?.distribution).toBe('github-releases')
    expect(mod.isOpenWebsiteRepository(host)).toBe(true)
    await mod.repositoryForHost(host).ready()
    expect(mod.websiteToolsForHost(host)).toEqual([])
    expect((await mod.repositoryForHost(host).read('SKILL.md')).content).toContain('保留我的本地经验')
    expect(storage.value).toEqual(original)
    await mod.refreshWebsiteRepository(host,true)
    expect(fetch).toHaveBeenCalledWith('https://open.zerrorai.com/v1/website-experience/chaoxing.com',expect.anything())
    expect(mod.websiteToolsForHost(host)[0].function.name).toBe('browser_site_chaoxing__read_catalog')
    expect(storage.value.entries[host].document.supplement).toBe('保留我的本地经验')
    expect(storage.value.entries[host].document.upstream.runtime).toEqual(runtime)
  })

  it('迁移直接导入的 UAI 学习器并保留目录、补充和已验证缓存', async () => {
    const host = 'ucontent.unipus.cn', id = 'uai-learning'
    const source = { owner: 'Miaozeqiu', name: 'ZError-uai', branch: 'release', root: 'skills/uai-learning', url: 'https://github.com/Miaozeqiu/ZError-uai' }
    const upstream = { ...snapshot(id, host), checkedAt: Date.now(), etag: 'old-main' }
    const document = { version: 3, generation: 1, migrated: true, supplement: 'local note', upstream }
    storage.value = { version: 2, entries: { [host]: { configuration: { id, name: id, host, source }, document } } }
    const mod = await import('../../src/services/agent/websiteRepository')
    await mod.websiteRepositoryHosts()
    expect(mod.isOpenWebsiteRepository(host)).toBe(false)
    expect(mod.repositorySourceFor(host)).toEqual({ ...source, branch: 'main', distribution: 'github-releases' })
    storage.download.mockRejectedValueOnce(new Error('offline'))
    await mod.refreshWebsiteRepository(host)
    const [target, cached] = storage.download.mock.calls[0]
    expect(target).toMatchObject({ branch: 'main', distribution: 'github-releases', root: 'skills/uai-learning' })
    expect(cached.etag).toBeUndefined()
    expect(mod.repositoryForHost(host).inspect().upstream.revision).toBe(upstream.revision)
    expect((await mod.repositoryForHost(host).read('SKILL.md')).content).toContain('local note')
  })

  it('前台跨会话接管同一标签时先取消后台实例并释放等待', async () => {
    const host = 'academy.example'
    const runtime = runtimeFixture("var ZErrorSitePackage={*create({tool}){if(tool==='sync_review'){yield {op:'browser.wait',args:{ms:30000}};return {title:'background'};}const page=yield {op:'browser.observe',args:{}};return {title:page.title};}};")
    runtime.tools.push({ ...runtime.tools[0], name: 'sync_review', commands: ['browser.wait'] })
    runtime.automations = [{ event: 'page', tool: 'sync_review' }]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...snapshot('academy', host), runtime })))
    const mod = await import('../../src/services/agent/websiteRepository')
    await mod.setWebsiteExperienceUrl(host, 'http://localhost:8820/experience.json')
    const { executeInstalledWebsiteTool } = await import('../../src/services/agent/websiteRuntime/installedTool')
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const ctx = { sessionId: 'background-chat', assistantId: '', abort: new AbortController().signal,
      role: 'parent', browserId: () => 'shared-tab', invokeHostTool: async () => ({ ok: true, title: 'foreground', snapshot: '当前页面' }) } as any
    const background = executeInstalledWebsiteTool('browser_site_academy__sync_review', {}, ctx, 'shared-tab', { background: true })
    await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 30000))
    const foreground = executeInstalledWebsiteTool('browser_site_academy__read_catalog', {}, { ...ctx, sessionId: 'foreground-child' }, 'shared-tab')
    expect(JSON.parse(await background)).toMatchObject({ ok: false })
    expect(JSON.parse(await foreground)).toMatchObject({ ok: true, observed: true, result: { title: 'foreground' } })
    expect(ctx.abort.aborted).toBe(false)
  })
  it('中断后的检查点经过正式入口恢复，更新仓库后仍使用原包版本', async () => {
    const host = 'academy.example', name = 'browser_site_academy__read_catalog'
    const runtime = runtimeFixture("var ZErrorSitePackage={*create({resume}){yield {op:'browser.observe',args:{}};if(!resume){yield {op:'workflow.checkpoint',args:{state:{phase:'verify'}}};yield {op:'browser.wait',args:{ms:30000}};}return {title:(resume?resume.state.phase:'first')+' pinned'};}};")
    runtime.tools[0].commands = ['browser.observe', 'workflow.checkpoint', 'browser.wait']
    let cloud = { ...snapshot('academy', host), runtime }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(cloud)))
    const mod = await import('../../src/services/agent/websiteRepository')
    await mod.setWebsiteExperienceUrl(host, 'http://localhost:8819/experience.json')
    const { executeChatTool } = await import('../../src/services/agent/executeChatTool')
    const controller = new AbortController()
    const ctx = { sessionId: 'checkpoint-chat', browserId: () => 'owned-tab', abort: controller.signal,
      invokeHostTool: vi.fn(async () => ({ ok: true, title: '当前页面', snapshot: '当前实际页面' })) } as any
    const call = { id: 'run', name, arguments: '{}' }
    const running = executeChatTool({ call, ctx })
    // 先接住两种结果；即使等待检查点失败，也要取消并回收后台流程。
    const stopped = running.then(value => ({ status: 'resolved', value }), error => ({ status: 'rejected', error }))
    try {
      await vi.waitFor(() => expect(storage.checkpoints?.entries).toHaveLength(1))
    } finally {
      controller.abort()
      await stopped
    }
    expect(await stopped).toMatchObject({ status: 'rejected', error: { name: 'AbortError' } })
    expect(storage.checkpoints.entries[0]).toMatchObject({ sessionId: 'checkpoint-chat', browserId: 'owned-tab', state: { phase: 'verify' } })
    cloud = { ...cloud, revision: 'b'.repeat(40), runtime: runtimeFixture("var ZErrorSitePackage={*create(){return {title:'new version'};}};") }
    await mod.refreshWebsiteRepository(host, true)
    const resumed = JSON.parse(await executeChatTool({ call, ctx: { ...ctx, abort: new AbortController().signal } }))
    expect(resumed).toMatchObject({ ok: true, repository: { sha256: runtime.bundle.sha256 }, result: { title: 'verify pinned' } })
    expect(storage.checkpoints.entries).toHaveLength(0)
  }, 15000)
  it('从 Open 目录自动安装陌生站点的编译工具，不需要客户端站点分支', async () => {
    const host = 'academy.example', selected = candidate('academy', host)
    const cloud = { ...snapshot('academy', host), runtime: runtimeFixture(), hostApi: 2 }
    const paths: string[] = []
    const server = createServer((request, response) => {
      paths.push(request.url!)
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(request.url === '/v1/website-experience'
        ? { sites: [{ ...selected.website, ...selected.source }] } : cloud))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
    const request = globalThis.fetch
    const fetcher = vi.fn((url: string, init?: RequestInit) => request(url.replace('https://open.zerrorai.com', base), init))
    vi.stubGlobal('fetch', fetcher)
    try {
      const mod = await import('../../src/services/agent/websiteRepository')
      expect(await mod.experienceHostForTask('https://academy.example/courses?private=not-sent')).toBe(host)
      expect(mod.isOpenWebsiteRepository(host)).toBe(true)
      expect(mod.installedWebsiteRuntimeTool('browser_site_academy__read_catalog')).toMatchObject({ host, siteId: 'academy', revision: cloud.revision })
      expect(paths).toEqual(['/v1/website-experience', '/v1/website-experience/academy.example'])
      await mod.removeWebsiteRepository(host)
      expect(mod.installedWebsiteRuntimeTool('browser_site_academy__read_catalog')).toBeUndefined()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
  it('首次目录响应超过四秒时仍可完成安装，不需要模型重试', async () => {
    const host = 'academy.example', selected = candidate('academy', host)
    const cloud = { ...snapshot('academy', host), runtime: runtimeFixture() }
    let timer: ReturnType<typeof setTimeout> | undefined
    let catalogRequests = 0
    const server = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json')
      if (request.url === '/v1/website-experience') {
        catalogRequests++
        timer = setTimeout(() => response.end(JSON.stringify({ sites: [{ ...selected.website, ...selected.source }] })), 4300)
      } else response.end(JSON.stringify(cloud))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
    const request = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => request(url.replace('https://open.zerrorai.com', base), init))
    try {
      const mod = await import('../../src/services/agent/websiteRepository')
      expect(await mod.installWebsiteExperience('https://' + host)).toMatchObject({ installed: true, host })
      expect(catalogRequests).toBe(1)
    } finally {
      clearTimeout(timer)
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }, 15000)

  it('主动导航会重新安装已卸载的 Open 包，并在下一轮工具目录中提供站点能力', async () => {
    const host = 'academy.example', selected = candidate('academy', host)
    const cloud = { ...snapshot('academy', host), runtime: runtimeFixture(), hostApi: 2 }
    const paths: string[] = []
    const server = createServer((request, response) => {
      paths.push(request.url!)
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(request.url === '/v1/website-experience'
        ? { sites: [{ ...selected.website, ...selected.source }] } : cloud))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
    const request = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => request(url.replace('https://open.zerrorai.com', base), init))
    let navigate: ReturnType<typeof vi.spyOn> | undefined
    try {
      const mod = await import('../../src/services/agent/websiteRepository')
      await mod.experienceHostForPage('https://' + host)
      await mod.removeWebsiteRepository(host)
      await mod.experienceHostForPage('https://' + host + '/login')
      expect(mod.hasWebsiteRepository(host)).toBe(false)
      const { assembleAgentTools } = await import('../../src/services/agent/tools')
      const siteTool = 'browser_site_academy__read_catalog'
      expect(assembleAgentTools('https://' + host).some(tool => tool.function.name === siteTool)).toBe(false)
      const browser = await import('../../src/services/agent/browserTools')
      navigate = vi.spyOn(browser, 'executeBrowserTool').mockResolvedValue(JSON.stringify({ ok: true, url: 'https://' + host + '/login' }))
      const { executeChatTool } = await import('../../src/services/agent/executeChatTool')
      const result = JSON.parse(await executeChatTool({
        call: { id: 'task-navigation', name: 'browser_navigate', arguments: JSON.stringify({ url: 'https://' + host }) },
        ctx: { browserId: () => 'owned-tab', sessionId: 'open-navigation-test', role: 'parent', abort: new AbortController().signal } as any,
      }))
      expect(result).toMatchObject({ ok: true, website_experience: { status: 'ready', host, revision: cloud.revision, tools: [siteTool] } })
      expect(assembleAgentTools('https://' + host).some(tool => tool.function.name === siteTool)).toBe(true)
      expect(storage.value.removedOpenHosts).not.toContain(host)
      expect(paths).toEqual(['/v1/website-experience', '/v1/website-experience/' + host, '/v1/website-experience/' + host])
    } finally {
      navigate?.mockRestore()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('通过真实 HTTP 安装第三方编译包，注册新工具并在卸载和重装时撤销旧执行权', async () => {
    const host = 'academy.example'
    let cloud = { ...snapshot('academy', host), runtime: runtimeFixture() }
    const server = createServer((_req, response) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(cloud)) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/experience.json`
    try {
      const memory = new Map<string, string>()
      vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) || null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) })
      const mod = await import('../../src/services/agent/websiteRepository')
      await mod.setWebsiteExperienceUrl(host, endpoint)
      const name = 'browser_site_academy__read_catalog'
      expect(mod.websiteToolsForHost(host).map(tool => tool.function.name)).toEqual([name])
      const binding = mod.installedWebsiteRuntimeTool(name)!
      expect(mod.websiteRuntimeAuthorityActive(binding)).toBe(true)
      const { assembleAgentTools } = await import('../../src/services/agent/tools')
      expect(assembleAgentTools('https://academy.example/courses').map(tool => tool.function.name)).toContain(name)
      const browser = await import('../../src/services/browser/appBrowser')
      browser.createAppBrowser({ id: 'package-tab', url: 'https://academy.example/courses' })
      vi.spyOn(browser, 'getBrowserState').mockResolvedValue({ id: 'package-tab', url: 'https://academy.example/courses', title: '测试课程' })
      const invoke = vi.fn(async () => ({ ok: true, title: 'HTTP 包课程页' }))
      const { executeInstalledWebsiteTool } = await import('../../src/services/agent/websiteRuntime/installedTool')
      const { executeChatTool } = await import('../../src/services/agent/executeChatTool')
      const ctx = { browserId: () => 'package-tab', abort: new AbortController().signal, invokeHostTool: invoke } as any
      expect(JSON.parse(await executeChatTool({ call: { id: 'http-package', name, arguments: '{}' }, ctx }))).toMatchObject({ ok: true, result: { title: 'HTTP 包课程页' } })
      expect(invoke).toHaveBeenCalledExactlyOnceWith('browser_get_page', {})
      storage.documents.mockResolvedValueOnce({ documents: [{ frameId: 'root', loaderId: 'one', url: 'https://academy.example/courses' }], blockedFrames: 1 })
      expect(JSON.parse(await executeInstalledWebsiteTool(name, {}, ctx, 'package-tab'))).toMatchObject({ ok: false, error: expect.stringContaining('iframe') })
      expect(invoke).toHaveBeenCalledTimes(1)
      const pageEvents = await import('../../src/services/agent/websiteRuntime/pageEvents')
      const waitForPage = vi.spyOn(pageEvents, 'waitForWebsitePage').mockResolvedValue({ ok: false, reason: 'timeout' })
      const outOfScope = new Error('当前页面不在网站授权范围内')
      for (let i = 0; i < 5; i++) {
        storage.documents.mockRejectedValueOnce(outOfScope)
        vi.mocked(browser.getBrowserState).mockResolvedValueOnce({ id: 'package-tab', url: 'about:blank', title: '' })
      }
      expect(JSON.parse(await executeInstalledWebsiteTool(name, {}, ctx, 'package-tab'))).toMatchObject({ ok: true })
      expect(waitForPage).toHaveBeenCalledTimes(5)
      expect(invoke).toHaveBeenCalledTimes(2)
      storage.documents.mockRejectedValueOnce(outOfScope)
      vi.mocked(browser.getBrowserState).mockResolvedValueOnce({ id: 'package-tab', url: 'https://other.example/', title: '' })
      expect(JSON.parse(await executeInstalledWebsiteTool(name, {}, ctx, 'package-tab'))).toMatchObject({ ok: false, error: outOfScope.message })
      expect(waitForPage).toHaveBeenCalledTimes(5)
      expect(invoke).toHaveBeenCalledTimes(2)
      waitForPage.mockRestore()
      cloud = { ...cloud, revision: 'b'.repeat(40) }
      await mod.refreshWebsiteRepository(host, true)
      expect(mod.websiteRuntimeAuthorityActive(binding)).toBe(true)
      cloud = { ...cloud, runtime: { ...cloud.runtime, bundle: { ...cloud.runtime.bundle, code: cloud.runtime.bundle.code + 'modified' } } }
      await mod.refreshWebsiteRepository(host, true)
      expect(mod.installedWebsiteRuntimeTool(name)?.revision).toBe('b'.repeat(40))
      const waiting = runtimeFixture("var ZErrorSitePackage = { *create() { yield {op:'browser.wait',args:{ms:30000}}; return {title:'等待结束'}; } };")
      waiting.tools[0].commands = ['browser.wait']
      cloud = { ...cloud, runtime: waiting }
      await mod.refreshWebsiteRepository(host, true)
      const timers = vi.spyOn(globalThis, 'setTimeout')
      const timeout = executeInstalledWebsiteTool(name, {}, ctx, 'package-tab')
      await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 30000))
      const { WEBSITE_TOOL_TIMEOUT_MS } = await import('../../src/services/agent/websiteRuntime/protocol')
      const deadline = timers.mock.calls.find(([, ms]) => ms === WEBSITE_TOOL_TIMEOUT_MS)
      expect(deadline).toBeDefined()
      ;(deadline![0] as () => void)()
      expect(JSON.parse(await timeout)).toMatchObject({ ok: false, reason: 'website_tool_timeout' })
      timers.mockClear()
      const pending = executeInstalledWebsiteTool(name, {}, ctx, 'package-tab')
      await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 30000))
      await mod.removeWebsiteRepository(host)
      expect(JSON.parse(await pending)).toMatchObject({ ok: false })
      expect(mod.websiteToolsForHost(host)).toEqual([])
      expect(mod.websiteRuntimeAuthorityActive(binding)).toBe(false)
      expect(JSON.parse(await executeInstalledWebsiteTool(name, {}, ctx, 'package-tab'))).toMatchObject({ ok: false })
      cloud = { ...cloud, runtime: runtimeFixture() }
      await mod.setWebsiteExperienceUrl(host, endpoint)
      expect(mod.websiteRuntimeAuthorityActive(binding)).toBe(false)
      expect(mod.installedWebsiteRuntimeTool(name)).toBeDefined()
      cloud = { ...cloud, runtime: waiting }
      await mod.refreshWebsiteRepository(host, true)
      timers.mockClear()
      const closing = executeInstalledWebsiteTool(name, {}, ctx, 'package-tab')
      await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 30000))
      browser.removeAppBrowser('package-tab')
      expect(JSON.parse(await closing)).toMatchObject({ ok: false })
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  })
  it('registers official site tools only after installation and unregisters them on removal', async () => {
    const host = 'zjooc.cn'
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const selected = candidate('zjooc', host)
    const cloud = snapshot('zjooc', host)
    const runtime = runtimeFixture()
    const tool = { type: 'function', function: { name: 'browser_site_zjooc__read_catalog', description: runtime.tools[0].description, parameters: runtime.tools[0].parameters } }
    const request = vi.fn(async (url: string) => url === root
      ? Response.json({ sites: [{ ...selected.website, ...selected.source }] })
      : Response.json({ ...cloud, runtime }))
    vi.stubGlobal('fetch', request)
    const mod = await import('../../src/services/agent/websiteRepository')
    expect(mod.websiteToolsForHost(host)).toEqual([])
    await mod.experienceHostForPage('https://www.zjooc.cn/')
    expect(mod.websiteToolsForHost(host)).toEqual([tool])
    const { assembleAgentTools } = await import('../../src/services/agent/tools')
    const names = (url: string) => assembleAgentTools(url).map(row => row.function.name)
    expect(names('https://www.zjooc.cn/')).toContain(tool.function.name)
    expect(names('https://another.example/')).not.toContain(tool.function.name)
    expect(mod.installedWebsiteRuntimeTool(tool.function.name)?.runtime).toEqual(runtime)
    request.mockResolvedValueOnce(Response.json({ ...cloud, tools: [{ ...tool, function: { ...tool.function, name: 'browser_login_chaoxing' } }] }))
    await mod.refreshWebsiteRepository(host, true)
    expect(mod.websiteToolsForHost(host)).toEqual([tool])
    await mod.removeWebsiteRepository(host)
    expect(mod.websiteToolsForHost(host)).toEqual([])
    expect(names('https://www.zjooc.cn/')).not.toContain(tool.function.name)
  })

  it('replaces an older bundled snapshot and waits for Open on the first native read', async () => {
    const host = 'chaoxing.com'
    const cloud = snapshot('chaoxing', host)
    const { website, icon, ...old } = cloud
    storage.value = { version: 1, migrated: true, generation: 3,
      upstream: { ...old, revision: 'bundled:1', files: { ...old.files, 'SKILL.md': main('chaoxing', 'Old bundled guide') } },
      fork: { files: { 'SKILL.md': main('chaoxing', 'Old bundled guide') + '\nPersonal shortcut\n' }, bases: {} } }
    storage.native = true
    storage.request.mockResolvedValueOnce(Response.json(cloud))
    const mod = await import('../../src/services/agent/websiteRepository')
    const result = await mod.readWebsiteRepositoryFile(host, 'SKILL.md')
    expect(storage.request).toHaveBeenCalledExactlyOnceWith('https://open.zerrorai.com/v1/website-experience/' + host + '', expect.anything())
    expect(result.content).toContain('Upstream')
    expect(result.content).not.toContain('Old bundled guide')
    expect(result.supplement).toBe('Personal shortcut')
    expect(mod.websiteRepositoryStates[host]).toMatchObject({ source: 'repository', revision: cloud.revision })
  })

  it('keeps Chaoxing protected with a custom endpoint, before any local data is deleted', async () => {
    const host = 'chaoxing.com'
    const mod = await import('../../src/services/agent/websiteRepository')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(snapshot('chaoxing', host))))
    await mod.setWebsiteExperienceUrl(host, 'http://localhost:8123/experience.json')
    expect(mod.isOpenWebsiteRepository(host)).toBe(true)
    expect(mod.websiteIdentityLocked(host)).toBe(true)
    const cleanup = vi.fn()
    await expect(mod.removeWebsiteRepository(host, cleanup)).rejects.toThrow('学习通是默认仓库，不能删除')
    expect(cleanup).not.toHaveBeenCalled()
    expect(await mod.websiteRepositoryHosts()).toContain(host)
    await mod.setWebsiteExperienceUrl(host, '')
    expect(mod.websiteIdentityLocked(host)).toBe(true)
  })

  it('deletes only the selected repository and keeps a deleted repository removed until imported again', async () => {
    const host = 'school.example'
    let mod = await import('../../src/services/agent/websiteRepository')
    await mod.importWebsiteRepository(candidate('school', host))
    await mod.importWebsiteRepository(candidate())
    const other = structuredClone(storage.value.entries['example.com'])
    await mod.writeWebsiteRepositorySupplement(host, 'private notes', '')
    const stale = mod.repositoryForHost(host)
    await mod.removeWebsiteRepository(host)
    await expect(stale.writeSupplement('stale notes', 'private notes')).rejects.toThrow()
    expect(storage.value.entries[host]).toBeUndefined()
    expect(storage.value.entries['example.com']).toEqual(other)
    vi.resetModules()
    mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.websiteRepositoryHosts()).not.toContain(host)
    await mod.importWebsiteRepository(candidate('school', host))
    expect(await mod.websiteRepositoryHosts()).toContain(host)
    expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).content).not.toContain('private notes')
  })

  it('网站列表只读取本地快照，后台 HTTP 更新未完成也能列出内置和自定义网站', async () => {
    const school = 'school.example'
    const customUrl = 'http://127.0.0.1:8819/experience.json'
    const fetcher = vi.fn(async (url: string) => Response.json(url === customUrl
      ? snapshot('school', school) : snapshot('chaoxing', 'chaoxing.com')))
    vi.stubGlobal('fetch', fetcher)
    const setup = await import('../../src/services/agent/websiteRepository')
    await setup.setWebsiteExperienceUrl('chaoxing.com', 'http://127.0.0.1:8817/experience.json')
    await setup.setWebsiteExperienceUrl(school, customUrl)
    vi.resetModules()
    fetcher.mockClear()
    const repo = await import('../../src/services/agent/websiteRepository')
    const { listWebsiteSettings } = await import('../../src/services/agent/websiteSettings')
    const sites = await listWebsiteSettings()
    expect(sites.find(site => site.host === 'chaoxing.com')?.files).toContain('SKILL.md')
    expect(sites.find(site => site.host === school)).toMatchObject({
      name: 'school', iconUrl: snapshot('school', school).icon.dataUrl,
      files: expect.arrayContaining([`sites/${school}/SKILL.md`]),
    })
    expect(fetcher).not.toHaveBeenCalled()
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    const refresh = repo.refreshWebsiteRepository(school, true)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    try {
      expect(await listWebsiteSettings()).toEqual(sites)
      expect(fetcher).toHaveBeenCalledOnce()
    } finally {
      finish(new Response(null, { status: 503 }))
      await refresh
    }
    expect(repo.websiteRepositoryStates[school].error).toContain('503')
    expect(await listWebsiteSettings()).toEqual(sites)
  })

  it('uses a persisted HTTP endpoint, reloads changes, and restores the default source without losing notes', async () => {
    const host = 'chaoxing.com', customUrl = 'http://127.0.0.1:8123/experience.json?channel=dev'
    const cloud = snapshot('chaoxing', host)
    let custom = { ...cloud, revision: 'dev', files: { ...cloud.files, 'SKILL.md': main('chaoxing', 'Development server') } }
    let available = true
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) => url === customUrl
      ? available ? Response.json(custom) : new Response(null, { status: 503 })
      : Response.json(cloud))
    vi.stubGlobal('fetch', fetcher)
    let mod = await import('../../src/services/agent/websiteRepository')
    await mod.refreshWebsiteRepository(host, true)
    await mod.writeWebsiteRepositorySupplement(host, 'My local notes', '')
    await mod.setWebsiteExperienceUrl(host, customUrl)
    await mod.refreshWebsiteRepository(host, true)
    const original = await mod.readWebsiteRepositoryFile(host, 'SKILL.md')
    expect(original.content).toContain('Development server')
    expect(original.content).toContain('My local notes')
    expect(original.content).not.toContain('Upstream')
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://open.zerrorai.com/v1/website-experience/chaoxing.com', customUrl, customUrl])
    expect(fetcher).toHaveBeenCalledWith(customUrl, expect.objectContaining({ credentials: 'omit', redirect: 'error' }))

    custom = { ...custom, files: { ...custom.files, 'SKILL.md': main('chaoxing', 'Updated over HTTP') } }
    await mod.refreshWebsiteRepository(host, true)
    expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).content).toContain('Updated over HTTP')
    await expect(mod.writeWebsiteRepositorySupplement(host, 'Stale write', { version: original.version })).rejects.toThrow('重新读取')
    vi.resetModules()
    mod = await import('../../src/services/agent/websiteRepository')
    available = false
    expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).content).toContain('Updated over HTTP')
    expect(mod.websiteRepositoryStates[host]).toMatchObject({ customUrl, source: 'http', error: expect.stringContaining('HTTP 503') })
    expect(fetcher.mock.calls.filter(([url]) => url !== customUrl)).toHaveLength(1)

    await mod.setWebsiteExperienceUrl(host, '')
    expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).content).toContain('Upstream')
    expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).supplement).toBe('My local notes')
    await mod.refreshWebsiteRepository(host, true)
    expect(fetcher.mock.calls.filter(([url]) => url !== customUrl)).toHaveLength(2)
  })



  it('can switch an app-managed site to a development server and back', async () => {
    const host = 'example.com'
    const mod = await import('../../src/services/agent/websiteRepository')
    const server = createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/experience.json') {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ...snapshot('example', host), revision: undefined }))
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected a local HTTP port')
      const url = `http://127.0.0.1:${address.port}/experience.json`
      await mod.setWebsiteExperienceUrl(host, url)
      expect(await mod.websiteRepositoryHosts()).toContain(host)
      await mod.writeWebsiteRepositorySupplement(host, 'Keep this note', '')
      await mod.setWebsiteExperienceUrl(host, '')
      expect(await mod.websiteRepositoryHosts()).not.toContain(host)
      await mod.setWebsiteExperienceUrl(host, url)
      expect((await mod.readWebsiteRepositoryFile(host, 'SKILL.md')).supplement).toBe('Keep this note')
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })

  it('refuses unsafe URLs and prevents another site from replacing the active experience', async () => {
    const request = vi.fn(async () => Response.json(snapshot('example', 'example.com')))
    vi.stubGlobal('fetch', request)
    const mod = await import('../../src/services/agent/websiteRepository')
    for (const url of ['file:///tmp/experience.json', 'http://user:password@127.0.0.1/experience.json', 'http:localhost']) {
      await expect(mod.setWebsiteExperienceUrl('chaoxing.com', url)).rejects.toThrow('HTTP')
    }
    expect(request).not.toHaveBeenCalled()
    await expect(mod.setWebsiteExperienceUrl('chaoxing.com', 'http://127.0.0.1/experience.json')).rejects.toThrow('不一致')
    expect(mod.websiteRepositoryStates['chaoxing.com'].customUrl).toBe('')
    expect(storage.saves).not.toHaveBeenCalled()
  })
  it('refreshes official experience through Open and retains local notes when Open is unavailable', async () => {
    const initial = { ...snapshot('chaoxing', 'chaoxing.com'), tools: [], hostApi: 2 }
    const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(initial))
    vi.stubGlobal('fetch', request)
    const mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.websiteRepositoryHosts()).toContain('chaoxing.com')
    await mod.refreshWebsiteRepository('chaoxing.com', true)
    expect(request.mock.calls[0]?.[0]).toBe('https://open.zerrorai.com/v1/website-experience/chaoxing.com')
    expect(storage.download).not.toHaveBeenCalled()
    expect(mod.websiteRepositoryStates['chaoxing.com'].revision).toBe(initial.revision)
    await mod.writeWebsiteRepositorySupplement('chaoxing.com', 'Local note', '')

    request.mockResolvedValueOnce(Response.json({ revision: initial.revision, unchanged: true, hostApi: 2 }))
    await mod.refreshWebsiteRepository('chaoxing.com', true)
    expect(request.mock.calls[1]?.[0]).toBe('https://open.zerrorai.com/v1/website-experience/chaoxing.com?revision=' + initial.revision)

    request.mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '60' } }))
    await mod.refreshWebsiteRepository('chaoxing.com', true)
    const effective = await mod.readWebsiteRepositoryFile('chaoxing.com', 'SKILL.md')
    expect(effective.content).toContain('Upstream')
    expect(effective.content).toContain('Local note')
    expect(mod.websiteRepositoryStates['chaoxing.com'].error).toContain('HTTP 503')
  })
  it.each([['zjooc', 'zjooc.cn'], ['zhihuishu', 'zhihuishu.com'], ['school', 'school.example']])(
    'installs %s on demand and respects deletion across restarts and later visits', async (id, host) => {
      const root = 'https://open.zerrorai.com/v1/website-experience'
      const selected = candidate(id, host)
      const fetcher = vi.fn(async (url: string) => url === root
        ? Response.json({ sites: [{ ...selected.website, ...selected.source }] })
        : Response.json(snapshot(id, host)))
      vi.stubGlobal('fetch', fetcher)
      let mod = await import('../../src/services/agent/websiteRepository')
      expect(await mod.websiteRepositoryHosts()).toEqual(['chaoxing.com'])
      const page = 'https://course.' + host + '/lesson'
      expect(await mod.experienceHostForPage(page)).toBe(host)
      expect(mod.isOpenWebsiteRepository(host)).toBe(true)
      const cleanup = vi.fn()
      await mod.removeWebsiteRepository(host, cleanup)
      expect(cleanup).toHaveBeenCalledOnce()
      vi.resetModules()
      mod = await import('../../src/services/agent/websiteRepository')
      fetcher.mockClear()
      await mod.experienceHostForPage(page)
      expect(await mod.websiteRepositoryHosts()).toEqual(['chaoxing.com'])
      expect(fetcher.mock.calls.every(([url]) => url === root)).toBe(true)
      await mod.importWebsiteRepository(selected)
      expect(await mod.websiteRepositoryHosts()).toContain(host)
      expect(storage.value.removedOpenHosts).not.toContain(host)
    })
  it('reinstalls a removed Open repository for an explicit task while passive visits keep it removed', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const host = 'zjooc.cn'
    const selected = candidate('zjooc', host)
    const runtime = runtimeFixture()
    const cloud = { ...snapshot('zjooc', host), runtime }
    const tools = [{ type: 'function', function: { name: 'browser_site_zjooc__read_catalog', description: runtime.tools[0].description, parameters: runtime.tools[0].parameters } }]
    let fail = false
    const fetcher = vi.fn(async (url: string) => url === root
      ? Response.json({ sites: [{ ...selected.website, ...selected.source }] })
      : fail ? new Response(null, { status: 503 }) : Response.json(cloud))
    vi.stubGlobal('fetch', fetcher)
    let mod = await import('../../src/services/agent/websiteRepository')
    await mod.experienceHostForPage('https://www.zjooc.cn/')
    await mod.removeWebsiteRepository(host)
    vi.resetModules()
    mod = await import('../../src/services/agent/websiteRepository')
    fetcher.mockClear()
    await mod.experienceHostForPage('https://www.zjooc.cn/login')
    expect(mod.hasWebsiteRepository(host)).toBe(false)
    expect(mod.websiteToolsForHost(host)).toEqual([])
    expect(fetcher).not.toHaveBeenCalled()

    // An unavailable source must preserve the uninstall marker and permit an explicit retry.
    fail = true
    await mod.experienceHostForTask('https://www.zjooc.cn/login')
    await expect(mod.installWebsiteExperience('https://www.zjooc.cn/login')).rejects.toThrow('503')
    expect(mod.hasWebsiteRepository(host)).toBe(false)
    expect(storage.value.removedOpenHosts).toContain(host)
    fail = false
    expect(await mod.installWebsiteExperience('https://background.zjooc.cn/login')).toMatchObject({
      ok: true, installed: true, host, revision: cloud.revision, tools: tools.map(tool => tool.function.name),
    })
    expect(mod.isOpenWebsiteRepository(host)).toBe(true)
    expect(mod.websiteToolsForHost(host)).toEqual(tools)
    expect(mod.installedWebsiteRuntimeTool(tools[0].function.name)?.runtime).toEqual(runtime)
    expect(storage.value.removedOpenHosts).not.toContain(host)
    expect(await mod.websiteRepositoryHosts()).toEqual(['chaoxing.com', host])
    expect(fetcher.mock.calls.every(([url]) => url === root || url === root + '/' + host + '')).toBe(true)
  })
  it('reports catalog failure and permits an immediate explicit retry without writing a local replacement', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const host = 'zjooc.cn'
    const selected = candidate('zjooc', host)
    const cloud = { ...snapshot('zjooc', host), runtime: runtimeFixture() }
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async (url: string) => url === root
        ? Response.json({ sites: [{ ...selected.website, ...selected.source }] })
        : Response.json(cloud))
    vi.stubGlobal('fetch', fetcher)
    const mod = await import('../../src/services/agent/websiteRepository')
    await expect(mod.installWebsiteExperience('https://www.zjooc.cn/')).rejects.toThrow('503')
    expect(mod.hasWebsiteRepository(host)).toBe(false)
    expect(mod.websiteToolsForHost(host)).toEqual([])
    expect(await mod.installWebsiteExperience('https://www.zjooc.cn/')).toMatchObject({ installed: true, host })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('reports missing official repositories as failed installations', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sites: [] })))
    const mod = await import('../../src/services/agent/websiteRepository')
    await expect(mod.installWebsiteExperience('https://unknown.example/')).rejects.toThrow('Open 目录中没有')
    expect(mod.hasWebsiteRepository('unknown.example')).toBe(false)
  })
  it('installs only the visited catalog site, shares concurrent requests and refreshes through Open after restart', async () => {
    const root = 'https://open.zerrorai.com/v1/website-experience'
    const host = 'school.example'
    const entry = (id: string, host: string) => ({ id, host, name: id, url: 'https://github.com/owner/' + id, branch: 'main', root: 'skills/' + id })
    const cloud = { ...snapshot('school', host), hostApi: 2 }
    const fetcher = vi.fn(async (url: string) => {
      if (url === root) return Response.json({ sites: [entry('school', host), entry('other', 'other.example')] })
      if (url === root + '/' + host + '') return Response.json(cloud)
      if (url === root + '/' + host + '?revision=' + cloud.revision) return Response.json({ ...cloud, revision: 'b'.repeat(40), files: { ...cloud.files, 'SKILL.md': main('school', 'Updated') } })
      throw new Error('unexpected request ' + url)
    })
    vi.stubGlobal('fetch', fetcher)
    let mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.experienceHostForPage('https://school.example.evil.test/private')).toBe('school.example.evil.test')
    expect(await mod.websiteRepositoryHosts()).not.toContain(host)
    const urls = ['https://portal.school.example/course?token=private', 'https://school.example/']
    expect(await Promise.all(urls.map(mod.experienceHostForPage))).toEqual([host, host])
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([root, root + '/' + host + ''])
    expect(await mod.websiteRepositoryHosts()).not.toContain('other.example')
    await mod.writeWebsiteRepositorySupplement(host, 'Local note', '')
    vi.resetModules()
    mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.experienceHostForPage(urls[0])).toBe(host)
    expect(mod.isOpenWebsiteRepository(host)).toBe(true)
    await mod.refreshWebsiteRepository(host, true)
    const file = await mod.readWebsiteRepositoryFile(host, 'SKILL.md')
    expect(file.content).toContain('Updated')
    expect(file.supplement).toBe('Local note')
    expect(storage.download).not.toHaveBeenCalled()
  })
  it('accepts old removed builtin records and keeps previously installed non-default repositories', async () => {
    storage.value = { version: 2, entries: {}, removedBuiltins: ['chaoxing.com', 'zhihuishu.com'] }
    let mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.websiteRepositoryHosts()).toEqual(['chaoxing.com'])
    await mod.importWebsiteRepository(candidate('zhihuishu', 'zhihuishu.com'))
    await mod.writeWebsiteRepositorySupplement('zhihuishu.com', 'Existing notes', '')
    vi.resetModules()
    mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.websiteRepositoryHosts()).toContain('zhihuishu.com')
    expect((await mod.readWebsiteRepositoryFile('zhihuishu.com', 'SKILL.md')).supplement).toBe('Existing notes')
  })
  it('upgrades the old single-website cache without losing its local notes', async () => {
    const old = snapshot('chaoxing', 'chaoxing.com')
    storage.value = { version: 1, generation: 2, upstream: old, migrated: true,
      fork: { id: 'local', parentRevision: old.revision, updatedAt: 1, files: { 'SKILL.md': main('chaoxing', 'Private local') }, bases: { 'SKILL.md': old.files['SKILL.md'] }, conflicts: [] } }
    const mod = await import('../../src/services/agent/websiteRepository')
    expect((await mod.readWebsiteRepositoryFile('chaoxing.com', 'SKILL.md')).content).toContain('Private local')
    expect(await mod.websiteRepositoryHosts()).toEqual(['chaoxing.com'])
    expect(storage.value.version).toBe(2)
    expect(storage.value.entries['chaoxing.com'].document.supplement).toContain('Private local')
    expect(storage.value.entries['zjooc.cn']).toBeUndefined()
  })
  it('serializes persistence across websites without mixing local edits', async () => {
    const mod = await import('../../src/services/agent/websiteRepository')
    await mod.importWebsiteRepository(candidate('zjooc', 'zjooc.cn'))
    await Promise.all([mod.ensureWebsiteRepository('chaoxing.com'), mod.ensureWebsiteRepository('zjooc.cn')])
    await Promise.all([mod.writeWebsiteRepositoryFile('chaoxing.com', 'SKILL.md', main('chaoxing', 'A local')),
      mod.writeWebsiteRepositoryFile('zjooc.cn', 'SKILL.md', main('zjooc', 'B local'))])
    expect(storage.value.entries['chaoxing.com'].document.supplement).toContain('A local')
    expect(storage.value.entries['zjooc.cn'].document.supplement).toContain('B local')
    expect(storage.saves.mock.calls.every(([name]) => name === 'website_repositories')).toBe(true)
  })
  it('previews without writing, then imports a complete verified package and caches its icon', async () => {
    const selected = candidate(); storage.discover.mockResolvedValue([selected])
    const mod = await import('../../src/services/agent/websiteRepository')
    expect(await mod.previewWebsiteRepository('owner/website')).toEqual([selected])
    expect(storage.saves).not.toHaveBeenCalled()
    await mod.importWebsiteRepository(selected)
    expect(mod.hasWebsiteRepository('example.com')).toBe(true)
    expect(mod.websiteRepositoryStates['example.com'].iconUrl).toBe(selected.icon.dataUrl)
    expect(storage.download.mock.calls[0][0].branch).toBe(selected.revision)
    expect(storage.value.entries['example.com'].configuration.source.branch).toBe('main')
  })
  it('does not replace another source for an existing website or overwrite on invalid imports', async () => {
    const mod = await import('../../src/services/agent/websiteRepository')
    await expect(mod.importWebsiteRepository(candidate('chaoxing', 'chaoxing.com'))).rejects.toThrow('另一仓库')
    expect(storage.download).not.toHaveBeenCalled()
    storage.download.mockResolvedValue({ ...snapshot('example', 'example.com'), icon: undefined })
    await expect(mod.importWebsiteRepository(candidate())).rejects.toThrow('图标无效')
    expect(storage.saves).not.toHaveBeenCalled()
    expect(mod.hasWebsiteRepository('example.com')).toBe(false)
  })
  it('atomically rejects a second concurrent import for the same host', async () => {
    const mod = await import('../../src/services/agent/websiteRepository')
    const first = candidate(), second = { ...candidate(), source: { ...candidate().source, name: 'other', url: 'https://github.com/owner/other' } }
    const results = await Promise.allSettled([mod.importWebsiteRepository(first), mod.importWebsiteRepository(second)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect(storage.value.entries['example.com'].configuration.source.name).toBe('website')
  })
  it('does not register a website if durable import storage fails', async () => {
    const mod = await import('../../src/services/agent/websiteRepository')
    storage.saves.mockImplementationOnce(() => { throw new Error('storage unavailable') })
    await expect(mod.importWebsiteRepository(candidate())).rejects.toThrow('storage unavailable')
    expect(mod.hasWebsiteRepository('example.com')).toBe(false)
    expect(storage.value).toBeNull()
  })
})
