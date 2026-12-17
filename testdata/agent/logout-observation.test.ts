import { expect, it } from 'vitest'
import { logoutGoal } from '../../src/services/agent/taskGoals'
import { observeAccountPage, logoutEvidence } from '../../src/services/agent/logoutObservation'
import { canReviewFinalReply, createTaskCompletionCheck, currentTaskFinish, type CompletionStep } from '../../src/services/agent/taskCompletion'
import { judgeFinish } from '../../src/services/agent/finishGate'

const browserId = 'tab-1'
const origin = 'https://portal.example'
const goalText = '退出当前网页的登录状态，核对退出结果。'
const page = (id: string, accountPage: string, accountOrigin = origin, tab = browserId): CompletionStep => ({
  id, name: 'browser_get_page', status: 'done', result: JSON.stringify({ ok: true, accountPage, accountOrigin, observation_id: id, observed_browser_id: tab }),
})
const click = (id: string, signedOut = false): CompletionStep => ({
  id, name: 'browser_click', status: 'done', result: JSON.stringify({ ok: true, ...(signedOut ? { accountAction: { kind: 'logout', origin, browserId } } : {}) }),
})
const finish: CompletionStep = { id: 'finish', name: 'browser_finish', status: 'done', result: JSON.stringify({ ok: true, finished: true, status: 'done' }) }
const state = (...steps: CompletionStep[]) => ({ goalText, browserId, url: `${origin}/`, todos: [], steps })

it('只约束用户实际要求的最后一个登录动作', () => {
  expect(logoutGoal('退出当前网页的登录状态，核对退出结果。')).toBe('logout')
  expect(logoutGoal('先登录 U校园，再退出登录')).toBe('login_then_logout')
  expect(logoutGoal('退出登录后重新登录')).toBeUndefined()
  expect(logoutGoal('看看退出登录入口在哪')).toBeUndefined()
  expect(logoutGoal('不要退出登录，只查看个人资料')).toBeUndefined()
  expect(logoutGoal('帮我退出软件')).toBeUndefined()
})

it('只采信顶层页面清楚的账户状态，隐去菜单和空页都不表示退出', () => {
  expect(observeAccountPage('- link "个人资料" [ref=e1]')).toBe('signed_in')
  expect(observeAccountPage('- button "登录" [ref=e1]\n- textbox "请输入密码" [ref=e2]')).toBe('signed_out')
  expect(observeAccountPage('- button "登录" [ref=e1]\n  - textbox "密码" [ref=e2]')).toBe('sign_in_entry')
  expect(observeAccountPage('- button "登录" [disabled] [ref=e1]')).toBeUndefined()
  expect(observeAccountPage('- text "未登录时只能查看首页"')).toBeUndefined()
})

it('误入资料页或登录入口，不能靠点击回执、观察戳或模型摘要收工', () => {
  const wrong = state(page('initial', 'signed_in'), click('profile'), page('login-url', 'signed_out'))
  expect(logoutEvidence(goalText, wrong.steps, browserId)).toContain('还不能确认退出')
  expect(canReviewFinalReply(wrong)).toBe(false)
  expect(currentTaskFinish(state(...wrong.steps, finish))).toBeUndefined()
  const completion = createTaskCompletionCheck(() => wrong)
  expect(completion.beforeComplete(5)).toContain('退出尚未确认')
  expect(judgeFinish('done', '已经安全退出', { logoutError: '仍在登录' })).toEqual({ ok: false, error: '仍在登录' })
})

it('同站退出操作与之后的新登录状态匹配才能收工', () => {
  const initial = page('initial', 'signed_in')
  const submit = click('logout', true)
  expect(logoutEvidence(goalText, [initial, submit], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('wrong-tab', 'signed_out', origin, 'other')], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('wrong-site', 'signed_out', 'https://other.example')], browserId)).toBeTruthy()
  expect(logoutEvidence(goalText, [initial, submit, page('other-tab', 'signed_out', origin, 'other')], 'other')).toBeTruthy()
  const verified = state(initial, submit, page('verified', 'sign_in_entry'))
  expect(canReviewFinalReply(verified)).toBe(true)
  expect(currentTaskFinish(state(...verified.steps, finish))).toBe('done')
  expect(logoutEvidence(goalText, [...verified.steps, click('late')], browserId)).toBeTruthy()
  expect(logoutEvidence('先登录再退出登录', [page('already-out', 'signed_out')], browserId)).toContain('缺少本轮登录成功')
})

it('退出后的访客页可以同时显示登录入口和个人中心导航', () => {
  const guestSnapshot = '- button "登 录" [ref=e1]\n- menuitem "个人中心" [ref=e2]'
  const accountPage = observeAccountPage(guestSnapshot)
  expect(accountPage).toBe('sign_in_entry')
  expect(observeAccountPage(`${guestSnapshot}\n- menuitem "退出登录" [ref=e3]`)).toBe('signed_in')

  const initial = page('initial', 'signed_in')
  const guest = page('guest', accountPage ?? '')
  expect(logoutEvidence(goalText, [initial, guest], browserId)).toContain('还不能确认退出')
  expect(logoutEvidence(goalText, [initial, click('logout', true), guest], browserId)).toBe('')
})
