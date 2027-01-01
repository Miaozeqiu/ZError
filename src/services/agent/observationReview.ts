import { installedWebsiteRuntimeTool } from './websiteRepository'
import { PASSIVE_WEBSITE_COMMANDS } from './websiteRuntime/protocol'
import { isPassivePageRead } from './core/browserEffects'
import { singleClickRef } from './core/clickReview'
import { freshObservation } from './core/run'
import { cachedPageSnap, clipSnapshot, snapshotContentChanged } from '../browser/engine/pageSnap'
import type { ImportTaskStep } from '../app/importTasks'
import { isReadOnlyReviewGoal } from './taskGoals'
export { isReadOnlyReviewGoal } from './taskGoals'

// A rejected top-level document can answer a permission check, but it
// cannot prove the caller has obtained the requested restricted content.
function deniedDocument(steps: ImportTaskStep[], browserId: string, url: string) {
  const page = cachedPageSnap(browserId)
  const now = Date.now()
  if (!browserId || !url || page?.url !== url || page.httpStatus !== 403 || page.busy || page.protectedSnapshot
    || !freshObservation(page.at, now)) return
  const step = [...steps].reverse().find(s => s.kind === 'tool' && s.name.startsWith('browser_')
    && !['browser_finish', 'browser_todo', 'browser_run_status', 'browser_get_state', 'browser_find', 'browser_screenshot'].includes(s.name))
  if (!step || step.status !== 'done' || !['browser_click', 'browser_click_text', 'browser_get_page', 'browser_navigate',
    'browser_reload', 'browser_go_back', 'browser_go_forward', 'browser_scroll'].includes(step.name)) return
  try {
    const result = JSON.parse(step.result || '{}')
    if (result.httpStatus === 403 && result.url === url && !result.busy && !result.error && !result.snapshotStale
      && !result.snapshotError && !result.requiresRefresh && !result.tabChanged && !result.resultUncertain
      && (!result.observed_browser_id || result.observed_browser_id === browserId)
      && !!result.snapshot && (result.snapshot === page.snapshot || result.snapshot === clipSnapshot(page.snapshot).text)) return step
  } catch { /* Invalid data cannot prove a response status. */ }
}

/** 仅在网页复核时强制要求当前标签的证据。打开的空闲浏览器不能影响本地文件分析。 */
export function reviewEvidence(goal: string | undefined, steps: ImportTaskStep[], browserId: string, url: string) {
  const browserWork = steps.some(step => step.kind === 'tool' && step.name?.startsWith('browser_'))
  // 尚未调用任何业务工具时，也不能把用户明确要求的当页复核当成成功。
  // 这里仅保留缺证据状态，不触发读页，也不妨碍在本机查题、读文件。
  const unobserved = browserId && url && goal && !steps.some(step => step.kind === 'tool' && step.name !== 'load_agent_tools')
    && !/(?:附件|本地|本机|文件|题库)/.test(goal) && (goal.includes('只读') || goal.includes('当前'))
  const requested = Boolean((browserWork || unobserved) && goal && isReadOnlyReviewGoal(goal))
  const denied = deniedDocument(steps, browserId, url)
  const verified = requested || denied?.name === 'browser_get_page'
    ? verifiedRead(goal || '', steps, browserId, url, Date.now()) : undefined
  const observation = requested ? verified : undefined
  // A fresh page can confirm content but cannot retroactively prove the
  // effect of an arbitrary click, including one that stayed on this tab.
  const unverified = requested && !observation && readAfterUnverifiedClick(steps, browserId, url)
  return {
    reviewRequested: requested,
    ...(denied ? { accessDenied: true } : {}),
    ...(denied?.name === 'browser_get_page' && denied.id === verified ? { accessRead: verified } : {}),
    ...(unverified === 'popup' ? { unattestedPopupRead: true } : {}),
    ...(unverified === 'click' ? { unattestedClickRead: true } : {}),
    reviewObservationId: observation,
  }
}

function readAfterUnverifiedClick(steps: ImportTaskStep[], browserId: string, url: string) {
  let unverified: 'popup' | 'click' | undefined
  const now = Date.now()
  for (const step of steps) {
    if (step.status !== 'done' || !step.result) continue
    const click = step.name === 'browser_click' || step.name === 'browser_click_text'
    if (!click && step.name !== 'browser_get_page') continue
    try {
      const r = JSON.parse(step.result)
      if (click && r.ok === true && r.dispatched !== false) {
        if (r.tabChanged && !r.popupNavigation) unverified = 'popup'
        else if (!r.tabChanged && !r.disclosure && !r.linkNavigation && !r.panelView) unverified = 'click'
      }
      // A successful browser_get_page is often the raw page without an ok
      // property. Only the host adds the current observation identity.
      if (!click && unverified && browserId && url && typeof r.url === 'string' && r.url.split('#')[0] === url.split('#')[0] &&
        r.observed_browser_id === browserId && (r.ok === true || (r.ok === undefined && typeof r.snapshot === 'string' && !!r.snapshot.trim())) &&
        r.observation_id === step.id && freshObservation(r.observed_at, now) &&
        !r.snapshotStale && !r.empty && !r.busy && !r.error && !r.requiresRefresh && !r.snapshotError && !r.denied &&
        !r.resultUncertain && !r.loading && !r.pageLoadTimedOut && !r.pendingOperations?.length) return unverified
    } catch { /* Lack of a valid receipt never grants completion. */ }
  }
}

// 只读复核不等于课程完成：本轮必须有宿主确认的当前页面证据，且未执行修改操作。
export const reviewObservationId = (goal: string | undefined, steps: ImportTaskStep[], browserId: string, url: string,
  now = Date.now()): string | undefined => {
  if (!goal || !isReadOnlyReviewGoal(goal) || !browserId || !url) return
  return verifiedRead(goal, steps, browserId, url, now)
}

function verifiedRead(goal: string, steps: ImportTaskStep[], browserId: string, url: string, now: number): string | undefined {
  const auxiliary = new Set(['load_agent_tools', 'read_agent_skill', 'read_agent_skill_file', 'list_agent_skills',
    'search_conversation_history', 'read_conversation_history', 'browser_get_state', 'browser_find', 'browser_run_status'])
  const stay = /(?:不(?:要|得|能|许|用|允许)?|别|禁止|勿)(?:再|去)?(?:跳转|切换|导航|离开|换页|翻页|进入其他|打开(?:新标签|链接))|(?:只|仅)(?:在|看|查看|核对|复核|读取|检查)当前(?:页|标签|窗口|小节)/.test(goal)
  let latest: string | undefined
  let lastPage: { id: string; snapshot: string } | undefined
  let popup: { from: string; to: string; read: boolean } | undefined
  const awaitingLogin = new Set<string>()
  for (const step of steps) {
    if (step.kind !== 'tool' || step.name === 'browser_finish') continue
    const name = step.name || ''
    if (step.status === 'failed') {
      // A transient read failure or an explicitly undelivered locator
      // cannot prove anything. Require a new observation, but keep the
      // entire review blocked for denials and uncertain effects.
      try {
        const failed = JSON.parse(step.result || '{}')
        if (failed.ok !== false || failed.denied || failed.resultUncertain || failed.userTakeover ||
          failed.clickDispatched || failed.dispatched === true || failed.tabChanged || failed.navigated ||
          failed.challenge || failed.captcha || failed.pendingOperations?.length) return
        const missed = name === 'browser_click' && failed.dispatched === false &&
          ['not_found', 'covered', 'stale', 'ambiguous'].includes(failed.reason)
        const unread = name === 'browser_get_page' &&
          (failed.recovery?.code === 'network' || failed.reason === 'timeout')
        const staleRead = name === 'browser_find' && failed.reason === 'stale' && failed.requiresRefresh === true &&
          failed.snapshotStale === true && ['queue', 'evaluation'].includes(failed.snapshotTimeout)
        const waited = name === 'browser_wait' && failed.reason === 'timeout' && !JSON.parse(step.arguments || '{}').fn
        if (!missed && !unread && !staleRead && !waited) return
        if (popup) popup.read = false
        latest = undefined
        continue
      } catch { return }
    }
    if (step.status !== 'done') return
    if (auxiliary.has(name)) continue
    try {
      const result = JSON.parse(step.result || '{}')
      if (!result || result.ok === false || result.error || result.denied || result.resultUncertain) return
      const fresh = !result.snapshotStale && !result.empty && !result.busy && !result.loading && !result.pageLoadTimedOut
        && !result.challenge && !result.loginRequired && !result.captcha && !result.protectedSnapshot && !result.userTakeover
        && !result.requiresRefresh && !result.snapshotError && !result.pendingOperations?.length && result.observation_id === step.id
        && freshObservation(result.observed_at, now)
      if (name === 'browser_click') {
        const proof = result.linkNavigation || result.disclosure || result.panelView
        if (proof) {
          if (result.panelView && (result.linkNavigation || result.disclosure || popup || !proof.revealed ||
            result.requiresRefresh || result.snapshotStale || result.busy || result.loading || result.snapshotError ||
            result.challenge || result.loginRequired || result.pendingOperations?.length ||
            /(?:不(?:要|许|得|用|能)?|无需|禁止|别|勿)(?:再|去|自动)?(?:切换|换栏|换页)|(?:然后|接着|再|顺便|并|同时)(?:替我|帮我|去)?(?:报名|预[定约]|加入|购买|支付|投票|参加|退出|发布|选课|退课)/.test(goal))) return
          if (result.linkNavigation) {
            if (stay || popup || result.disclosure || result.navigated !== true
              || /(?:然后|接着|再|顺便|并|同时|帮我)(?:替我|帮我|去)?(?:报名|预[定约]|加入|购买|支付|投票|参加|退出|发布|选课|退课)/.test(goal)) return
          } else if (result.navigated) return
          if (result.ok !== true || result.tabChanged || result.popupNavigation || !proof.browserId
            || proof.call !== step.id || !proof.ref || proof.ref !== singleClickRef(JSON.parse(step.arguments || '{}'))
            || /(?:不(?:要|许|用|能|得|允许)?|无需|禁止|别|勿)(?:再|去|自动)?(?:点击|点开|展开|操作)/.test(goal)) return
          latest = proof.revealed === true && proof.browserId === browserId && result.url === url
            && freshObservation(proof.at, now) ? step.id : undefined
          continue
        }
        const target = result.popupNavigation
        if (stay || popup || result.ok !== true || result.tabChanged !== true || !target || target.call !== step.id
          || !target.from || !target.to || target.from === target.to) return
        popup = { from: target.from, to: target.to, read: false }
        latest = undefined
        continue
      }
      if (popup && name === 'browser_select_tab') {
        if (!popup.read || result.browser_id !== popup.from) return
        popup = undefined
      }
      if (popup && name === 'browser_get_page' && fresh && result.observed_browser_id === popup.to) popup.read = true
      // Waiting on a slow page is legitimate, but its pre-wait contents
      // cannot attest to the state of the page after loading.
      if (name === 'browser_wait' || name === 'browser_scroll') {
        if (name === 'browser_wait' && !isPassivePageRead(step)) return
        const proof = result.stationaryReview
        if (name === 'browser_scroll' && latest && lastPage?.id === latest && proof?.page === latest
          && proof.call === step.id && proof.browserId === browserId && result.url === url
          && result.scrolled === false && result.deltaX === 0 && result.deltaY === 0
          && typeof result.snapshot === 'string' && result.snapshot.trim()
          && !snapshotContentChanged(lastPage.snapshot, result.snapshot)) continue
        latest = undefined
        continue
      }
      if (name === 'browser_eval') {
        if (!isPassivePageRead(step)) return
        continue
      }
      if (name === 'browser_site_graph' && ['get', 'list'].includes(JSON.parse(step.arguments || '{}').action)) continue
      if (name === 'browser_todo' && result.ok === true) continue
      // Older clients navigated the current tab for list as well.
      if (name === 'browser_home_shortcuts' && JSON.parse(step.arguments || '{}').action === 'list'
        && result.ok === true && result.pagePreserved === true) continue
      // Navigating does not prove the goal. Only a later observation of the
      // selected tab can do so. Never reuse a previous tab's proof.
      if (['browser_navigate', 'browser_open_tab', 'browser_select_tab'].includes(name)
        || (name === 'browser_home_shortcuts' && JSON.parse(step.arguments || '{}').action === 'list')) {
        if (stay || result.ok !== true || (name === 'browser_navigate' && !/^https?:\/\//i.test(result.url))) return
        latest = undefined
        continue
      }
      if (name !== 'browser_get_page' && name !== 'browser_screenshot') {
        const binding = installedWebsiteRuntimeTool(name)
        if (!binding) return
        if (result.result?.ok === false || result.result?.noProgress || result.result?.pageLoadTimedOut) return
        // Only host fields bound to this installation count. Ignore any
        // navigation/read-only claims inside the package's result. Legacy
        // receipts without these fields can only come from passive tools.
        if (result.read_only === undefined && result.navigation_only === undefined && result.authentication_only === undefined
          && result.document_list_only === undefined && !result.repository) {
          if (!binding.tool.commands.every(op => PASSIVE_WEBSITE_COMMANDS.has(op) && op !== 'state.write' && op !== 'service.request')) return
        } else {
          if (result.ok !== true || result.repository?.id !== binding.siteId || result.repository?.revision !== binding.revision ||
            result.repository?.sha256 !== binding.runtime.bundle.sha256) return
          const site = binding.siteId + '@' + binding.revision
          const login = name.endsWith('__login') && binding.tool.name === 'login'
          if (result.result?.loginRequired || result.result?.status === 'login_required') {
            // Reading a list can encounter the sign-in page before any data.
            // It neither proves task progress nor taints a later verified login.
            if (result.read_only !== true || result.navigation_only || result.authentication_only ||
              result.result.challenge || result.result.loggedIn === true || result.workflowPending) return
            awaitingLogin.add(site)
            latest = undefined
            continue
          }
          if (result.document_list_only === true) {
            const data = result.result
            if (login || result.read_only !== true || result.observed !== false || result.navigation_only
              || result.authentication_only || result.observation_id || result.observed_browser_id || result.observed_at != null
              || result.workflowPending || !data || data.workflowPending || data.challenge || data.loggedIn === false
              || data.complete === false || data.status === 'pending' || data.watching) return
            // Location alone cannot confirm the goal or reuse an earlier read.
            latest = undefined
            continue
          }
          if (result.authentication_only === true || (login && result.result?.loggedIn === true)) {
            // A scoped login may precede a review. It can never be its proof.
            const passive = result.read_only === true && !result.navigation_only && !result.authentication_only
            const navigation = result.read_only === false && result.navigation_only === true && !result.authentication_only
            const authenticated = result.read_only === false && !result.navigation_only && result.authentication_only === true
            if (!login || !(passive || navigation || authenticated) || (stay && !passive)
              || (authenticated && /(?:不(?:要|许|用|能|得)?|无需|禁止|别)(?:再|自动|重新|使用|输入|填写|提交|点击)*(?:登[录陆]|密码|凭据|账号|表单)/.test(goal))
              || result.observed !== true || result.observation_id !== step.id || !result.observed_browser_id || !Number.isFinite(result.observed_at)
              || result.result?.loggedIn !== true || result.result.challenge || result.result.loginRequired || result.workflowPending) return
            awaitingLogin.delete(site)
            latest = undefined
            continue
          }
          if (!stay && result.navigation_only === true && result.read_only === false) {
            latest = undefined
            if (result.observed === false) continue
          } else if (result.read_only !== true || result.navigation_only === true) return
          if (result.observed !== true) return
        }
        // A loading / pending read supersedes earlier data. A later settled
        // observation can still answer the question. The status of an item
        // in the returned list is not the status of the tool invocation.
        const data = result.result
        if (result.status === 'pending' || result.watching || result.challenge
          || data?.status === 'pending' || data?.watching || data?.loading || data?.challenge) {
          latest = undefined
          continue
        }
      }
      latest = fresh && result.observed_browser_id === browserId
        && (!result.url || String(result.url).split('#')[0] === url.split('#')[0]) ? step.id : undefined
      if (name === 'browser_get_page' && latest && result.url === url && !result.snapshotTruncated
        && typeof result.snapshot === 'string' && result.snapshot.trim()) lastPage = { id: latest, snapshot: result.snapshot }
    } catch { return }
  }
  return awaitingLogin.size || (popup && (!popup.read || popup.to !== browserId)) ? undefined : latest
}
