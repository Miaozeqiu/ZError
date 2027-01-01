import { expect, it } from 'vitest'
import { toolReceipt } from '../../src/services/agent/core/receipt'
import { observeAccountPage } from '../../src/services/agent/logoutObservation'
import { completionRequirements, currentTaskFinish, loginRetryHint, pendingActionContext, type CompletionStep } from '../../src/services/agent/taskCompletion'

const browserId = 'tab-1'
const origin = 'https://i.school.example'
const login = (result: object = { status: 'pending', loggedIn: false }): CompletionStep => ({
  name: 'browser_site_school__login', id: 'submit', status: 'done',
  receipt: toolReceipt({ ok: true, observed: true, repository: { id: 'school', host: 'school.example' },
    observed_browser_id: browserId, observation_id: 'submit', result }),
})
const page = (extra = {}): CompletionStep => ({
  id: 'read', name: 'browser_get_page', status: 'done',
  receipt: toolReceipt({ accountPage: 'signed_in', accountOrigin: origin, observation_id: 'read', observed_browser_id: browserId, ...extra }),
})
const state = (...steps: CompletionStep[]) => ({ goalText: '帮我登录', browserId, url: origin + '/base', todos: [], steps })
const finish = { id: 'end', name: 'browser_finish', status: 'done', result: JSON.stringify({ ok: true, status: 'done', finished: true }) }

it('只用当前标签提交后的同站观察确认 pending，明确失败、验证码或旧证据仍然阻塞', () => {
  expect(currentTaskFinish(state(login(), page(), finish))).toBe('done')
  for (const steps of [
    [login()], [page(), login()], [login(), page({ observed_browser_id: 'tab-2' })],
    [login(), page({ observation_id: 'old' })], [login(), page({ accountOrigin: 'https://i.school.example.invalid' })],
    [login(), page({ accountPage: 'sign_in_entry' })], [login(), page(), page({ accountPage: undefined })],
    [login(), page(), { id: 'go', name: 'browser_navigate', status: 'done' }],
    [login({ loggedIn: false, status: 'login_rejected' }), page()],
    [login({ loggedIn: false, status: 'pending', challenge: true }), page()],
    [login({ loggedIn: false, status: 'verification_required' }), page()],
  ]) expect(completionRequirements(state(...steps)).unresolved).toBe('blocked')
  expect(completionRequirements({ ...state(login(), page()), url: 'https://other.example' }).unresolved).toBe('blocked')
  expect(completionRequirements({ ...state(), prior: [login(), page()] }).unresolved).toBe('blocked')
  expect(completionRequirements({ ...state(page()), prior: [login()] }).unresolved).toBeUndefined()
})

it('退出指令不能抹掉登录失败，其他标签或错误的观察编号也不能清除待办', () => {
  const failed = login({ loggedIn: false, challenge: true })
  const verified = login({ loggedIn: true })
  const check = (...steps: CompletionStep[]) => completionRequirements({ ...state(failed, ...steps), goalText: '先登录再退出登录' })
  expect(check().unresolved).toBe('blocked')
  expect(check({ ...verified, receipt: { ...verified.receipt, observed_browser_id: 'other' } }).unresolved).toBe('blocked')
  expect(check({ ...verified, receipt: { ...verified.receipt, observation_id: 'other' } }).unresolved).toBe('blocked')
  expect(check(verified).unresolved).toBeUndefined()
})

it('登录待定时阻止重复申请、填密和登录，允许独立的网站工具和新确认的登录表单', () => {
  expect(pendingActionContext(state(login()))?.loginHint).toContain('browser_get_page')
  for (const name of ['browser_request_credentials', 'browser_type', login().name]) {
    expect(loginRetryHint(state(login()), name)).toContain('browser_get_page')
    expect(loginRetryHint(state(login(), page()), name)).toContain('已经确认登录')
    expect(loginRetryHint(state(login(), page({ accountPage: 'signed_out' })), name)).toBeUndefined()
  }
  expect(loginRetryHint(state(login()), 'browser_site_school__catalog')).toBeUndefined()
  expect(loginRetryHint({ ...state(login()), url: 'https://other.example' }, 'browser_request_credentials')).toBeUndefined()
})

it('只采信清晰的顶层登录标记，不把公共导航、访客、正文或子框架当成登录', () => {
  const account = '- heading "账号：示例" [ref=e1]\n- menuitem "课程菜单项" [ref=e2]'
  expect(observeAccountPage(account, true)).toBe('signed_in')
  expect(observeAccountPage(account + '\n- textbox "验证码"', true, true)).toBeUndefined()
  expect(observeAccountPage(account + '\n- searchbox "搜索验证码"', true, false)).toBe('signed_in')
  expect(observeAccountPage('- button "退出登录"', true)).toBe('signed_in')
  for (const snapshot of ['- link "个人中心"', '- text "退出登录"', '  - button "退出登录"',
    account.replace('示例', '游客'), account + '\n- button "登录"',
    '- link "退出登录" [hidden]', '- link "退出登录"\n- status "未登录"']) {
    expect(observeAccountPage(snapshot, true)).not.toBe('signed_in')
  }
})
