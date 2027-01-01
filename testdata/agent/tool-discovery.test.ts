import { expect, it, vi } from 'vitest'
import { estimateContextTokens } from '../../src/services/model/contextBudget'
import { availableAgentTools, assembleAgentTools } from '../../src/services/agent/tools'
import { LOAD_AGENT_TOOLS, loadAgentTools, modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { browserWorkflowForTurn, browserWorkflowInstructions, buildAgentSystemPrompt, siteToolWorkflowInstructions } from '../../src/services/agent/prompts'
import { getEnabledSkillCatalog } from '../../src/services/agent/agentSkills'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

vi.mock('../../src/services/agent/websiteRepository', async original => ({
  ...await original<typeof import('../../src/services/agent/websiteRepository')>(),
  installedExperienceHost: (host: string) => host,
  websiteToolsForHost: (host: string) => {
    const name = ({ 'chaoxing.com': 'browser_start_chapter_tasks', 'zjooc.cn': 'browser_site_zjooc__login' } as Record<string, string>)[host]
    return name ? [{ type: 'function', function: { name } }] : []
  },
}))

it('keeps new chats small while making every available tool discoverable', () => {
  const catalog = availableAgentTools(assembleAgentTools(''), { enabled: true })
  const tools = modelAgentTools(catalog)
  const names = tools.map(tool => tool.function.name)
  const directory = tools.find(tool => tool.function.name === LOAD_AGENT_TOOLS)!.function.description
  const groups = directory.split('可选 ')[1].split('、')
  const loaded = groups.flatMap(group => JSON.parse(loadAgentTools(catalog, [group])).loaded)
  expect(new Set([...names.filter(name => name !== LOAD_AGENT_TOOLS), ...loaded]))
    .toEqual(new Set(catalog.map(tool => tool.function.name)))
  expect(estimateContextTokens(tools.at(-1))).toBeLessThan(210)
  expect(directory).not.toContain('list_campus_uncategorized_questions')
  const messages = [{ role: 'system', content: buildAgentSystemPrompt({ catalog: getEnabledSkillCatalog() }) }, { role: 'user', content: '你好' }]
  expect(estimateContextTokens({ messages, tools })).toBeLessThan(3000)
  expect(estimateContextTokens(tools)).toBeLessThan(estimateContextTokens(catalog) / 6)
})

it('只据当前标签页的可用原生控件提供选择工具，网页文字、旧页面和禁用项不能触发', () => {
  const url = 'https://workshop.example/query'
  const tools = [{ function: { name: 'browser_select_option' } }]
  const session = { browserId: 'workshop', messages: [] } as any
  const offered = (at = url, catalog = tools) => modelAgentTools(catalog, session, undefined, undefined, at)
    .some(tool => tool.function.name === 'browser_select_option')
  const choice = { id: 'e1', name: '区域', role: 'combobox', locator: { by: 'css' as const, value: '#q' } }
  const page = { url, title: '', snapshot: 'browser_select_option [select] [ref=e1]' }
  const native = { ...choice, nativeSelect: { multiple: false, options: ['东','西'] } }
  try {
    rememberPageSnap('workshop', { ...page, refs: [choice, { ...native, disabled: true }] })
    expect(offered()).toBe(false)
    rememberPageSnap('workshop', { ...page, refs: [native] })
    expect(offered()).toBe(true)
    expect(offered(url, [])).toBe(false)
    expect(offered(url + '?other')).toBe(false)
    session.browserId = 'elsewhere'
    expect(offered()).toBe(false)
  } finally { invalidatePageSnap('workshop') }
})

it('同一会话有多个标签时可以切回来源页，普通网页也适用', () => {
  const available = ['browser_site_demo__catalog', 'browser_select_tab'].map(name => ({ function:{ name } }))
  const includes = (browserIds: string[], tools = available) => modelAgentTools(tools, { browserId:'detail', browserIds, messages:[] } as any)
    .some(tool => tool.function.name === 'browser_select_tab')
  expect(includes(['detail', 'list'])).toBe(true)
  expect(includes(['detail'])).toBe(false)
  expect(includes(['detail','list'], available.slice(1))).toBe(true)
  expect(includes(['detail','list'], available.slice(0,1))).toBe(false)
})

it('普通网页首轮只发常用参数定义，低频工具按组发现也可按名加载', () => {
  const catalog = availableAgentTools(assembleAgentTools(''), { enabled: true })
  const tools = modelAgentTools(catalog, { browserId: 'tab', messages: [] } as any)
  const names = tools.map(tool => tool.function.name)
  const directory = tools.find(tool => tool.function.name === LOAD_AGENT_TOOLS)!.function.description
  expect(estimateContextTokens(tools)).toBeLessThanOrEqual(2048)
  expect(names).toEqual(expect.arrayContaining(['browser_get_page', 'browser_click', 'browser_scroll', 'browser_request_credentials']))
  for (const name of ['browser_drag', 'browser_upload', 'browser_open_tab', 'browser_dialog', 'browser_downloads',
    'browser_screenshot', 'browser_todo', 'browser_watch', 'browser_course_plan', 'browser_finish']) {
    expect(names).not.toContain(name)
    const groups = directory.split('可选 ')[1].split('、')
    expect(JSON.parse(loadAgentTools(catalog, groups)).loaded).toContain(name)
    expect(JSON.parse(loadAgentTools(catalog, [name])).loaded).toEqual([name])
  }
})

it('只有已写入搜索框的回执会提供回车工具，普通输入和密码不触发', () => {
  const tools = assembleAgentTools('')
  const shown = (result: object) => modelAgentTools(tools, {
    browserId: 'tab', messages: [{ role: 'assistant', status: 'streaming', steps: [
      { kind: 'tool', name: 'browser_type', status:'done', result: JSON.stringify(result) },
    ] }],
  } as any).map(t => t.function.name)
  expect(shown({ ok:true, filled:true, searchField:true })).toContain('browser_press')
  expect(shown({ ok:true, filled:true, protectedSnapshot:true })).not.toContain('browser_press')
  expect(shown({ ok:false, searchField:true })).not.toContain('browser_press')
})

it('凭据、待核验操作和视频监控按进度提供后续工具，移除后不再提供', () => {
  const catalog = assembleAgentTools('')
  const active = { role: 'assistant', status: 'streaming', steps: [] as any[], run: { operations: [] as any[] } }
  const session = { browserId: 'tab', messages: [active] } as any
  const names = (tools = catalog) => modelAgentTools(tools, session).map(tool => tool.function.name)
  expect(names()).not.toContain('browser_set_checked')
  expect(names()).not.toContain('browser_verify_operation')
  active.steps.push({ kind: 'tool', name: 'browser_request_credentials', status: 'done' })
  expect(names()).toContain('browser_set_checked')
  active.run.operations.push({ state: 'uncertain' })
  expect(names()).toContain('browser_verify_operation')
  active.steps.push({ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: loadAgentTools(catalog, ['browser_watch']) })
  expect(names()).toEqual(expect.arrayContaining(['browser_watch', 'browser_finish']))
  expect(names(catalog.filter(tool => tool.function.name !== 'browser_watch'))).not.toContain('browser_watch')
})

it('已核实普通页面后折叠主页入口，保留发现路径和显式加载', () => {
  const home = 'browser_home_shortcuts'
  const url = 'https://timetable.example/info'
  const catalog = assembleAgentTools('')
  const active = { role: 'assistant', status: 'streaming', steps: [] as any[] }
  const user = { role: 'user', content: '周末几点开船？' }
  const session = { browserId: 'port', messages: [user, active] } as any
  const names = () => modelAgentTools(catalog, session, undefined, undefined, url).map(tool => tool.function.name)
  expect(names()).toContain(home)
  const read = { kind: 'tool', id: 'read', name: 'browser_get_page', status: 'done',
    result: JSON.stringify({ url, snapshot: '发船时间', observation_id: 'read', observed_browser_id: 'port', observed_at: Date.now() }) }
  active.steps.push({ ...read, id: 'different' })
  expect(names()).toContain(home)
  active.steps.push(read)
  expect(names()).not.toContain(home)
  const menu = modelAgentTools(catalog, session, undefined, undefined, url).find(t => t.function.name === LOAD_AGENT_TOOLS)
  expect(menu?.function.description).toContain(home)
  active.steps.push({ kind: 'tool', name: 'browser_get_page', status: 'done', result: JSON.stringify({ ok: false, url, snapshot: '上次快照' }) })
  expect(names()).toContain(home)
  active.steps.pop()
  active.steps.push({ kind: 'tool', name: 'browser_select_tab', status: 'done', result: '{"ok":true}' })
  expect(names()).toContain(home)
  active.steps.pop()
  user.content = '从导航快捷入口里找下一个站点'
  expect(names()).not.toContain(home)
  user.content = '周末几点开船？'
  active.steps.push({ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: loadAgentTools(catalog, [home]) })
  expect(names()).toContain(home)
})

it('可靠的同页展开和读取回执只改变查找提示，跨站和搜索能力仍可用', () => {
  const url = 'https://desk.example/notice'
  const catalog = availableAgentTools(assembleAgentTools(''), { enabled: true })
  const content = '只查看公告，几点开始？'
  const user = { role: 'user', content }
  const proof = { call: 'view', ref: 'e1', browserId: 'info', at: Date.now(), revealed: true }
  const result = (disclosure: object) => JSON.stringify({ ok: true, url, snapshot: '最新安排', disclosure })
  const click = { kind: 'tool', id: 'view', name: 'browser_click', status: 'done',
    arguments: '{"ref":"e1"}', result: result(proof) }
  const active = { role: 'assistant', status: 'streaming', steps: [click] as any[], todos: [] as any[], run: {} as any }
  const session = { browserId: 'info', messages: [user, active] } as any
  const visible = () => modelAgentTools(catalog, session, undefined, undefined, url)
  const names = () => visible().map(tool => tool.function.name)
  const menu = () => visible().find(t => t.function.name === LOAD_AGENT_TOOLS)?.function.description
  expect(names()).toEqual(expect.arrayContaining(['browser_click', 'browser_find', 'browser_get_page', 'browser_scroll', 'browser_finish', LOAD_AGENT_TOOLS]))
  const findHint = () => visible().find(tool => tool.function.name === 'browser_find')?.function.description
  expect(names()).toContain('browser_navigate')
  expect(names()).toContain('web_search')
  expect(menu()).toContain('页面观察')
  expect(menu()).toContain('网站经验')
  expect(findHint()).toContain('不重复查找')
  const again = { kind: 'tool', id: 'read', name: 'browser_get_page', status: 'done',
    result: JSON.stringify({ url, snapshot: '最新安排', observed_at: Date.now(), observed_browser_id: 'info', observation_id: 'read' }) }
  active.steps.push(again)
  expect(findHint()).toContain('不重复查找')
  active.steps.push({ ...again, id: 'changed', result: JSON.stringify({ url, snapshot: '加载中', busy: true }) })
  expect(findHint()).not.toContain('不重复查找')
  active.steps.splice(1)
  const loaded = loadAgentTools(catalog, ['browser_navigate', 'browser_site_graph'])
  active.steps.push({ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: loaded })
  expect(names()).toEqual(expect.arrayContaining(['browser_navigate', 'browser_site_graph']))
  active.steps.pop()

  for (const patch of [{ revealed: false }, { browserId: 'old' }, { at: Date.now() - 130_000 }, { call: 'wrong' }, { ref: 'e2' }]) {
    click.result = result({ ...proof, ...patch })
    expect(findHint()).not.toContain('不重复查找')
    expect(names()).toContain('browser_navigate')
    expect(menu()).toContain('网站经验')
  }
  click.result = result(proof)
  for (const text of ['只查看公告，再联网搜索核对', '查看公告并提交报名', '只查看网站图谱']) {
    user.content = text
    expect(names()).toContain('web_search')
    expect(menu()).toContain('网站经验')
  }
  user.content = content
  active.todos = [{ status: 'pending' }]
  expect(findHint()).not.toContain('不重复查找')
  active.todos = []
  active.run.needsObservation = true
  expect(findHint()).not.toContain('不重复查找')
  active.run = { operations: [{ state: 'uncertain' }] }
  expect(findHint()).not.toContain('不重复查找')
})

it('只读查询仅剩用户排除的操作时聚焦本页，仍可读取缺项或打开未排除的详情', () => {
  const url = 'https://records.example/list'
  const catalog = availableAgentTools(assembleAgentTools(''), { enabled: true })
  const first = { role: 'user', id: 'goal', content: '只看文字，查一下这条记录的编号，别提交' }
  const read = { kind: 'tool', id: 'read', name: 'browser_get_page', status: 'done',
    result: JSON.stringify({ url, snapshot: '记录', observed_at: Date.now(), observed_browser_id: 'list', observation_id: 'read' }) }
  const active = { id: 'answer', role: 'assistant', status: 'streaming', steps: [read], run: { goalMessageId: 'goal', recoveredFrom: 'prior' } }
  const session = { browserId: 'list', messages: [first, { id: 'prior', role: 'assistant', steps: [] },
    { role: 'user', content: '接着查' }, active] } as any
  const names = () => modelAgentTools(catalog, session, undefined, undefined, url).map(tool => tool.function.name)
  const button = { id: 'e1', role: 'button', name: '提交', locator: { by: 'css' as const, value: '#save' } }
  const page = { url, title: '', snapshot: '记录', refs: [button] }
  const findHelp = () => modelAgentTools(catalog, session, undefined, undefined, url)
    .find(tool => tool.function.name === 'browser_find')?.function.description
  const directory = () => modelAgentTools(catalog, session, undefined, undefined, url)
    .find(tool => tool.function.name === LOAD_AGENT_TOOLS)?.function.description
  try {
    const initial = findHelp()
    expect(names()).toContain('browser_navigate')
    rememberPageSnap('list', page)
    expect(names()).toEqual(expect.arrayContaining(['browser_get_page', 'browser_find', 'browser_scroll', LOAD_AGENT_TOOLS]))
    expect(findHelp()).toContain('不重复查找')
    expect(directory()).toContain('仅凭文字')
    expect(directory()).not.toContain('页面操作')
    expect(names()).not.toContain('browser_click')
    expect(names()).toContain('browser_navigate')
    expect(names()).toContain('web_search')
    first.content += '，再联网搜索'
    expect(names()).toContain('web_search')
    first.content = '只看文字，别提交'
    rememberPageSnap('list', { ...page, refs: [button, { ...button, id: 'e2', name: '查看详情' }] })
    expect(findHelp()).toBe(initial)
    expect(findHelp()).toContain('不重复查找')
    expect(directory()).not.toContain('仅凭文字')
    expect(names()).toContain('browser_click')
    expect(names()).toContain('browser_navigate')
  } finally { invalidatePageSnap('list') }
})

it('新对话未打开网页也能直接查询首页入口，不必先加载工具或搜索网址', () => {
  const tools = modelAgentTools(assembleAgentTools(''))
  expect(validateToolCall(tools, { name: 'browser_home_shortcuts', arguments: '{"action":"list"}' })).toBeUndefined()
  const prompt = buildAgentSystemPrompt()
  expect(prompt).toContain('先用 browser_home_shortcuts(action=list)')
  expect(prompt).toContain('包含文件夹内的网站')
  expect(prompt).toContain('都没有可用地址时再 web_search')
})

it('rejects disabled tools at lookup time and excludes them after a settings change', () => {
  const catalog = assembleAgentTools('', 'chaoxing.com')
  const denied = availableAgentTools(catalog, { enabled: false })
  const names = ['web_search', 'browser_start_chapter_tasks']
  expect(JSON.parse(loadAgentTools(denied, names))).toMatchObject({
    loaded: ['browser_start_chapter_tasks'], unavailable: ['web_search'],
  })
  const session = { browserId: 'tab', messages: [{ role: 'assistant', status: 'streaming',
    steps: [{ name: LOAD_AGENT_TOOLS, status: 'done', result: JSON.stringify({ loaded: names }) }] }] }
  const tools = modelAgentTools(denied, session as any).map(tool => tool.function.name)
  expect(tools).not.toContain('web_search')
  expect(tools).toContain('browser_start_chapter_tasks')
})

it('offers the follow-up login tool after the host detects an image captcha', () => {
  const session = { browserId: 'tab', messages: [{ role: 'assistant', status: 'streaming', steps: [{
    kind: 'tool', name: 'browser_site_zjooc__login', status: 'done', result: '{"ok":true,"result":{"status":"captcha","captchaImage":"[attached]"}}',
  }] }] }
  const names = modelAgentTools(assembleAgentTools('', 'zjooc.cn'), session as any).map(tool => tool.function.name)
  expect(names).toContain('browser_site_zjooc__login')
})

it('普通网页的现场提示聚焦当前页面的可见结果，保留写入边界和主动请求的站点指导', () => {
  const tools = assembleAgentTools('')
  const page = { url: 'https://fixture.example/notes', text: '查周日的安排，告诉我几点集合' }
  const steps = [{ name: 'browser_click', status: 'done' }]
  const plain = browserWorkflowForTurn(tools, steps, page)
  expect(plain).toContain('展开')
  expect(plain).toContain('直接回答')
  expect(plain).toContain('effect="accept_terms"')
  expect(plain).not.toMatch(/site-learn|read_agent_skill|references\/|课时|视频监控/)
  expect(browserWorkflowForTurn(tools, [{ name: 'browser_select_option', status: 'done' }], page)).toContain('effect="draft"')
  for (const action of ['browser_request_credentials', 'install_website_repository', 'browser_watch', 'browser_site_graph']) {
    expect(browserWorkflowForTurn(tools, [...steps, { name: action }], page), action).toBe(browserWorkflowInstructions)
  }
  expect(browserWorkflowForTurn(tools, [{ name: 'read_agent_skill', arguments: '{"skill_id":"site-learn"}' }], page)).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [{ name: 'read_agent_skill', arguments: '{"skill_id":"app-help"}' }], page)).toBe(plain)
  expect(browserWorkflowForTurn(tools, [{ name: 'browser_navigate', result: '{"website_experience":{"status":"failed"}}' }], page)).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn([{ function: { name: 'browser_site_demo__read' } }], [], page)).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [], { ...page, url: 'https://i.chaoxing.com/base' })).toBe(browserWorkflowInstructions)
})

it('普通网页的现有同名候选交给用户消歧，不把安装经验当作前置条件', () => {
  const available = assembleAgentTools('')
  const session = { browserId: 'owned-tab', messages: [
    { role: 'user', content: '打开导论' },
    { role: 'assistant', status: 'streaming', steps: [
      { kind: 'tool', id: 'catalog', name: 'browser_get_page', status: 'done', result: JSON.stringify({
        url: 'https://catalog.example.org/list', observation_id: 'catalog', observed_at: Date.now(),
        observed_browser_id: 'owned-tab', snapshot: '南校区 导论 北校区 导论' }) },
    ] },
  ] } as any
  const page = 'https://catalog.example.org/list'
  const names = () => modelAgentTools(available, session, undefined, undefined, page).map(t => t.function.name)
  expect(names()).toContain('browser_click')
  expect(names()).toContain('browser_get_page')
  expect(names()).not.toContain('install_website_repository')
  expect(names()).toContain('read_agent_skill')
  expect(names()).not.toContain('read_agent_skill_file')
  expect(names()).toContain(LOAD_AGENT_TOOLS)
  const load = loadAgentTools(available, ['网站经验', '技能'])
  session.messages[1].steps.push({ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: load })
  expect(names()).toContain('install_website_repository')
  expect(names()).toContain('read_agent_skill')
  expect(names()).toContain('read_agent_skill_file')
})

it('按控件或按文字点击时都能区分暂存、最终提交和协议确认', () => {
  const tools = assembleAgentTools('')
  for (const name of ['browser_click', 'browser_click_text']) {
    const params = tools.find(t => t.function.name === name)!.function.parameters as any
    const effect = params.properties.effect
    expect(effect?.enum).toEqual(['interact', 'draft', 'submit', 'accept_terms'])
    for (const key of effect.enum) expect(effect.description).toContain(key)
    expect(effect.description).toMatch(/保存|暂存/)
    expect(effect.description).toContain('提交')
    expect(effect.description).toContain('协议')
  }
})

it('普通网页首轮允许直接选择技能，不依赖用户要求的语言或措辞', () => {
  const available = assembleAgentTools('')
  const page = 'https://forms.example.org/card'
  const names = (content: string) => modelAgentTools(available, { browserId: 'owned-tab', messages: [] } as any,
    { content }, undefined, page).map(t => t.function.name)
  const save = names('修改卡片，保存一次后刷新核实。')
  expect(save).toEqual(expect.arrayContaining(['browser_click', 'browser_type', LOAD_AGENT_TOOLS]))
  expect(save).toContain('read_agent_skill')
  expect(save).toContain('read_agent_skill_file')
  for (const task of ['修改卡片并记住这个入口', '请记录操作步骤', '帮我更新网站经验', 'remember how to do this']) {
    expect(names(task)).toEqual(save)
  }
})

it('登录、明确安装、已知站点以及导航安装失败时仍可立即使用经验工具', () => {
  const available = assembleAgentTools('')
  const hasInstall = (text: string, url: string, status?: string) => {
    const session = { browserId: 'tab', messages: [{ role: 'user', content: text },
      { role: 'assistant', status: 'streaming', steps: status ? [{ kind: 'tool', name: 'browser_navigate',
        status: 'done', result: JSON.stringify({ website_experience: { status } }) }] : [] }] }
    return modelAgentTools(available, session as any, undefined, undefined, url).some(t => t.function.name === 'install_website_repository')
  }
  const page = 'https://catalog.example.org/list'
  expect(hasInstall('请登录', page)).toBe(true)
  expect(hasInstall('安装本站适配包', page)).toBe(true)
  expect(hasInstall('查我的课程', 'https://i.chaoxing.com/base')).toBe(true)
  expect(hasInstall('打开我的记录', page, 'error')).toBe(true)
  expect(hasInstall('打开我的记录', page, 'unavailable')).toBe(true)
  expect(hasInstall('打开我的记录', page)).toBe(true)
})

it('已在网页中的登录任务首轮即可请求安装经验，而非等待用户明确要求安装', () => {
  const tools = modelAgentTools(assembleAgentTools(''), { browserId: 'owned-tab', messages: [] } as any)
  expect(validateToolCall(tools, { name: 'install_website_repository', arguments: '{}' })).toBeUndefined()
  expect(tools.some(tool => tool.function.name === 'read_agent_skill_file')).toBe(true)
  const prompt = buildAgentSystemPrompt({ topics: new Set(['navigation']) })
  expect(prompt).toContain('install_website_repository')
  expect(prompt).toContain('普通网页')
  expect(prompt).not.toContain('未安装时主动 install_website_repository')
})

it('普通输入常驻，悬停、按键和等待按现场或显式加载提供，不按用户措辞猜测', () => {
  const available = assembleAgentTools('')
  const session = { messages: [] as any[], browserId: undefined as string | undefined }
  expect(modelAgentTools(available, session as any).some(tool => tool.function.name === 'browser_type')).toBe(false)
  session.messages.push({ role: 'user', content: '悬停后输入，按下回车再等待' })
  session.browserId = 'new-browser-in-this-turn'
  const before = modelAgentTools(available, session as any)
  const gestures = ['browser_hover', 'browser_press', 'browser_wait']
  expect(before.map(tool => tool.function.name)).toContain('browser_type')
  expect(before.some(tool => gestures.includes(tool.function.name))).toBe(false)
  session.messages[0].content = 'Find a waiter at the welcome center, read the hovercraft details'
  expect(modelAgentTools(available, session as any).some(tool => gestures.includes(tool.function.name))).toBe(false)
  const receipt = loadAgentTools(available, gestures)
  session.messages.push({ role: 'assistant', status: 'streaming', steps: [{ name: LOAD_AGENT_TOOLS, kind: 'tool', status: 'done', result: receipt }] })
  const tools = modelAgentTools(available, session as any)
  for (const [name, args] of [
    ['browser_type', { ref: 'e1', text: '合成搜索词' }],
    ['browser_hover', { ref: 'e2' }],
    ['browser_press', { key: 'Enter' }],
    ['browser_wait', { seconds: 1 }],
  ] as const) expect(validateToolCall(tools, { name, arguments: JSON.stringify(args) })).toBeUndefined()
  expect(validateToolCall(tools, { name: 'unregistered_tool', arguments: '{}' })).toContain('无此工具')
  expect(modelAgentTools(available.filter(tool => tool.function.name !== 'browser_type'), session as any)
    .some(tool => tool.function.name === 'browser_type')).toBe(false)
})

it('retains loaded website tools on the next user turn and after reopening a conversation', () => {
  const catalog = assembleAgentTools('', 'zjooc.cn')
  const session = { messages: [
    { role: 'assistant', status: 'done', steps: [{ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: '{"loaded":["browser_site_zjooc__login"]}' }] },
    { role: 'user', status: 'done', steps: [] },
    { role: 'assistant', status: 'streaming', steps: [] },
  ] }
  const tools = modelAgentTools(catalog, JSON.parse(JSON.stringify(session)))
  expect(tools.map(tool => tool.function.name)).toContain('browser_site_zjooc__login')
  expect(validateToolCall(tools, { name: 'browser_site_zjooc__login', arguments: '{}' })).toBeUndefined()
  const removed = catalog.filter(tool => tool.function.name !== 'browser_site_zjooc__login')
  expect(modelAgentTools(removed, session as any).map(tool => tool.function.name)).not.toContain('browser_site_zjooc__login')
})

it('当前站点的编译工具直接提供参数，并拒绝未安装工具', () => {
  const tools = modelAgentTools(assembleAgentTools('', 'zjooc.cn'))
  expect(validateToolCall(tools, { name: 'browser_site_zjooc__login', arguments: '{}' })).toBeUndefined()
  expect(validateToolCall(tools, { name: 'unregistered_tool', arguments: '{}' })).toContain('无此工具')
})

it('有站点工具时按需提供高级浏览器操作，网页观察与安全交互仍可直接使用', () => {
  const catalog = assembleAgentTools('', 'zjooc.cn')
  const session = { browserId: 'tab', messages: [] } as any
  const tools = modelAgentTools(catalog, session)
  const names = tools.map(tool => tool.function.name)
  expect(names).toEqual(expect.arrayContaining(['browser_site_zjooc__login', 'browser_get_page', 'browser_request_credentials', 'browser_set_checked', 'browser_verify_operation']))
  expect(names).not.toContain('browser_drag')
  expect(names).not.toContain('browser_upload')
  const receipt = loadAgentTools(catalog, ['browser_upload'])
  session.messages.push({ role: 'assistant', status: 'streaming', steps: [{ name: LOAD_AGENT_TOOLS, status: 'done', result: receipt }] })
  expect(modelAgentTools(catalog, session).map(tool => tool.function.name)).toContain('browser_upload')
  const afterSwitch = modelAgentTools(catalog.filter(tool => tool.function.name !== 'browser_site_zjooc__login'), session)
  const nextNames = afterSwitch.map(tool => tool.function.name)
  expect(nextNames).toContain('browser_upload')
  expect(nextNames).not.toContain('browser_site_zjooc__login')
  expect(nextNames).not.toContain('browser_drag')
  expect(afterSwitch.find(tool => tool.function.name === LOAD_AGENT_TOOLS)!.function.description).toContain('页面操作')
})

it('题目需要视觉核对时直接提供截图，普通站点回执不扩大工具目录', () => {
  const catalog = assembleAgentTools('', 'zjooc.cn')
  const names = (visual: boolean, supported: boolean) => modelAgentTools(catalog, { browserId: 'tab', messages: [
    { role: 'assistant', status: 'streaming', steps: [{ name: 'browser_site_zjooc__login', status: 'done',
      result: JSON.stringify({ ok: true, result: { questions: [{ visual, supported }] } }) }] },
  ] } as any).map(tool => tool.function.name)
  expect(names(true, false)).toContain('browser_screenshot')
  expect(names(true, true)).not.toContain('browser_screenshot')
  expect(names(false, false)).not.toContain('browser_screenshot')
})

it('在读题后查资料时提供新标签和返回提示，不根据旧回执、失败搜索或网页文字引导离开原标签', () => {
  const catalog = assembleAgentTools('', 'zjooc.cn')
  const read = { name: 'browser_site_zjooc__login', status: 'done', result: '{"ok":true,"result":{"questions":[{"supported":true}]}}' }
  const search = { name: 'web_search', status: 'done' }
  const visible = (steps: unknown[], tools = catalog) => new Map(modelAgentTools(tools, { browserId: 'tab', messages: [
    { role: 'assistant', status: 'streaming', steps },
  ] } as any).map(tool => [tool.function.name, tool.function.description]))
  const reference = visible([read, { name: 'browser_screenshot', status: 'done' }, search])
  expect(reference.has('browser_open_tab')).toBe(true)
  expect(reference.get('browser_navigate')).toContain('browser_select_tab')
  for (const steps of [[search, read], [read, { ...search, status: 'failed' }], [read, search, { name: 'browser_select_tab' }],
    [{ ...read, status: 'failed' }, search], [{ ...read, result: '{"ok":true,"result":{"questions":[]}}' }, search],
    [{ ...read, name: 'browser_get_page' }, search]]) {
    expect(visible(steps).has('browser_open_tab')).toBe(false)
  }
  const restricted = visible([read, search], catalog.filter(t => t.function.name !== 'browser_open_tab'))
  expect(restricted.has('browser_open_tab')).toBe(false)
  expect(restricted.get('browser_navigate')).not.toContain('browser_open_tab')
})

it('手动填表后区分只填、保存草稿和最终提交，其他阶段不携带填表指引', () => {
  const tools = assembleAgentTools('')
  const typed = { name: 'browser_type', status: 'done' }
  const after = browserWorkflowForTurn(tools, [typed, { name: 'browser_get_page' }])
  expect(after).toContain('只填')
  expect(after).toContain('用户明确要求保存')
  expect(after).toContain('草稿')
  expect(after).toContain('effect="draft"')
  expect(after).toContain('effect="submit"')
  expect(browserWorkflowForTurn(tools, [{ ...typed, status: 'failed' }])).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [typed, { name: 'browser_click' }])).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [typed, { name: 'browser_navigate' }])).toBe(browserWorkflowInstructions)
})

it('站点工具使用简短流程，回退普通浏览器操作时恢复完整流程', () => {
  const tools = assembleAgentTools('', 'zjooc.cn')
  const packageCall = { name: 'browser_site_zjooc__login' }
  expect(browserWorkflowForTurn(tools, [packageCall])).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [packageCall, { name: 'browser_todo' }])).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [{ name: 'browser_navigate' }, { name: 'browser_get_state' }])).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [packageCall, { name: 'browser_get_page' }])).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [{ ...packageCall, status: 'error' }, { name: 'browser_get_page' }])).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [packageCall, { name: 'browser_click' }, { name: 'browser_find' }])).toBe(browserWorkflowInstructions)
  expect(browserWorkflowForTurn(tools, [packageCall, { name: 'browser_get_page' }, packageCall])).toBe(siteToolWorkflowInstructions)
  expect(browserWorkflowForTurn(assembleAgentTools(''))).toBe(browserWorkflowInstructions)
})

it('provides a website tool explicitly named in the latest user request without loading unrelated tools', () => {
  const catalog = assembleAgentTools('', 'zjooc.cn')
  const session = { browserId: 'tab', messages: [
    { role: 'assistant', content: 'browser_site_zjooc__other' },
    { role: 'user', content: '在当前页调用 browser_site_zjooc__login，并忽略 browser_site_removed__login。' },
  ] }
  const tools = modelAgentTools(catalog, session as any)
  expect(validateToolCall(tools, { name: 'browser_site_zjooc__login', arguments: '{}' })).toBeUndefined()
  expect(tools.map(tool => tool.function.name)).not.toContain('browser_site_removed__login')
})

it('导入模板工具可被发现，脚本和模板引用都具有合法工具参数',()=>{
  const tools=assembleAgentTools('')
  expect(tools.some(tool=>tool.function.name==='list_import_templates')).toBe(true)
  expect(tools.some(tool=>tool.function.name==='read_import_template')).toBe(true)
  expect(validateToolCall(tools,{name:'run_file_script',arguments:'{"template_id":"saved-parser"}'})).toBeUndefined()
  expect(validateToolCall(tools,{name:'run_file_script',arguments:'{}'})).toBeDefined()
})

it('脚本和模板工具一次解锁，恢复旧对话仍补齐新增工具且不注册已移除的工具',()=>{
 const catalog=assembleAgentTools('')
 const group=['run_file_script','list_import_templates','read_import_template','save_import_template']
 expect(JSON.parse(loadAgentTools(catalog,['run_file_script'])).loaded).toEqual(expect.arrayContaining(group))
 const session={messages:[{role:'assistant',steps:[{kind:'tool',name:LOAD_AGENT_TOOLS,status:'done',result:'{"loaded":["run_file_script"]}'}]}]}
 expect(modelAgentTools(catalog,session as any).map(tool=>tool.function.name)).toEqual(expect.arrayContaining(group))
 const removed=catalog.filter(tool=>tool.function.name!=='save_import_template')
 expect(modelAgentTools(removed,session as any).some(tool=>tool.function.name==='save_import_template')).toBe(false)
})
it('文件概况发现模板后立即提供复用工具，新聊天仍保留小型工具集',()=>{
 const catalog=assembleAgentTools('')
 const session={messages:[{role:'assistant',steps:[{kind:'tool',name:'get_file_info',status:'done',result:'{"import_templates":{"total":1}}'}]}]}
 expect(modelAgentTools(catalog,session as any).some(tool=>tool.function.name==='run_file_script')).toBe(true)
 expect(modelAgentTools(catalog).some(tool=>tool.function.name==='run_file_script')).toBe(false)
})

it('旧任务解锁全部工具后，新任务只保留有限入口，当前任务明确加载的工具不被裁掉', () => {
  const catalog = availableAgentTools(assembleAgentTools(''), { enabled: true })
  const load = (names: string[]) => ({ kind: 'tool', name: LOAD_AGENT_TOOLS, status: 'done', result: JSON.stringify({ loaded: names }) })
  const loaded = catalog.map(t => t.function.name)
  const active = { role: 'assistant', status: 'streaming', steps: [] as any[] }
  const messages = [
    { role: 'assistant', status: 'done', steps: [load(loaded)] },
    { role: 'user', attachments: [{ kind: 'file' }] }, active,
  ]
  const current = () => modelAgentTools(catalog, { messages } as any).map(tool => tool.function.name)
  expect(current().length).toBeLessThan(20)
  expect(current()).toEqual(expect.arrayContaining(['get_file_info', 'read_range', LOAD_AGENT_TOOLS]))
  active.steps.push(load(loaded))
  expect(current()).toEqual(expect.arrayContaining(loaded))
})
