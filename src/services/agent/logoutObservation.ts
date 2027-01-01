import type { PageRef } from '../browser/engine/refs'
import { invalidatesPageProof } from './core/browserEffects'
import { receiptToolName, stepReceipt } from './core/receipt'
import type { CompletionStep } from './taskCompletion'
import { websitePrimaryHost } from './websiteIdentity'

export type AccountPage = 'signed_in' | 'signed_out' | 'sign_in_entry'
export type AccountGoal = 'logout' | 'login_then_logout'
export type AccountAction = { kind: 'account_hover' | 'logout'; origin: string; browserId: string; locator?: string }

const compact = (label: string) => label.replace(/\s+/g, '').toLowerCase()
const logout = /^(?:确认|确定)?(?:退出登录|退出登陆|登出|注销登录|signout|logout|logoff)$/i
const login = /^(?:账号|账户|密码|手机|立即|重新|用户)?(?:登录|登陆)$|^(?:signin|login)$/i
const accountMenu = /^(?:用户头像|头像|账户菜单|账号菜单|用户菜单|用户中心|账号中心|账户中心|个人资料|个人信息|个人中心|我的账号|我的账户|accountmenu|usermenu|profilemenu|myprofile|myaccount|useravatar|profile)$/i
const interactive = /^(?:link|button|menuitem)(?:[a-z]+)?$/i

export function webOrigin(value: unknown) {
  try {
    const url = new URL(String(value || ''))
    return /^(?:https?:)$/.test(url.protocol) && !url.username && !url.password ? url.origin : ''
  } catch { return '' }
}

const sameWebsite = (left: string, right: string) => {
  if (!left || !right) return false
  if (left === right) return true
  const a = new URL(left), b = new URL(right)
  return a.hostname !== b.hostname && a.protocol === b.protocol && a.port === b.port
    && Boolean(websitePrimaryHost(left)) && websitePrimaryHost(left) === websitePrimaryHost(right)
}

/** 只读取顶层快照中的控件和明确的状态文本，忽略嵌入页、帮助正文和错误页。 */
export function observeAccountPage(snapshot: string, requireLoginProof = false, loginInput = false): AccountPage | undefined {
  const lines = snapshot.split('\n').filter(line => /^- (?!iframe\b)/.test(line))
  const labels = lines.flatMap(line => {
    if (/\[disabled\]|\[hidden\]/.test(line)) return []
    const row = line.match(/^- ([\w-]+) "([^"]+)"/)
    return row ? [{ role: row[1], label: compact(row[2]) }] : []
  })
  const has = (pattern: RegExp) => labels.some(({ role, label }) => interactive.test(role) && pattern.test(label))
  if (!requireLoginProof && has(logout)) return 'signed_in'
  const signIn = has(login)
  const signedOut = labels.some(({ role, label }) => /^(?:text|status|heading|alert|generic)$/i.test(role)
    && /^(?:当前(?:登录)?状态[：:]?)?(?:未登录|已退出登录|退出登录成功|您尚未登录|signedout|loggedout)[。.!！]?$/i.test(label))
  if (requireLoginProof && has(logout) && (signIn || signedOut || loginInput)) return
  if ((signIn && loginInput) || (signedOut && signIn && !has(accountMenu))) return 'signed_out'
  // 访客页也可能保留个人中心导航。登录入口只有配合已核实的退出操作才能用来收尾。
  if (signIn) return 'sign_in_entry'
  if (requireLoginProof) {
    if (loginInput || signedOut) return
    // A profile link alone may be public. Only keep the classification, never the account label.
    const namedAccount = labels.some(({ role, label }) => /^(heading|status|text)$/.test(role)
      && /^(?:账号|账户|当前用户|account)[：:](?!未登录|游客|guest|请登录)\S+$/i.test(label))
    if (has(logout) || (namedAccount && (has(accountMenu) || has(/^(?:我的)?课程(?:菜单项(?:已访问)?)?$/)))) return 'signed_in'
    return
  }
  if (has(accountMenu)) return 'signed_in'
}

export function accountControl(name: string, args: Record<string, unknown>, refs: PageRef[]) {
  const candidates = refs.filter(ref => !ref.disabled && interactive.test(ref.role))
  const ref = name !== 'browser_click_text' && String(args.ref || '').trim()
  const selector = name !== 'browser_click_text' && String(args.selector || '').trim()
  const label = compact(String(args.text || ''))
  const matches = ref ? candidates.filter(item => item.id === ref)
    : selector ? candidates.filter(item => item.locator.by === 'css' && item.locator.value === selector)
      : candidates.filter(item => label && compact(item.name) === label)
  if (matches.length !== 1) return
  const target = matches[0]
  const nameKey = compact(target.name)
  const menu = isAccountMenu(target)
  const locator = JSON.stringify([target.locator.frameId || target.locator.framePath || '', target.locator.backend || target.locator.value, target.name])
  return { ref: target.id, locator, menu, logout: logout.test(nameKey) }
}

function isAccountMenu(ref: PageRef) {
  return accountMenu.test(compact(ref.name)) || /(?:avatar|profile-menu|account-menu|user-menu)\b/i.test(ref.locator?.by === 'css' ? ref.locator.value : '')
}

// Advertise hover up front for an account menu instead of failing a click
// because the user's sentence happened to mention signing out.
export function mayRevealAccountMenu(refs: PageRef[]) {
  return refs.some(ref => !ref.disabled && interactive.test(ref.role) && isAccountMenu(ref))
    && !refs.some(ref => !ref.disabled && interactive.test(ref.role) && logout.test(compact(ref.name)))
}

// 只有读页时声明的核验目标才能增加检查，不从用户话语、网页正文或助手总结推断操作。
export function accountTask(steps: readonly CompletionStep[]) {
  for (const step of steps) {
    if (step.name !== 'browser_get_page' || step.status !== 'done') continue
    const receipt = stepReceipt(step)
    if (receipt.accountGoal && receipt.accountOrigin && receipt.ok !== false && !receipt.denied
      && receipt.observation_id === step.id && receipt.observed_browser_id) {
      return { goal: receipt.accountGoal, origin: receipt.accountOrigin, browserId: receipt.observed_browser_id }
    }
  }
}

export function logoutEvidence(goalText: string | undefined, steps: CompletionStep[], browserId?: string, url?: string) {
  const task = accountTask(steps)
  const goal = task?.goal
  const clickedLogout = (step: CompletionStep) => (step.name === 'browser_click' || step.name === 'browser_click_text')
    && stepReceipt(step).accountAction?.kind === 'logout'
  if (!goal && !steps.some(clickedLogout)) return
  let latest: { page: AccountPage | undefined; origin: string } | undefined
  let initiallySignedIn = ''
  let loggedOutAt = ''
  let attempted = false
  const addressed = webOrigin(goalText?.match(/https?:\/\/[^\s，。；；、）)]+/i)?.[0])
  let site = addressed || task?.origin || ''
  if (task && (task.browserId !== browserId || !sameWebsite(task.origin, site))) {
    return '当前标签或站点与账号核验目标不符。请返回原标签检查，无法核实时报告阻塞。'
  }
  for (const step of steps) {
    const receipt = stepReceipt(step)
    if (invalidatesPageProof(step) || (receiptToolName(step.name, receipt) && !receipt.read_only)) latest = undefined
    if (clickedLogout(step) && receipt.accountAction) {
      attempted = true
      loggedOutAt = step.status === 'done' && receipt.ok === true && receipt.accountAction.browserId === browserId
        ? webOrigin(receipt.accountAction.origin) : ''
      if (!goal) site = loggedOutAt
    }
    if (step.name !== 'browser_get_page') continue
    // 失败、旧快照、导航后旧标签的观察都不能覆盖当前页。只认本次工具的宿主观察戳。
    latest = undefined
    if (!browserId || step.status !== 'done' || receipt.observed_browser_id !== browserId || receipt.observation_id !== step.id || !receipt.accountOrigin) continue
    site ||= receipt.accountOrigin
    if (!sameWebsite(site, receipt.accountOrigin)) continue
    latest = { page: receipt.accountPage, origin: receipt.accountOrigin }
    if (!attempted && receipt.accountPage === 'signed_in') initiallySignedIn = receipt.accountOrigin
    // A verified intermediate sign-out may be followed by a deliberate new login.
    if (!goal && (latest.page === 'signed_out' || latest.page === 'sign_in_entry') && sameWebsite(loggedOutAt, latest.origin)) {
      attempted = false
    }
  }
  if (!goal && !attempted && (!latest || latest.page === 'signed_in')) return ''
  if (latest && url && !sameWebsite(latest.origin, webOrigin(url))) latest = undefined
  if (!latest) return '退出尚未核实。用 browser_get_page 读取目标网站当前标签，确认已返回登录页或明确显示未登录。'
  if (latest.page === 'signed_in') return '当前快照仍有登录态。未看到退出入口时先用 browser_hover 悬停头像或账户菜单，再点出现的退出项并重新读取页面。'
  if (goal === 'login_then_logout' && !initiallySignedIn) return '还缺少本轮登录成功的页面观察。先完成并核对登录，再退出并重新读取页面。'
  const verifiedAction = sameWebsite(loggedOutAt, latest.origin)
  if (latest.page === 'signed_out' && ((!initiallySignedIn && !attempted) || verifiedAction)) return ''
  if (latest.page === 'sign_in_entry' && verifiedAction) return ''
  return '当前证据还不能确认退出。请在目标站使用已观察到的退出项，然后在新快照中核对登录表单或未登录状态；无法核对时报告阻塞。'
}
