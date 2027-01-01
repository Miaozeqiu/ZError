// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ sessions: [] as any[], invoke: vi.fn(), persist: vi.fn(), refresh: vi.fn(), page: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: state.invoke }))
vi.mock('../../src/services/model/config', () => ({
  modelConfigManager: { ready: Promise.resolve(), getSettings: () => ({ platforms: [
    { id: 'private-id', name: 'local', displayName: '自定义平台', baseUrl: 'https://demo.example' },
    { id: 'official', name: 'DeepSeek', isRemote: true, baseUrl: 'https://api.deepseek.com/v1' },
    { id: 'custom', name: '其他', displayName: '重名' }, { id: 'backup', name: '重名' },
  ] }) },
}))
vi.mock('../../src/services/app/settings', () => ({ settingsManager: { getSettings: () => ({ search: {} }) } }))
vi.mock('../../src/services/agent/chatStore', () => ({ sessions: { get value() { return state.sessions } }, liveSession: (id: string) => state.sessions.find(row => row.id === id), persistSoon: state.persist }))
vi.mock('../../src/services/agent/siteAccounts', () => ({ refreshSiteAccounts: state.refresh }))
vi.mock('../../src/services/browser/appBrowser', () => ({ getBrowserState: state.page }))
vi.mock('../../src/services/agent/websiteIdentity', () => ({ loadWebsiteIdentities: async () => {}, websiteAccountId: (site: string) => site === 'authserver.open.ha.cn' || site === 'https://authserver.open.ha.cn' ? 'menhu.haou.edu.cn' : site.startsWith('https://www.zjooc.cn') ? 'zjooc' : site }))
const context = () => ({ sessionId: 'test', assistantId: 'assistant', abort: new AbortController().signal } as any)
let tool: typeof import('../../src/services/agent/credentialTools').protectCredentials
let redaction: typeof import('../../src/services/security/secretRedaction')
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks()
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
  redaction = await import('../../src/services/security/secretRedaction')
  tool = (await import('../../src/services/agent/credentialTools')).protectCredentials
  state.invoke.mockImplementation(async (name, args) => {
    if (name === 'secure_register') return { references: Object.fromEntries(Object.keys(args.fields).map(field => [field, `{{secret:site/${args.site}/${field}}}`])) }
    if (name === 'secure_redact') return redaction.redactObject(args.value)
    return { ok: true }
  })
  state.sessions = [{ id: 'test', title: '账号 demo-user 登录', contextSummary: { text: '密码为 special "\\ 密码!' }, messages: [
    { id: 'source', role: 'user', content: '请用账号 demo-user 和密码 special "\\ 密码! 登录', steps: [] },
    { id: 'assistant', role: 'assistant', content: '使用 demo-user', steps: [{ arguments: JSON.stringify({ text: 'special "\\ 密码!' }), result: 'demo-user' }] },
  ] }]
})
describe('model-directed credential protection', () => {
  it('成功保存后从已脱敏的原消息重算本地标题，不留下截断的凭据头部', async () => {
    const password = 'fake-literal-' + '1234'.repeat(16)
    const session = state.sessions[0]
    session.messages[0].content = '保存一下 ' + password
    session.title = session.messages[0].content.slice(0, 40)
    session.titleSource = 'local'
    expect(JSON.parse(await tool({ args: { password }, ctx: context(), call: {} as any })).ok).toBe(true)
    expect(session.title).toContain('保存')
    expect(session.title).not.toContain('fake-literal-')
  })

  it('不能从凭据变量和已隐藏提示里截取部分文字重新登记', async () => {
    const source = state.sessions[0].messages[0]
    source.content = '继续 {{secret:site/demo-test/password}} ' + redaction.UNBOUND_SITE_CREDENTIAL
    for (const password of ['secret', 'demo-test', 'password', 'password}} ', '请在目标网站', '安全登录表单']) {
      const result = JSON.parse(await tool({ args: { password }, ctx: context(), call: {} as any }))
      expect(result.ok).toBe(false)
    }
    expect(state.invoke).not.toHaveBeenCalled()
    source.content += ' 这里有另外写出的 demo-test'
    const result = JSON.parse(await tool({ args: { account: 'demo-test' }, ctx: context(), call: {} as any }))
    expect(result.ok).toBe(true)
  })

  it('accepts only the direct user text for the active turn, never history, quotes, jobs or child tasks', async () => {
    const session = state.sessions[0]
    session.messages.unshift({ id: 'old', role: 'user', content: 'archived-value' })
    session.messages[1].modelContent = '引用：quoted-value'
    for (const args of [{ source_message_id: 'old', password: 'archived-value' }, { password: 'quoted-value' },
      { password: 'archived-value' }, { password: 'demo-user', source_message_id: '' }]) {
      expect(JSON.parse(await tool({ args, ctx: context(), call: {} as any })).ok).toBe(false)
    }
    for (const overrides of [{ assistantId: 'stale' }, { parentSessionId: 'test' }, { role: 'explore' }, { jobId: 'job' }]) {
      expect(JSON.parse(await tool({ args: { password: 'demo-user' }, ctx: { ...context(), ...overrides }, call: {} as any })).ok).toBe(false)
    }
    session.messages[1].kind = 'watch'
    expect(JSON.parse(await tool({ args: { password: 'demo-user' }, ctx: context(), call: {} as any })).ok).toBe(false)
    expect(state.invoke).not.toHaveBeenCalled()
  })
  it.each(['', 'http://www.zjooc.cn', 'https://x@www.zjooc.cn', 'about:blank'])('keeps secrets unbound on an unverified active page %s', async url => {
    state.page.mockResolvedValue({ url })
    const ctx = { ...context(), browserId: () => 'tab' }
    const result = JSON.parse(await tool({ args: { site: 'zjooc', account: 'demo-user' }, ctx, call: {} as any }))
    expect(result).toMatchObject({ ok: true, pending: true, references: { account: '{{secret:site/pending-test/account}}' } })
  })
  it('does not accept a wrong-site or wrong-field receipt or mutate chat history on that basis', async () => {
    for (const account of ['{{secret:site/other/account}}', '{{secret:site/zjooc/password}}', '{{secret:model/demo/apiKey}}']) {
      state.invoke.mockResolvedValueOnce({ references: { account } })
      const result = JSON.parse(await tool({ args: { account: 'demo-user', site: 'zjooc' }, ctx: context(), call: {} as any }))
      expect(result.ok).toBe(false)
      expect(state.sessions[0].messages[0].content).toContain('demo-user')
    }
    expect(state.persist).not.toHaveBeenCalled()
  })
  it('不能把隐藏提示登记成新密码', async () => {
    const marker = redaction.UNBOUND_SITE_CREDENTIAL
    state.sessions[0].messages[0].content = `密码 ${marker}`
    const result = JSON.parse(await tool({ args: { site: 'chaoxing', password: marker }, ctx: context(), call: {} as any }))
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('replace_rejected=true') })
    expect(state.invoke).not.toHaveBeenCalled()
  })
  it('当前登录页与模型指定网站冲突时只暂存，不覆盖其他网站的密码', async () => {
    state.page.mockResolvedValue({ url: 'https://www.zjooc.cn/login' })
    const ctx = { ...context(), browserId: () => 'tab' }
    const result = JSON.parse(await tool({ args: { site: 'chaoxing', password: 'special "\\ 密码!' }, ctx, call: {} as any }))
    expect(result).toMatchObject({ ok: true, pending: true, references: { password: '{{secret:site/pending-test/password}}' } })
    expect(result.hint).toContain('不一致')
    expect(state.invoke).toHaveBeenCalledWith('secure_register', { site: 'pending-test', fields: { password: 'special "\\ 密码!' } })
    expect(JSON.stringify(state.sessions)).not.toContain('special')
  })

  it('缺少当前浏览器时不向模型指定的网站覆盖已有凭据', async () => {
    const result = JSON.parse(await tool({ args: { site: 'zjooc', account: 'demo-user' }, ctx: context(), call: {} as any }))
    expect(result).toMatchObject({ ok: true, pending: true, references: { account: '{{secret:site/pending-test/account}}' } })
  })

  it.each([
    ['自定义平台', 'private-id', '{{secret:model/private-id/apiKey}}'],
    ['private-id', 'private-id', '{{secret:model/private-id/apiKey}}'],
    ['deepseek', 'official', '{{secret:search/deepseekApiKey}}'],
    ['search/tavily', 'search/tavily', '{{secret:search/tavilyApiKey}}'],
  ])('本机解析精确的平台名称或标识并校验回执 %s', async (provider_id, provider, api_key) => {
    state.invoke.mockResolvedValueOnce({ references: { api_key } })
    const result = JSON.parse(await tool({ args: { provider_id, api_key: 'demo-user' }, ctx: context(), call: {} as any }))
    expect(state.invoke).toHaveBeenCalledWith('secure_register_api', { provider, value: 'demo-user' })
    expect(result).toMatchObject({ ok: true, references: { api_key } })
    expect(JSON.stringify(result)).not.toContain('demo-user')
  })
  it.each(['', '重名', '自定义', 'missing', 'search/unsupported'])('不猜测 API Key 平台或模糊匹配 %s', async provider_id => {
    const result = JSON.parse(await tool({ args: { provider_id, api_key: 'demo-user' }, ctx: context(), call: {} as any }))
    expect(result.ok).toBe(false)
    expect(state.invoke).not.toHaveBeenCalled()
  })
  it.each(['search/tavily', 'private-id'])('其他平台的合法变量不能充当登记回执 %s', async provider_id => {
    state.invoke.mockResolvedValueOnce({ references: { api_key: '{{secret:search/apiKey}}' } })
    const result = JSON.parse(await tool({ args: { provider_id, api_key: 'demo-user' }, ctx: context(), call: {} as any }))
    expect(result.ok).toBe(false)
    expect(state.persist).not.toHaveBeenCalled()
  })

  it('与当前网站一致时仍能保护新密码并绑定正确网站', async () => {
    state.page.mockResolvedValue({ url: 'https://www.zjooc.cn/login' })
    const result = JSON.parse(await tool({ args: { site: 'zjooc', password: 'special "\\ 密码!' }, ctx: { ...context(), browserId: () => 'tab' }, call: {} as any }))
    expect(result).toMatchObject({ ok: true, pending: false, references: { password: '{{secret:site/zjooc/password}}' } })
  })
  it('registers exact user-provided values and rewrites all history copies without changing session identity', async () => {
    const original = state.sessions[0]
    state.page.mockResolvedValue({ url: 'https://authserver.open.ha.cn/login' })
    const result = JSON.parse(await tool({ args: { source_message_id: 'source', site: 'authserver.open.ha.cn', account: 'demo-user', password: 'special "\\ 密码!' }, ctx: { ...context(), browserId: () => 'tab' }, call: {} as any }))
    expect(result.ok).toBe(true)
    expect(result.references.password).toBe('{{secret:site/menhu.haou.edu.cn/password}}')
    expect(state.sessions[0]).toBe(original)
    expect(JSON.stringify(state.sessions)).not.toContain('demo-user')
    expect(JSON.stringify(state.sessions)).not.toContain('special')
    expect(JSON.parse(state.sessions[0].messages[1].steps[0].arguments).text).toBe(result.references.password)
    expect(JSON.stringify(result)).not.toContain('special')
    expect(state.persist).toHaveBeenCalledWith(true)
  })
  it('rejects invented values and assistant/web content as a credential source', async () => {
    for (const args of [{ source_message_id: 'assistant', password: 'demo-user' }, { source_message_id: 'source', password: 'not-in-original' }]) {
      const result = JSON.parse(await tool({ args, ctx: context(), call: {} as any }))
      expect(result.ok).toBe(false)
    }
    expect(state.invoke).not.toHaveBeenCalled()
  })
  it('does not replace history or claim success when secure persistence fails', async () => {
    state.invoke.mockRejectedValue(new Error('Keychain locked'))
    await expect(tool({ args: { site: 'zjooc', password: 'special "\\ 密码!' }, ctx: context(), call: {} as any })).rejects.toThrow('Keychain locked')
    expect(state.sessions[0].messages[0].content).toContain('special')
    expect(state.persist).not.toHaveBeenCalled()
  })
  it('stores unidentified website credentials as unbound, non-fillable references', async () => {
    const result = JSON.parse(await tool({ args: { account: 'demo-user' }, ctx: context(), call: {} as any }))
    expect(result.references.account).toBe('{{secret:site/pending-test/account}}')
    expect(result.hint).toContain('关联')
  })
})
