import { expect, it } from 'vitest'
import { accountTask, observeAccountPage, logoutEvidence, mayRevealAccountMenu, type AccountGoal } from '../../src/services/agent/logoutObservation'
import { canReviewFinalReply, createTaskCompletionCheck, currentTaskFinish, type CompletionStep } from '../../src/services/agent/taskCompletion'
import { judgeFinish } from '../../src/services/agent/finishGate'

const browserId = 'tab-1'
const origin = 'https://portal.example'
const goalText = '退出当前网页的登录状态，核对退出结果。'
const page = (id: string, accountPage: string, accountOrigin = origin, tab = browserId, accountGoal?: AccountGoal): CompletionStep => ({
  id, name: 'browser_get_page', status: 'done', result: JSON.stringify({ ok: true, accountPage, accountOrigin, accountGoal, observation_id: id, observed_browser_id: tab }),
})
const click = (id: string, signedOut = false): CompletionStep => ({
  id, name: 'browser_click', status: 'done', result: JSON.stringify({ ok: true, ...(signedOut ? { accountAction: { kind: 'logout', origin, browserId } } : {}) }),
})
const finish: CompletionStep = { id: 'finish', name: 'browser_finish', status: 'done', result: JSON.stringify({ ok: true, finished: true, status: 'done' }) }
const state = (...steps: CompletionStep[]) => ({ goalText, browserId, url: `${origin}/`, todos: [], steps })

it('解释、翻译和账号相关的字样不能凭空要求退出、重试或核对账户', () => {
  for (const text of ['英文 log out 怎么翻译', '看看退出登录入口在哪', '不要退出登录，只查看个人资料', '帮我退出软件', '按钮文本为“退出登录”']) {
    for (const steps of [[], [page('start', 'signed_in')]]) {
      const check = createTaskCompletionCheck(() => ({ ...state(...steps), goalText: text }))
      expect(check.active).toBe(false)
      expect(check.beforeComplete(3)).toBeUndefined()
      expect(logoutEvidence(text, steps, browserId)).toBeUndefined()
    }
  }
})

const initialPage = () => page('initial', 'signed_in', origin, browserId, 'logout')

it('只采信目标站点读页工具的结构化声明，声明不能替代实际退出操作', () => {
  const read = initialPage()
  expect(accountTask([read])).toMatchObject({ goal: 'logout', browserId, origin })
  expect(accountTask([{ ...read, name: 'web_search' }])).toBeUndefined()
  expect(accountTask([{ ...read, id: 'stale' }])).toBeUndefined()
  expect(accountTask([{ ...read, status: 'failed' }])).toBeUndefined()
  expect(logoutEvidence('sign me off', [read], browserId)).toContain('仍有登录态')
  expect(logoutEvidence('sign me off', [read], 'other')).toContain('原标签')
  expect(logoutEvidence('退出 https://wrong.example', [read], browserId)).toContain('站点')
})

it('只采信顶层页面清楚的账户状态，隐去菜单和空页都不表示退出', () => {
  expect(observeAccountPage('- link "个人资料" [ref=e1]')).toBe('signed_in')
  const entry = '- button "登录" [ref=e1]'
  expect(observeAccountPage(entry + '\n- textbox "请输入密码" [ref=e2]', true, true)).toBe('signed_out')
  expect(observeAccountPage(entry + '\n- textbox "•••" [ref=e2]', true, true)).toBe('signed_out')
  expect(observeAccountPage(entry + '\n- searchbox "搜索密码教程" [ref=e2]', true, false)).toBe('sign_in_entry')
  expect(observeAccountPage(entry + '\n- textbox "请输入密码" [ref=e2]')).toBe('sign_in_entry')
  expect(observeAccountPage('- button "登录" [ref=e1]\n  - textbox "密码" [ref=e2]')).toBe('sign_in_entry')
  expect(observeAccountPage('- button "登录" [disabled] [ref=e1]')).toBeUndefined()
  expect(observeAccountPage('- text "未登录时只能查看首页"')).toBeUndefined()
})

it('误入资料页或登录入口，不能靠点击回执、观察戳或模型摘要收工', () => {
  const wrong = state(initialPage(), click('profile'), page('login-url', 'signed_out'))
  expect(logoutEvidence(goalText, wrong.steps, browserId)).toContain('还不能确认退出')
  expect(canReviewFinalReply(wrong)).toBe(false)
  expect(currentTaskFinish(state(...wrong.steps, finish))).toBeUndefined()
  const completion = createTaskCompletionCheck(() => wrong)
  expect(completion.beforeComplete(5)).toContain('退出尚未确认')
  expect(judgeFinish('done', '已经安全退出', { logoutError: '仍在登录' })).toEqual({ ok: false, error: '仍在登录' })
})

it('同站退出操作与之后的新登录状态匹配才能收工', () => {
  const initial = initialPage()
  const submit = click('logout', true)
  expect(logoutEvidence(goalText, [initial, submit], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('wrong-tab', 'signed_out', origin, 'other')], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('wrong-site', 'signed_out', 'https://other.example')], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('other-tab', 'signed_out', origin, 'other')], 'other')).toBeTruthy()
  const verified = state(initial, submit, page('verified', 'sign_in_entry'))
  expect(canReviewFinalReply(verified)).toBe(true)
  expect(currentTaskFinish(state(...verified.steps, finish))).toBe('done')
  expect(logoutEvidence(goalText, [...verified.steps, click('late')], browserId)).toBeTruthy()
  expect(logoutEvidence('先登录再退出登录', [page('already-out', 'signed_out', origin, browserId, 'login_then_logout')], browserId)).toContain('缺少本轮登录成功')
})

it('退出后的访客页可以同时显示登录入口和个人中心导航', () => {
  const guestSnapshot = '- button "登 录" [ref=e1]\n- menuitem "个人中心" [ref=e2]'
  const accountPage = observeAccountPage(guestSnapshot)
  expect(accountPage).toBe('sign_in_entry')
  expect(observeAccountPage(`${guestSnapshot}\n- menuitem "退出登录" [ref=e3]`)).toBe('signed_in')

  const initial = initialPage()
  const guest = page('guest', accountPage ?? '')
  expect(logoutEvidence(goalText, [initial, guest], browserId)).toContain('还不能确认退出')
  expect(logoutEvidence(goalText, [initial, click('logout', true), guest], browserId)).toBe('')
})

it('退出检查跟随实际控件，无需命中用户句式，也允许验证后换账号登录', () => {
  const goal = 'switch to the other account please'
  const action = click('logout', true)
  expect(logoutEvidence(goal, [action], browserId)).toContain('尚未核实')
  expect(logoutEvidence(goal, [action, page('wrong', 'signed_out', 'https://other.example')], browserId)).toBeTruthy()
  const verified = [action, page('guest', 'signed_out')]
  expect(logoutEvidence(goal, verified, browserId, origin)).toBe('')
  expect(logoutEvidence(goal, verified, browserId, 'https://other.example')).toBeTruthy()
  expect(logoutEvidence(goal, [...verified, click('login'), page('next', 'signed_in')], browserId, origin)).toBe('')
  expect(logoutEvidence(goal, [...verified, action], browserId)).toBeTruthy()
  expect(logoutEvidence(goal, [click('profile')], browserId)).toBeUndefined()
})

it('可见账号菜单主动提供悬停，已有可用退出项时不需要多一步', () => {
  const profile = { name: '个人资料', role: 'link', locator: { by: 'css', value: '.avatar' } } as any
  const signOut = { ...profile, name: '退出登录', role: 'button' }
  expect(mayRevealAccountMenu([profile])).toBe(true)
  expect(mayRevealAccountMenu([profile, signOut])).toBe(false)
  expect(mayRevealAccountMenu([{ ...profile, disabled: true }])).toBe(false)
})
