import { beforeEach, expect, it, vi } from 'vitest'
import { registerPackageWait } from '../../src/services/agent/websiteRuntime/submissionWait'
import { checkSubmission } from '../../src/services/agent/submitPolicy'
import { clickExclusion } from '../../src/services/agent/clickExclusion'
import { executeWebsiteHostTool } from '../../src/services/agent/websiteRuntime/hostTools'
import { rememberPageRefs } from '../../src/services/browser/engine/refs'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const io = vi.hoisted(() => ({
  policy: { submit: 'ask', permissionMode: 'explore' },
  approve: vi.fn(async () => false),
  account: 1,
  browser: 'tab',
  label: '提交作业',
  target: {} as Record<string, unknown>,
  loading: false,
  wait: vi.fn(async () => ({})),
  dispatch: vi.fn(),
  document: { frameId: 'frame', loaderId: 'loader', url: 'https://academy.example/homework/1' },
}))
vi.mock('../../src/services/agent/agentApproval', () => ({ requestAgentApproval: io.approve }))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ ...io.policy }) }))
vi.mock('../../src/services/browser/abstractions', () => ({ isHomeworkDoUrl: () => false }))
vi.mock('../../src/services/agent/websiteIdentity', () => ({ websitePrimaryHost: (url: string) => new URL(url).hostname }))
vi.mock('../../src/services/agent/siteAccounts', () => ({ siteAccountOf: () => ({ updatedAt: io.account }) }))
vi.mock('../../src/services/agent/websiteRuntime/services', () => ({ executeWebsiteService: vi.fn() }))
vi.mock('../../src/services/agent/websiteRuntime/pageEvents', () => ({ waitForWebsitePage: io.wait }))
vi.mock('../../src/services/browser/protocol', () => ({
  callProtocol: async (_id: string, _op: string, args: Record<string, unknown>) => {
    if (args.action === 'list') return { ok: true, documents: [{ ...io.document }] }
    if (args.action === 'query')
      return { ok: true, loading: io.loading, nodes: [{ text: io.label, tag: 'button', attributes: {}, selector: '#final', visible: true, ...io.target }] }
    io.dispatch(args)
    return { ok: true }
  },
}))
const browserId = 'tab'
const currentBrowser = () => io.browser
const signal = new AbortController().signal
const input = (name: string, args: Record<string, unknown>, url = io.document.url) => ({
  name,
  args,
  url,
  signal,
  currentBrowser,
  browserId,
  sessionId: 'session',
})
const documentClick = async (extra: Record<string, unknown> = {}, goal = '') =>
  JSON.parse(
    await executeWebsiteHostTool(
      'browser_package_act',
      { action: 'click', document: { ...io.document }, host: 'academy.example', selector: '#final', ...extra },
      { sessionId: 'session', browserId: currentBrowser, abort: signal, role: 'parent' } as ChatToolContext,
      browserId,
      clickExclusion(goal),
    ),
  )

beforeEach(() => {
  vi.clearAllMocks()
  io.account = 1
  io.label = '提交作业'
  io.target = {}
  io.loading = false
  io.browser = 'tab'
  io.document.loaderId = 'loader'
  io.document.url = 'https://academy.example/homework/1'
  io.policy.permissionMode = 'explore'
  io.policy.submit = 'ask'
  rememberPageRefs(browserId, [])
})

it('用户明确排除的按钮在点击前拦截，即使策略允许、模型声明普通交互也不执行', async () => {
  io.policy.submit = 'allow'
  const excluded = clickExclusion('只查这项，不需要帮我登记。')
  io.label = '登记'
  rememberPageRefs(browserId, [
    { id: 'e1', name: io.label, role: 'button', locator: { by: 'css', value: '#final' } },
    { id: 'e2', name: '查看登记信息', role: 'link', locator: { by: 'css', value: '#info' } },
  ])
  for (const [name, args] of [
    ['browser_click', { ref: 'e1', text: '查看', effect: 'interact' }],
    ['browser_click_text', { text: '登记', ref: 'e2' }],
    ['browser_click', { selector: '#final' }],
    ['browser_eval', { script: 'document.querySelector("button").click()' }],
  ] as const) {
    const result = await checkSubmission({ ...input(name, args, 'https://academy.example/info'), excluded })
    expect(JSON.parse(result!), name).toMatchObject({ ok: false, denied: true, dispatched: false })
  }
  expect(await checkSubmission({ ...input('browser_click', { ref: 'e2' }), excluded })).toBeUndefined()
  expect(await checkSubmission({ ...input('browser_eval', { script: 'document.title' }), excluded })).toBeUndefined()
  expect(io.approve).not.toHaveBeenCalled()
  expect(io.dispatch).not.toHaveBeenCalled()
})

it('同一条明确限制对适配包解析后的目标也生效', async () => {
  io.policy.submit = 'allow'
  io.label = '立即领取'
  expect(await documentClick({ effect: 'interact' }, '请查看状态，不用替我领取。')).toMatchObject({
    ok: false, denied: true, dispatched: false,
  })
  expect(io.dispatch).not.toHaveBeenCalled()
})

it('当前页面只有禁止的操作时不能改用回车触发', async () => {
  io.policy.submit = 'allow'
  rememberPageRefs(browserId, [{ id: 'e1', name: '申请', role: 'button', locator: { by: 'css', value: '#apply' } }])
  const excluded = clickExclusion('别帮我申请')
  const result = await checkSubmission({ ...input('browser_press', { key: 'Enter' }), excluded })
  expect(JSON.parse(result!)).toMatchObject({ denied: true, dispatched: false })
})
it('只由点击前的真实控件识别链接和页签，提交、保存、答题及未知控件不能冒充导航', async () => {
  io.document.url = 'https://academy.example/courses'
  for (const [tag, attributes, label, expected] of [
    ['a', {}, '作业', 'link'],
    ['li', { role:'link' }, '测试作业 未交', 'link'],
    ['li', { role:'link' }, '第 3 次作业\n未提交', 'link'],
    ['li', { role:'link' }, '第 2 次作业 已提交', 'link'],
    ['div', { role:'menuitem' }, '课程', 'link'],
    ['div', { class:'tab-item current' }, '我学的课', 'tab'],
    ['span', { role:'tab' }, '目录', 'tab'],
    ['span', {}, '作业', undefined],
    ['div', { role:'option', class:'tab-item' }, '作业', undefined],
    ['a', { role:'checkbox' }, '作业', undefined],
    ['a', { class:'answerBg' }, '正确', undefined],
    ['a', {}, 'A、选项', undefined],
    ['a', {}, '暂时保存', undefined],
    ['a', {}, 'Save draft', undefined],
    ['a', { 'aria-label':'保存答案' }, '作业', undefined],
    ['a', { 'aria-disabled':'true' }, '课程', undefined],
    ['a', {}, '登录', undefined],
    ['a', {}, '退出课程', undefined],
  ] as const) {
    io.label = label
    io.target = { tag, attributes }
    expect((await documentClick({ effect:'interact' })).navigation_target, label).toBe(expected)
  }
  io.label = '章节'
  io.target = { tag:'a' }
  expect((await documentClick({ effect:'draft' })).navigation_target).toBeUndefined()
  io.policy.submit = 'allow'
  expect((await documentClick({ effect:'submit' })).navigation_target).toBeUndefined()
  io.label = '提交作业'
  expect((await documentClick()).navigation_target).toBeUndefined()
  io.label = '作业'
  for (const target of [{ tag:'a', disabled:true }, { tag:'a', visible:false }, { tag:'input', attributes:{role:'link'} }]) {
    io.target = target
    expect((await documentClick()).navigation_target).toBeUndefined()
  }
  io.policy.permissionMode = 'strict'
  expect(await documentClick()).toMatchObject({ denied:true })
})

it('只标记真实、可用且未声明提交的登录按钮', async () => {
  io.label = '登 录'
  io.target = { tag:'button', attributes:{ type:'submit' } }
  expect(await documentClick()).toMatchObject({ login_target:true })
  expect((await documentClick({ effect:'draft' })).login_target).toBeUndefined()
  io.policy.submit = 'allow'
  expect((await documentClick({ effect:'submit' })).login_target).toBeUndefined()
  io.target = { tag:'a', visible:false }
  expect((await documentClick()).login_target).toBeUndefined()
  io.target = { tag:'button', attributes:{ id:'loginBtn' } }
  io.label = '登录并提交作业'
  expect((await documentClick()).login_target).toBeUndefined()
})

it('菜单在页面脚本之前出现时只复查控件，就绪后点击一次，已就绪时不等待', async () => {
  io.target = { tag:'a' }
  io.label = '作业'
  io.loading = true
  io.wait.mockResolvedValueOnce({}).mockImplementationOnce(async () => {
    expect(io.dispatch).not.toHaveBeenCalled()
    io.loading = false
    return {}
  })
  expect(await documentClick()).toMatchObject({ ok:true, navigation_target:'link' })
  expect(io.dispatch).toHaveBeenCalledTimes(1)
  expect(io.wait).toHaveBeenCalledTimes(2)
  await documentClick()
  expect(io.wait).toHaveBeenCalledTimes(2)
})

it.each(['changed', 'href', 'tab', 'policy', 'timeout'])('初始化期间控件变化、切换标签、权限变化或超时都不投递点击 %s', async reason => {
  io.target = { tag:'a' }
  io.label = '作业'
  io.loading = true
  io.wait.mockImplementationOnce(async () => {
    if (reason === 'changed') io.label = '提交作业'
    if (reason === 'href') io.target = { tag:'a', attributes:{ href:'/different' } }
    if (reason === 'tab') io.browser = 'another'
    if (reason === 'policy') io.policy.permissionMode = 'strict'
    return {}
  })
  const result = await documentClick()
  expect(result).toMatchObject({ ok:false, dispatched:false })
  if (reason === 'timeout') expect(result.reason).toBe('loading')
  expect(io.dispatch).not.toHaveBeenCalled()
  expect(io.approve).not.toHaveBeenCalled()
})

it('初始化过程中撤销网站运行权会取消等待，不能继续点击', async () => {
  io.target = { tag:'a' }
  io.label = '作业'
  io.loading = true
  const scope = new AbortController()
  const dispose = registerPackageWait(browserId, { signal:scope.signal, pause:vi.fn(), resume:vi.fn() })
  io.wait.mockImplementationOnce(async () => { scope.abort(); return {} })
  try {
    await expect(documentClick()).rejects.toMatchObject({ name:'AbortError' })
    expect(io.dispatch).not.toHaveBeenCalled()
  } finally { dispose() }
})

it.each([
  'button.click?.()', 'button["cli" + "ck"]()', 'form.requestSubmit.call(form)',
  'document.querySelector("form")?.["submit"]?.()', 'element.dispatchEvent(event)',
])('审批检查脚本的实际调用 %s', async script => {
  const result = await checkSubmission(input('browser_eval', { script }, 'https://academy.example/general'))
  expect(JSON.parse(result!)).toMatchObject({ denied: true, dispatched: false })
  expect(io.dispatch).not.toHaveBeenCalled()
})

it.each([
  'Array.from(document.querySelectorAll("p")).map(el => el.innerText.includes("submit()"))',
  'JSON.stringify(["form.submit()", "button.click()"])', 'Array.from(document.links) /* button.click() */',
])('脚本中的文案和注释不被当成提交动作 %s', async script => {
  expect(await checkSubmission(input('browser_eval', { script }, 'https://academy.example/general'))).toBeUndefined()
  expect(io.approve).not.toHaveBeenCalled()
})

it('普通导航、输入、选择选项和只读脚本不打扰用户', async () => {
  for (const text of ['下一题', '上一页', '返回', '登录', 'A', '暂存', '保存草稿']) {
    expect(await checkSubmission(input('browser_click_text', { text }))).toBeUndefined()
  }
  expect(await checkSubmission(input('browser_type', { text: '作答内容' }))).toBeUndefined()
  expect(await checkSubmission(input('browser_press', { key: 'Enter' }, 'https://academy.example/search'))).toBeUndefined()
  expect(await checkSubmission(input('browser_eval', { script: 'document.body.textContent' }))).toBeUndefined()
  for (const label of ['下一题', 'A. 某个选项', 'B、另一个选项']) {
    io.label = label
    expect(await documentClick()).toEqual({ ok: true })
  }
  expect(io.dispatch).toHaveBeenCalledTimes(3)
  expect(io.approve).not.toHaveBeenCalled()
})
it.each([
  ['创建课程', '确认创建课程？'],
  ['加入课程', '确认加入课程？'],
  ['提交作业', '确认提交作业？'],
  ['确定', '确认本次网页操作？'],
])('通用点击确认卡使用实际操作「%s」，拒绝后不派发', async (text, title) => {
  io.document.url = 'https://academy.example/lessons'
  const result = await checkSubmission(input('browser_click_text', { text, effect: 'submit' }))
  expect(io.approve).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'submit', title, detail: expect.stringContaining(text),
  }))
  expect(JSON.parse(result!)).toMatchObject({ denied: true, dispatched: false })
})
it.each(['browser_click', 'browser_click_text'])('%s 普通卡片保存与提交分开核验，暂存标记不能覆盖真实提交信号', async name => {
  io.document.url = 'https://academy.example/card'
  const check = (label: string, effect: string, hint = label) => {
    rememberPageRefs(browserId, [{ id: 'e1', role: 'button', name: label, locator: { by: 'text', value: hint } }])
    const target = name === 'browser_click' ? { ref: 'e1' } : { text: label }
    return checkSubmission(input(name, { ...target, effect }))
  }
  expect(await check('保存', 'draft')).toBeUndefined()
  expect(io.approve).not.toHaveBeenCalled()
  for (const [label, effect, hint] of [
    ['保存', 'submit'], ['提交作业', 'draft'], ['保存', 'draft', 'submitExam'],
  ]) {
    expect(JSON.parse((await check(label, effect, hint))!)).toMatchObject({ denied: true, dispatched: false })
  }
  expect(io.approve).toHaveBeenCalledTimes(3)
  expect(io.approve).toHaveBeenNthCalledWith(1, expect.objectContaining({ submissionEvidence: { declared: true, target: false } }))
  expect(io.approve).toHaveBeenNthCalledWith(2, expect.objectContaining({ submissionEvidence: { declared: false, target: true } }))
  expect(io.approve).toHaveBeenNthCalledWith(3, expect.objectContaining({ submissionEvidence: { declared: false, target: true } }))
  io.policy.permissionMode = 'strict'
  expect(JSON.parse((await check('提交', 'draft'))!)).toMatchObject({ denied: true, dispatched: false })
  expect(io.approve).toHaveBeenCalledTimes(3)
})

it('作业列表只放行普通导航，作答页、提交提示和显式提交仍须确认', async () => {
  io.label = '去作业'
  io.document.url = 'https://academy.example/homework'
  rememberPageRefs(browserId, [{ id: 'e1', role: 'button', name: io.label, locator: { by: 'text', value: io.label } }])
  expect(await checkSubmission(input('browser_click', { ref: 'e1' }))).toBeUndefined()
  expect(await documentClick()).toEqual({ ok: true })
  expect(io.approve).not.toHaveBeenCalled()
  expect(await documentClick({ effect: 'submit' })).toMatchObject({ denied: true })
  expect(await documentClick({ selector: '#submit' })).toMatchObject({ denied: true })
  expect(io.approve).toHaveBeenNthCalledWith(1, expect.objectContaining({ submissionEvidence: { declared: true, target: false } }))
  expect(io.approve).toHaveBeenNthCalledWith(2, expect.objectContaining({ submissionEvidence: { declared: false, target: true } }))
  io.document.url += '/do/1'
  expect(await documentClick()).toMatchObject({ denied: true })
  expect(io.dispatch).toHaveBeenCalledTimes(1)
})
it('直接点击、缓存引用和作答页回车均逐次确认，不能用脚本直接提交', async () => {
  rememberPageRefs(browserId, [{ id: 'e1', role: 'button', name: '交卷', locator: { by: 'text', value: '交卷' } }])
  for (const tool of [
    input('browser_click', { ref: 'e1' }),
    input('browser_click_text', { text: '提交作业' }),
    input('browser_press', { key: 'Enter' }),
  ]) {
    expect(JSON.parse((await checkSubmission(tool))!)).toMatchObject({ denied: true, dispatched: false })
  }
  expect(io.approve).toHaveBeenCalledTimes(3)
  expect(
    JSON.parse((await checkSubmission(input('browser_eval', { script: 'document.querySelector("form").submit()' })))!)
      .denied,
  ).toBe(true)
  expect(io.dispatch).not.toHaveBeenCalled()
})
it('网站包即使标为草稿，也不能跳过页面提交信号。显式提交标记在普通页面同样生效', async () => {
  expect(await documentClick({ effect: 'draft' })).toMatchObject({ denied: true, dispatched: false })
  io.document.url = 'https://academy.example/lessons'
  io.label = '确认'
  expect(await documentClick({ effect: 'submit' })).toMatchObject({ denied: true, dispatched: false })
  expect(io.approve).toHaveBeenCalledTimes(2)
  expect(io.dispatch).not.toHaveBeenCalled()
})
it.each(['换页', '换账号', '换标签', '目标更换', '严格模式', '提交权限变更'])(
  '同意前发生%s，拒绝派发到已改变的范围',
  async (change) => {
    io.approve.mockImplementationOnce(async () => {
      if (change === '换页') io.document.loaderId = 'other'
      if (change === '换账号') io.account = 2
      if (change === '换标签') io.browser = 'elsewhere'
      if (change === '目标更换') io.label = '提交其他作业'
      if (change === '严格模式') io.policy.permissionMode = 'strict'
      if (change === '提交权限变更') io.policy.submit = 'allow'
      return true
    })
    expect(await documentClick()).toMatchObject({ denied: true, dispatched: false })
    expect(io.dispatch).not.toHaveBeenCalled()
  },
)
it('网站运行包确认期间暂停自身预算，只发送一次获准操作', async () => {
  const wait = { pause: vi.fn(), resume: vi.fn(), signal: new AbortController().signal }
  const release = registerPackageWait(browserId, wait)
  try {
    io.approve.mockResolvedValueOnce(true)
    expect(await documentClick()).toEqual({ ok: true })
    expect(await documentClick()).toMatchObject({ denied: true })
    expect(io.dispatch).toHaveBeenCalledOnce()
    expect(wait.pause).toHaveBeenCalledTimes(2)
    expect(wait.resume).toHaveBeenCalledTimes(2)
  } finally {
    release()
  }
})
it('设置允许提交后仍受严格模式限制', async () => {
  io.policy.submit = 'allow'
  expect(await documentClick()).toEqual({ ok: true })
  io.policy.permissionMode = 'strict'
  expect(await documentClick()).toMatchObject({ denied: true })
  expect(io.dispatch).toHaveBeenCalledOnce()
  expect(io.approve).not.toHaveBeenCalled()
})
it('批量填写复用原生文档操作，遇到提交控件时只保留已执行的草稿', async () => {
  io.policy.submit = 'allow'
  const result = JSON.parse(await executeWebsiteHostTool(
    'browser_package_act',
    { action: 'edit', document: { ...io.document }, host: 'academy.example', edits: [
      { action: 'fill', selector: '#answer', text: 'answer' },
      { action: 'click', selector: '#final' },
      { action: 'fill', selector: '#later', text: 'later' },
    ] },
    { sessionId: 'session', browserId: currentBrowser, abort: signal, role: 'parent' } as ChatToolContext,
    browserId,
  ))
  expect(result).toMatchObject({ ok: false, dispatched: true, applied: 1, reason: 'partial_edit' })
  expect(io.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'fill', selector: '#answer' }))
  expect(io.approve).not.toHaveBeenCalled()
})
it('撤销网站包权限时取消尚在等待的提交，即使稍后同意也不会执行', async () => {
  const abort = new AbortController()
  const wait = { pause: vi.fn(), resume: vi.fn(), signal: abort.signal }
  const release = registerPackageWait(browserId, wait)
  try {
    io.approve.mockImplementationOnce(async () => {
      abort.abort()
      return true
    })
    await expect(documentClick()).rejects.toMatchObject({ name: 'AbortError' })
    expect(io.dispatch).not.toHaveBeenCalled()
    expect(wait.resume).toHaveBeenCalledOnce()
  } finally {
    release()
  }
})
it('CSS 快照保留可见名称，文字点击不会被额外 ref 或 selector 覆盖', async () => {
  io.document.url = 'https://academy.example/general'
  rememberPageRefs(browserId, [
    { id: 'e1', role: 'button', name: '交卷', locator: { by: 'css', value: '#final' } },
    { id: 'e2', role: 'button', name: '返回', locator: { by: 'css', value: '#back' } },
  ])
  for (const tool of [
    input('browser_click', { ref: 'e1' }),
    input('browser_click_text', { text: '提交作业', ref: 'e2', selector: '#back' }),
  ]) {
    expect(JSON.parse((await checkSubmission(tool))!)).toMatchObject({ denied: true, dispatched: false })
  }
  expect(io.approve).toHaveBeenCalledTimes(2)
})

it.each(['下次自动登录', '记住密码', 'Keep me signed in'])('登录偏好 %s 不接受错误的协议声明', async name => {
  io.document.url = 'https://academy.example/login'
  rememberPageRefs(browserId, [{
    id: 'e7', role: 'checkbox', name, checked: false, locator: { by: 'css', value: '#remember' },
  }])
  const args = { ref: 'e7', checked: true, effect: 'accept_terms' }
  for (const tool of ['browser_set_checked', 'browser_click']) {
    const receipt = JSON.parse((await checkSubmission(input(tool, args)))!)
    expect(receipt).toMatchObject({ ok: false, dispatched: false, reason: 'invalid' })
    expect(receipt.error).toContain('可选登录偏好')
  }
  expect(io.approve).not.toHaveBeenCalled()
  expect(await checkSubmission(input('browser_set_checked', { ref: 'e7', checked: true }))).toBeUndefined()
})

it('识别 U校园式登录协议，即使允许提交作业也必须由用户选择', async () => {
  io.policy.submit = 'allow'
  io.document.url = 'https://academy.example/portal/sso/login'
  rememberPageRefs(browserId, [{
    id: 'e26', role: 'checkbox', name: '我已阅读并同意《用户服务协议》《隐私政策》',
    checked: false, locator: { by: 'css', value: '#agreement' },
  }])
  const click = input('browser_click', { ref: 'e26' })
  expect(JSON.parse((await checkSubmission(click))!)).toMatchObject({
    denied: true, dispatched: false, reason: 'agreement_declined',
  })
  expect(io.approve).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'agreement', title: '同意勾选登录协议？', detail: expect.stringContaining('《隐私政策》'),
  }))
  io.approve.mockResolvedValueOnce(true)
  expect(await checkSubmission(input('browser_set_checked', { ref: 'e26', checked: true }))).toBeUndefined()
  expect(await checkSubmission(input('browser_set_checked', { ref: 'e26', checked: false }))).toBeUndefined()
  expect(io.approve).toHaveBeenCalledTimes(2)
})

it('网站包可明确请求协议确认，确认后只在原文档派发', async () => {
  io.document.url = 'https://academy.example/login'
  io.label = '确认'
  io.approve.mockImplementationOnce(async () => {
    io.document.loaderId = 'new-document'
    return true
  })
  expect(await documentClick({ effect: 'accept_terms' })).toMatchObject({ dispatched: false, denied: true })
  expect(io.dispatch).not.toHaveBeenCalled()
  io.approve.mockResolvedValueOnce(true)
  expect(await documentClick({ effect: 'accept_terms' })).toEqual({ ok: true })
  expect(io.dispatch).toHaveBeenCalledOnce()
})
