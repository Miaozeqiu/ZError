import { dispatchSiteBrowserTool, siteNavigationFor } from '../browser/siteCapabilities'
/** Agent 浏览器工具。页面身份看网站地图，进度监控用 browser_watch。 */
import {
  clickBrowserElement,
  clickBrowserText,
  evalBrowserView,
  getBrowserState,
  goBackBrowserView,
  goForwardBrowserView,
  hostnameOf,
  listAppBrowsers,
  navigateBrowserView,
  patchAppBrowser,
  peekAppBrowserUrl,
  readBrowserFrameSrcs,
  readBrowserPage,
  reloadBrowserView,
  screenshotBrowserView,
  typeBrowserElement,
} from '../browser/appBrowser'
import { captchaScreenshotHint, collectPageCaptchaHits, materializeCaptchaImages } from '../browser/captchaImages'
import { asObject, evalBrowserFrames, evalBrowserViewMain, isCefEngine, isEvalActBusy, waitMs } from '../browser/eval'

import {
  actOnBrowser,
  actOnceOnBrowser,
  clickByLocator,
  cssSelectorFromArgs,
  fillByLocator,
  listCachedPageRefs,
  looksLikeCssSelector,
  observeAfterClick,
  pageHostMatches,
  pageHostOf,
  readPageSnapshot,
  resolveRefLocator,
} from '../browser/engine'
import { callProtocol, evaluate } from '../browser/protocol'
import { runElementAction, runFileUpload } from '../browser/engine/elementActions'
import { rememberLoginTyped } from './siteAccounts'
import { browserTaskIntent } from './browserTask'
import { compactStudyPanel, displaySiteName, formatSlimRefs, readBrowserLoop } from './browserLoop'
import { inspectEvalScript } from './browserEvalGuard'
import { siteGraphForUrl, siteGraphNodeForUrl, siteGraphUrlFromFrames } from '../browser/siteGraphCore'
import { getAgentPolicy } from './agentPolicy'
import { handleActTools } from './tools/act'
import { handleNavTools } from './tools/nav'
import { handlePageTools } from './tools/page'
import { handleCourseTools } from './tools/course'
import { missingHostNeeds } from './hostCapabilities'
import { missingNeedsNote, nextStep } from './nextStep'
import { currentBrowserDialog, handleBrowserEvents } from './tools/browserEvents'

const TYPE_DONE_HINT = '已写入输入框，没有按回车。'
const emptyPageSnaps = new Map<string, number>()

const graphNodeId = (url: string) => siteGraphNodeForUrl(url)?.id || ''

const withBudget = async <T,>(task: Promise<T>, ms: number, fallback: T) => {
  let timer = 0
  try {
    return await Promise.race([
      task,
      new Promise<T>((resolve) => {
        timer = window.setTimeout(() => resolve(fallback), ms)
      }),
    ])
  } finally {
    if (timer) window.clearTimeout(timer)
  }
}

const graphUrlOf = async (browserId: string, topUrl: string) => {
  const frames = await withBudget(readBrowserFrameSrcs(browserId).catch(() => [] as string[]), 800, [])
  return siteGraphUrlFromFrames(topUrl, frames)
}

const formatMissRefsHint = (browserId: string, _kind: 'fill' | 'click') => (
  formatSlimRefs(listCachedPageRefs(browserId), 12)
)

const typedResult = (
  raw: unknown,
  text: string,
  check?: { filled?: boolean; length?: number; password?: boolean; value?: string },
  missHint = '',
) => {
  const body = raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {}
  if (raw == null) return JSON.stringify({ ok: false, reason: 'unstable', error: '未收到填写回执，请先核对原输入框。', filled: false })
  if (body.ok === false) {
    return JSON.stringify({
      ...body,
      filled: false,
      hint: body.dispatched === true ? '请在原页面核实填写结果，不要重复填写。' : missHint || (body.hint ? String(body.hint) : undefined),
    })
  }
  const password = Boolean(check?.password || body.password)
  const length = Number(check?.length ?? body.length ?? 0) || 0
  const got = check?.value != null ? String(check.value) : ''
  const lengthMismatch = text.length > 0 && length > 0 && length !== text.length
  const valueMismatch = !password && got.length > 0 && got !== text
  if (lengthMismatch || valueMismatch) {
    return JSON.stringify({
      ok: false,
      reason: 'mismatch',
      filled: false,
      length,
      error: `框里的内容和要填的不一致（框内长度 ${length}，要填 ${text.length}）`,
    })
  }
  const filled = check ? Boolean(check.filled) : body.filled === true
  if (!filled) {
    return JSON.stringify({
      ok: false,
      error: '输入框还是空的，页面没吃到这次填写',
      filled: false,
      length,
      hint: missHint || undefined,
    })
  }
  return JSON.stringify({
    ok: true,
    ...body,
    text: password ? undefined : (got || body.text || text),
    filled: true,
    length,
    submitted: false,
    hint: TYPE_DONE_HINT,
  })
}

const currentUrl = async (browserId: string) => {
  const state = await getBrowserState(browserId).catch(() => null)
  return String(state?.url || listAppBrowsers().find((b) => b.id === browserId)?.url || '')
}

/** 以页内 location 为准；get_state 的 remembered_url 在 pageHeader 切换时会滞后。 */
/** 单页站（在浙学 /plan → /plan/detail）用 pushState 换页，本地记的地址不会变；这里顺手写回，活上下文才不会还说在目录。 */
const syncPeekedUrl = (browserId: string, url: string) => {
  const live = String(url || '').trim()
  if (!/^https?:/i.test(live)) return
  if (peekAppBrowserUrl(browserId) === live) return
  try {
    patchAppBrowser(browserId, { url: live })
  } catch {
    // 本地列表写不进去不影响本次动作
  }
}

const liveHref = async (browserId: string) => {
  const href = await evalBrowserViewMain(browserId, `(function(){ try { return String(location.href || ''); } catch (e) { return ''; } })()`).catch(() => '')
  const live = String(href || '').trim()
  if (live) {
    syncPeekedUrl(browserId, live)
    return live
  }
  return currentUrl(browserId)
}

export const executeBrowserTool = async (input: {
  excluded?: import('./clickExclusion').ClickExclusion
  name: string
  signal?: AbortSignal
  currentBrowser?: () => string
  args: Record<string, unknown>
  browserId: string
  sessionId: string
  wait: (ms: number) => Promise<void>
  onNavigation?: () => void
  role?: 'parent' | 'explore' | 'execute'
  jobId?: string
}): Promise<string> => {
  const { name, args, browserId, sessionId, wait, role, onNavigation } = input
  if (name === 'browser_dialog' || name === 'browser_downloads') return JSON.stringify(await handleBrowserEvents(input))
  const pendingDialog = await currentBrowserDialog(browserId).catch(() => null)
  if (pendingDialog) return JSON.stringify({ ok: name === 'browser_get_page' || name === 'browser_get_state', reason: 'invalid', dialog: pendingDialog, hint: '网页正在等待对话框操作，请用 browser_dialog 处理。' })
  // 旧提示仍可能让 Agent 点协议的 ref。统一走可验证的勾选操作。
  if (name === 'browser_click' && args.button !== 'right' && args.click_count !== 2 && args.effect === 'accept_terms'
    && listCachedPageRefs(browserId).some(ref => ref.id === args.ref && ref.role === 'checkbox')) {
    return executeBrowserTool({
      ...input, name: 'browser_set_checked', args: { items: [{ ref: args.ref, checked: true, effect: 'accept_terms' }] },
    })
  }
  const { packAgentPanel } = await import('../platform/panelAccess')
  // WebView2 exposes the live top-level URL. An eval against the outgoing page can
  // lose its title callback during a redirect and wait for the full native timeout.
  const nativeNavigation = name === 'browser_navigate' && !await isCefEngine()
  const loop = readBrowserLoop({
    url: nativeNavigation ? await currentUrl(browserId) : await liveHref(browserId),
    sessionId,
    panel: packAgentPanel(browserId),
  })

  const policy = getAgentPolicy()
  const failWithCard = (body: Record<string, unknown>, _href = loop.url) => (
    JSON.stringify({ ok: false, ...body })
  )
  const homeworkDoUrl = async () => {
    const { isHomeworkDoUrl } = await import('../browser/abstractions')
    const nowUrl = await currentUrl(browserId)
    return isHomeworkDoUrl(nowUrl) ? nowUrl : ''
  }
  // 作答页：看页始终允许；操作通过快照 ref；strict 禁止直接修改作业。
  if (['browser_click', 'browser_click_text', 'browser_hover', 'browser_type', 'browser_press', 'browser_set_checked', 'browser_select_option', 'browser_drag', 'browser_upload'].includes(name) && policy.permissionMode === 'strict') {
    if (await homeworkDoUrl()) {
      return JSON.stringify({
        ok: false, denied: true, dispatched: false, error: '当前为严格模式，作业页不要直接点或填写。',
        hint: '当前为严格模式。作答页先看快照，用题号和选项字母说明你要点哪一项。',
      })
    }
  }

  if (['browser_click','browser_click_text','browser_press','browser_eval'].includes(name)) {
    const { checkSubmission } = await import('./submitPolicy')
    const rejected = await checkSubmission({ ...input, url: loop.url })
    if (rejected) return rejected
    input.signal?.throwIfAborted()
  }

  const toolCtx = {
    name, args, browserId, sessionId, signal: input.signal, currentBrowser: input.currentBrowser,
    wait, role, loop, policy, failWithCard, platformTool: null, onNavigation,
    authorizeCheck: async (item: Record<string, unknown>, url: string) => {
      const { checkSubmission } = await import('./submitPolicy')
      const rejected = await checkSubmission({ ...input, args: item, url })
      return rejected ? JSON.parse(rejected) : undefined
    },
    currentUrl, graphUrlOf, liveHref, nativeNavigation,
    readBrowserPage, getBrowserState, peekAppBrowserUrl, emptyPageSnaps, callProtocol,
    graphNodeId, siteGraphNodeForUrl, navigation: siteNavigationFor(loop.url),
    browserTaskIntent, navigateBrowserView, evalBrowserView, pageHostMatches, pageHostOf, reloadBrowserView,
    goBackBrowserView, goForwardBrowserView, formatMissRefsHint, cssSelectorFromArgs, looksLikeCssSelector,
    resolveRefLocator, actOnBrowser, actOnceOnBrowser, clickByLocator, clickBrowserElement, clickBrowserText, asObject,
    observeAfterClick: async (id: string, result: Parameters<typeof observeAfterClick>[1], from: string, frame?: string) => {
      // Only clicks have a controller that verifies popup ownership and
      // requires an observation on the new tab. Never replay the action.
      const current = name === 'browser_click' || name === 'browser_click_text' ? input.currentBrowser : undefined
      input.signal?.throwIfAborted()
      if (current && current() !== id) return result
      const dialog = await currentBrowserDialog(browserId).catch(() => null)
      input.signal?.throwIfAborted()
      if (current && current() !== id) return result
      if (dialog) return { ok: true, dialog, hint: '网页打开了对话框，请用 browser_dialog 处理。' }
      const seen = await observeAfterClick(id, result, from, frame, input.signal, current)
      // Only our own start page can attest a shortcut. A matching pathname
      // on a remote origin or a stale tab URL is not sufficient.
      const home = typeof location !== 'undefined' && from === location.origin + '/browser-home.html'
      if (home && loop.url === from && !frame && seen.ok && seen.navigated && seen.snapshot) {
        return { ...seen, localShortcut: true }
      }
      return seen
    },
    rememberLoginTyped, typeBrowserElement, fillByLocator, waitMs, listAppBrowsers,
    readPageSnapshot, isEvalActBusy, displaySiteName, missingHostNeeds, missingNeedsNote, nextStep,
    screenshotBrowserView, collectPageCaptchaHits, materializeCaptchaImages, captchaScreenshotHint,
    evaluate, inspectEvalScript, readBrowserLoop, listCachedPageRefs, hostnameOf,
    siteGraphForUrl,
    syncPeekedUrl, patchAppBrowser, runElementAction, runFileUpload, currentBrowserDialog, typedResult,
    evalBrowserFrames,
    withBudget,
    compactStudyPanel,
    manageBrowserTab: async () => {
      const { browserIdsForChat, createChatBrowserTab, discardChatBrowser, ensureAgentBrowser } = await import('./agentBrowser')
      if (name === 'browser_close_tab') {
        const id = String(args.browser_id || '').trim()
        const active = await discardChatBrowser(sessionId, id)
        return { ok: true, closed: id, browser_id: active, hint: active ? '切换标签后先读取页面。' : undefined }
      }
      const { liveSession } = await import('./chatStore')
      const session = liveSession(sessionId)
      const url = new URL(String(args.url || ''))
      if (!session || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请填写完整的 HTTP(S) 地址')
      if (browserIdsForChat(session).length >= 16) throw new Error('当前对话已达到 16 个标签')
      input.signal?.throwIfAborted()
      const previous = session.browserId
      const tab = createChatBrowserTab(sessionId, { url: url.href, title: url.hostname })
      try {
        await ensureAgentBrowser(sessionId)
      } catch (error) {
        await discardChatBrowser(sessionId, tab.id)
        throw error
      }
      onNavigation?.()
      const canReturn = previous && previous !== tab.id && browserIdsForChat(liveSession(sessionId)).includes(previous)
      return {
        ok: true, browser_id: tab.id, url: url.href, previous_browser_id: canReturn ? previous : undefined,
        hint: canReturn ? '先读取新标签。查完参考资料后用 browser_select_tab 的 browser_id 传入 previous_browser_id 返回原页。' : '先读取新标签的页面。',
      }
    },
  }
  return dispatchBrowserTool(toolCtx)
}

/** 四个处理器都没认领，才是未知工具。测试用这份，不打真实页面。 */
export const dispatchBrowserTool = async (ctx: Record<string, any>): Promise<string> => {
  if (ctx.name === 'browser_dialog' || ctx.name === 'browser_downloads') return JSON.stringify(await ctx.handleBrowserEvents())
  if (ctx.name === 'browser_speech_input') {
    if ((ctx.role && ctx.role !== 'parent') || (ctx.args.action === 'arm' && ctx.policy.permissionMode === 'strict')) {
      return JSON.stringify({ ok: false, denied: true, error: '当前角色或严格模式不允许设置合成输入' })
    }
    const { handleSpeechInput } = await import('./tools/speechInput')
    return handleSpeechInput(ctx.browserId, ctx.args, ctx.signal)
  }
  if (ctx.name === 'browser_home_shortcuts') {
    const { handleBrowserHomeShortcuts } = await import('./tools/browserHomeShortcuts')
    return handleBrowserHomeShortcuts(ctx as Parameters<typeof handleBrowserHomeShortcuts>[0])
  }
  if (ctx.name === 'browser_request_credentials') {
    if (ctx.role === 'explore' || Object.keys(ctx.args).some(key => key !== 'replace_rejected')
      || (ctx.args.replace_rejected !== undefined && typeof ctx.args.replace_rejected !== 'boolean')) {
      return JSON.stringify({ ok: false, reason: 'invalid', error: '请在登录页执行此工具，仅支持布尔参数 replace_rejected。' })
    }
    const { requestChatLogin } = await import('./chatLogin')
    return JSON.stringify(await requestChatLogin(ctx.sessionId, ctx.browserId, ctx.signal, {
      replacingRejectedCredentials: ctx.args.replace_rejected === true,
    }))
  }
  const siteResult = await dispatchSiteBrowserTool(ctx)
  if (siteResult != null) return siteResult
  const coursed = await handleCourseTools(ctx)
  if (coursed != null) return coursed
  const navved = await handleNavTools(ctx)
  if (navved != null) return navved
  const acted = await handleActTools(ctx)
  if (acted != null) return acted
  const paged = await handlePageTools(ctx)
  if (paged != null) return paged
  return JSON.stringify({ error: `未知浏览器工具：${ctx.name}` })
}
