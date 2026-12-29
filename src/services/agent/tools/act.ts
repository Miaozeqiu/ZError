import { logAgentDebug } from '../debugLog'
import type { BrowserLocator } from '../../browser/engine/types'
import { handleCheckTool } from './check'
import { resultOrderHint } from './resultOrderHint'

import { observedJson } from '../../browser/engine'
import { explainEvalError, videoSnapshotNote } from '../../browser/eval'
import { cachedPageSnap, invalidatePageSnap } from '../../browser/engine/pageSnap'
import { isNativeSelectRef, rememberPageRefs } from '../../browser/engine/refs'
import { BROWSER_KEY_MODIFIERS, BROWSER_PRESS_KEYS } from '../toolDefs/browserPrimitiveTools'
import { attachActionSnapshot, waitForNavigation } from '../../browser/engine/wait'
import { scrollRegionScript } from '../../browser/engine/scrollRegions'
import { hoverScreenshotPoint } from '../../browser/engine/pointer'
import { hasWrittenLogin, recordLoginFill } from '../../browser/engine/loginFrame'

export const handleActTools = async (ctx: Record<string, any>): Promise<string | null> => {
  const {
    name,
    navigation,
    args,
    browserId,
    sessionId,
    wait,
    role,
    loop,
    policy,
    currentUrl,
    graphUrlOf,
    callProtocol,
    graphNodeId,
    browserTaskIntent,
    formatMissRefsHint,
    cssSelectorFromArgs,
    looksLikeCssSelector,
    resolveRefLocator,
    actOnBrowser,
    clickByLocator,
    clickBrowserText,
    observeAfterClick,
    asObject,
    rememberLoginTyped,
    fillByLocator,
    evaluate,
    inspectEvalScript,
    listCachedPageRefs,
    getBrowserState: _gs,
    evalBrowserFrames,
    withBudget,
    typedResult,
  } = ctx
  if (name === 'browser_press') {
    const key = String(args.key || '')
    const modifiers = args.modifiers ?? []
    if (!BROWSER_PRESS_KEYS.includes(key) || !Array.isArray(modifiers) || modifiers.some(mod => !BROWSER_KEY_MODIFIERS.includes(mod)) || new Set(modifiers).size !== modifiers.length) {
      return JSON.stringify({ ok: false, reason: 'invalid', error: '不支持的按键或修饰键' })
    }
    const from = await currentUrl(browserId)
    const result = await callProtocol(browserId, 'press', { key, ...(modifiers.length ? { modifiers } : {}) })
    return JSON.stringify(await observeAfterClick(browserId, asObject(result), from))
  }
  if (name === 'browser_select_option' || name === 'browser_scroll' || name === 'browser_drag') {
    const action = name === 'browser_select_option' ? 'select' : name === 'browser_scroll' ? 'scroll' : 'drag'
    const ref = String((action === 'drag' ? args.from_ref : args.ref) || '').trim()
    const selector = String(args.selector || '').trim()
    const frame = String(args.frame || '').trim() || undefined
    const invalid = (error: string) => JSON.stringify({ ok: false, reason: 'invalid', error })
    if (action === 'select' && (typeof args.value === 'string') === Array.isArray(args.values)) return invalid('请选择 value 或 values 中的一项')
    if ((ref && (selector || frame)) || (frame && !selector) || (action !== 'scroll' && !ref && !selector)) return invalid('请使用当前快照的 ref，或使用已核实的 selector 和可选 frame')
    const scopedScroll = action === 'scroll' && (args.region != null || args.edge != null)
    if (scopedScroll && ((args.region != null && !args.region) || ref || selector || frame ||
      (args.edge != null && (!['start', 'end'].includes(args.edge) || args.amount != null)))) {
      return invalid('纵向滚动只用 edge=start/end 或 amount 其中一项。滚动内层列表时另传 region。')
    }
    const locator: BrowserLocator | undefined = ref ? await resolveRefLocator(browserId, ref) : selector ? { by: 'css', value: selector, frame } : undefined
    const other: BrowserLocator | undefined = action === 'drag' ? await resolveRefLocator(browserId, String(args.to_ref || '')) : undefined
    if ((ref && !locator) || (action === 'drag' && !other)) return observedJson(browserId, { ok: false, reason: 'invalid', requiresRefresh: true, error: '拖放或控件的 ref 已失效，请使用新快照' })
    const delta = (amount: unknown, fallback: number) => Number.isFinite(Number(amount)) ? Math.max(-20000, Math.min(20000, Number(amount))) : fallback
    const params = action === 'scroll' ? { x: delta(args.horizontal, 0), y: delta(args.amount, args.horizontal == null ? 600 : 0) }
      : action === 'drag' ? { mode: args.mode === 'pointer' ? 'pointer' : 'html' } : { value: args.value, values: args.values }
    const snap = action === 'scroll' ? cachedPageSnap(browserId) : null
    const stale = () => JSON.stringify({ ok: false, reason: 'stale', requiresRefresh: true, error: '滚动区域已变化，先读取当前页。' })
    const switched = () => ctx.currentBrowser && ctx.currentBrowser() !== browserId
    let result
    if (scopedScroll) {
      const { region: id, edge } = args
      // Only an explicitly unscoped edge targets the root. An unknown or
      // stale region must never fall back to scrolling the whole document.
      const region = id === undefined ? null : snap?.scrollRegions?.find(r => r.id === id)
      ctx.signal?.throwIfAborted()
      if (!snap || region === undefined || snap.protectedSnapshot || snap.sensitive || snap.captcha || snap.httpStatus || switched()) return stale()
      result = asObject(await ctx.evalBrowserView(browserId, scrollRegionScript(region, snap.url, params.x!, params.y!, edge)))
      ctx.signal?.throwIfAborted()
      if (switched()) return stale()
      if (!result.ok) return JSON.stringify(result)
    } else {
      result = await ctx.runElementAction(browserId, action, params, locator, other)
    }
    if (snap && result.ok && (result.deltaY || result.deltaX) && !snap.protectedSnapshot && !snap.sensitive && !snap.captcha) {
      // Let a passive listener start a request; do not repeat the action.
      await ctx.waitMs(120)
      await waitForNavigation(browserId, {
        from: snap.url, settleBusy: 'pending', afterScroll: true, signal: ctx.signal, currentBrowser: ctx.currentBrowser,
      })
      ctx.signal?.throwIfAborted()
      if (switched()) return stale()
    }
    const stationary = action === 'scroll' && result.ok === true && result.deltaX === 0 && result.deltaY === 0
    const receipt = stationary ? { ...result, scrolled: false,
      hint: '滚动目标没有移动。快照也包含已加载的屏外内容，不要反复滚动。查缺项用 browser_find；确需滚动时核对实际滚动容器。' } : result
    return observedJson(browserId, receipt, locator?.frameId || locator?.frame || locator?.framePath)
  }
  if (name === 'browser_set_checked') {
    const from = await currentUrl(browserId)
    return JSON.stringify(await handleCheckTool(browserId, args, async item => {
      await wait(0)
      if (await currentUrl(browserId) !== from) throw new Error('页面已跳转，停止本批操作，请重新读取页面')
      return ctx.authorizeCheck?.(item, from)
    }))
  }
  if (name === 'browser_upload') {
    const ref = String(args.ref || '').trim()
    const selector = String(args.selector || '').trim()
    const frame = String(args.frame || '').trim() || undefined
    if ((!ref && !selector) || (ref && (selector || frame))) return JSON.stringify({ ok: false, reason: 'invalid', error: '用 ref，或 selector 和可选 frame 指定文件输入框' })
    const locator = ref ? await resolveRefLocator(browserId, ref) : { by: 'css', value: selector, frame }
    if (!locator) return observedJson(browserId, { ok: false, reason: 'invalid', requiresRefresh: true, error: '请使用新快照定位文件控件' })
    const result = await ctx.runFileUpload(browserId, locator, ctx.signal)
    const dialog = await ctx.currentBrowserDialog(browserId)
    return dialog ? JSON.stringify({ ...result, dialog, hint: '网页打开了对话框，请用 browser_dialog 处理。' })
      : observedJson(browserId, result, locator.frameId || locator.frame || locator.framePath)
  }
  if (name === 'browser_hover') {
    const ref = String(args.ref || '').trim()
    const selector = String(args.selector || '').trim()
    const frame = String(args.frame || '').trim() || undefined
    const point = args.point as Record<string, unknown> | undefined
    if ([ref, selector, point].filter(Boolean).length !== 1 || (frame && !selector)) {
      return JSON.stringify({ ok: false, reason: 'invalid', error: '请只使用 ref、selector 或截图坐标 point 中的一种，frame 只与 selector 一起使用。' })
    }
    const locator: BrowserLocator | null = ref
      ? await resolveRefLocator(browserId, ref)
      : selector ? { by: 'css', value: selector, frame } : null
    if (!locator && !point) return observedJson(browserId, { ok: false, reason: 'invalid', requiresRefresh: true,
      error: `当前快照没有 ref ${ref}，请使用新快照中的 ref。` })

    const initial = cachedPageSnap(browserId)
    const acted = asObject(point ? await hoverScreenshotPoint(browserId, sessionId, point, ctx.signal)
      : await actOnBrowser(browserId, { op: 'hover', locator }))
    if (acted.requiresRefresh) { invalidatePageSnap(browserId); rememberPageRefs(browserId, []) }
    if (!acted.ok && point && !acted.requiresRefresh) return JSON.stringify(acted)
    if (acted.ok) await wait(250)
    const observed = await attachActionSnapshot(browserId, { ...acted, ok: acted.ok === true },
      locator?.frameId || acted.frameId || locator?.frame || locator?.framePath, Boolean(point))
    const latest = cachedPageSnap(browserId)
    if (!acted.ok || observed.snapshotStale || !initial || !latest || latest === initial || latest.url !== initial.url) return JSON.stringify(observed)
    // 对比控件本身，快照 ref 重编号不会让旧控件看起来像刚出现。
    const key = (item: typeof latest.refs[number]) => JSON.stringify([item.locator.frameId || item.framePath || '', item.role, item.name, item.locator.backend || item.locator.value])
    const old = new Set(initial.refs.map(key))
    const revealed = latest.refs.filter(item => ['menuitem', 'link', 'button'].includes(item.role) && !item.disabled && !old.has(key(item)))
      .slice(0, 10).map(item => ({ ref: item.id, role: item.role, name: item.name }))
    return JSON.stringify(revealed.length ? { ...observed, revealed } : observed)
  }
  const textOnlyClick = name === 'browser_click' && !String(args.ref || '').trim() && !String(args.selector || '').trim() && Boolean(String(args.text || '').trim())
  if (name === 'browser_click' && (args.button === 'right' || args.click_count === 2) && (textOnlyClick || args.effect === 'accept_terms' || (args.button === 'right' && args.click_count === 2))) {
    return JSON.stringify({ ok: false, reason: 'invalid', error: '右键或双击需提供 ref 或 selector，且不能用于勾选协议。' })
  }
  if (name === 'browser_click' && !textOnlyClick) {
    const from = await currentUrl(browserId)
    const ref = String(args.ref || '').trim()
    const selector = String(args.selector || '').trim()
    const css = cssSelectorFromArgs(ref, selector)
    const nth = Number(args.nth) > 0 ? Number(args.nth) : undefined
    const frame = String(args.frame || '').trim() || undefined
    const missHint = () => frame ? '请重新核对目标子框与其中的控件，不要改点顶层同名控件。' : formatMissRefsHint(browserId, 'click')
    const runClick = async (locator: BrowserLocator) => {
      if (locator.login) {
        if (locator.login.action !== 'submit' || frame || nth || selector || args.button === 'right' || args.click_count === 2) {
          return JSON.stringify({ ok: false, dispatched: false, reason: 'invalid', error: '内嵌登录仅支持单击当前登录按钮的 ref。' })
        }
        const result = await callProtocol(browserId, 'login_frame', locator.login)
        if (result.ok !== true) return JSON.stringify(result)
        return JSON.stringify(await observeAfterClick(browserId, result, from, locator.login.binding.frameId))
      }
      const target = { ...locator, nth: locator.nth ?? nth, frame: locator.frame ?? frame }
      const acted = args.button === 'right' || args.click_count === 2
        ? await actOnBrowser(browserId, { op: args.button === 'right' ? 'rightclick' : 'dblclick', locator: target })
        : await clickByLocator(browserId, target)
      if (acted.requiresRefresh) { invalidatePageSnap(browserId); rememberPageRefs(browserId, []) }
      const seen = await observeAfterClick(browserId, acted, from, acted.requiresRefresh ? undefined : target.frameId || acted.frameId || target.frame || target.framePath)
      return JSON.stringify(acted.ok ? seen : { ...seen, hint: [seen.hint, missHint()].filter(Boolean).join(' ') })
    }
    if (ref && !looksLikeCssSelector(ref)) {
      const locator = await resolveRefLocator(browserId, ref)
      if (locator) return runClick(locator)
      if (css) return runClick({ by: 'css', value: css })
      return observedJson(browserId, {
        ok: false,
        error: `当前快照没有 ref ${ref}。请使用最新成功快照中的 ref；CSS 选择器应放在 selector 参数中。`,
        hint: missHint(),
      })
    }
    if (!css) {
      return JSON.stringify({
        ok: false,
        error: '缺少点击目标。请传入当前快照中的 ref、已核实的 CSS selector，或页面可见文字 text。',
        hint: missHint(),
      })
    }
    return runClick({ by: 'css', value: css, nth, frame })
  }
  if (name === 'browser_click_text' || textOnlyClick) {
    const text = String(args.text || '').trim()
    const nth = Number(args.nth) > 0 ? Number(args.nth) : undefined
    const frame = String(args.frame || '').trim() || undefined
    if (!text) return JSON.stringify({ error: '缺少 text' })
    const nowUrl = await currentUrl(browserId)
    const shellId = graphNodeId(await graphUrlOf(browserId, nowUrl))
    if (navigation.isShell(shellId, nowUrl) && /搜索|查找/.test(text)) {
      if (policy.permissionMode === 'strict') return JSON.stringify({ ok: false, error: navigation.shellHint })
    }
    if (navigation.isHomeworkDetour(nowUrl, text) && browserTaskIntent(sessionId) === 'homework') {
      if (policy.permissionMode === 'strict') return JSON.stringify({ ok: false, error: navigation.homeworkHint })
    }
    const from = nowUrl
    // DOM 补充控件不一定在 AX 树里。唯一的精确快照命中优先使用原来的节点/frame 身份。
    const compact = (value: string) => String(value || '').replace(/\s+/g, '')
    const refs = typeof listCachedPageRefs === 'function' ? listCachedPageRefs(browserId) : []
    const matches = refs.filter((item: any) => !item.disabled && compact(item.name) === compact(text)
      && (!frame || [item.locator?.frame, item.locator?.frameId, item.locator?.framePath].includes(frame)))
    if (matches.length === 1 && !nth) {
      const locator = matches[0].locator
      if (locator.login) return JSON.stringify({ ok: false, dispatched: false, reason: 'invalid',
        error: '内嵌登录请用 browser_click 和当前登录按钮的 ref，避免误点其他控件。' })
      const acted = await clickByLocator(browserId, locator)
      if (acted.requiresRefresh) { invalidatePageSnap(browserId); rememberPageRefs(browserId, []) }
      return JSON.stringify(await observeAfterClick(browserId, acted, from,
        acted.requiresRefresh ? undefined : locator.frameId || locator.frame || locator.framePath))
    }
    let clicked = await withBudget(
      (nth || frame
        ? clickByLocator(browserId, { by: 'text', value: text, nth, frame })
        : clickBrowserText(browserId, text)
      ).catch((error) => (
        { ok: false, error: error instanceof Error ? error.message : String(error) }
      )),
      10000,
      { ok: false, error: `点击「${text}」超时` },
    ) as { ok?: boolean; error?: string; text?: string }
    if (clicked?.ok) {
      if (navigation.isNavigationTab(text)) return JSON.stringify(clicked)
      const seen = await observeAfterClick(browserId, { ok: true, text: clicked.text || text }, from, frame)
      return JSON.stringify(seen)
    }
    if (!clicked?.error) {
      return observedJson(browserId, { ok: false, error: `没有找到「${text}」`, hint: formatMissRefsHint(browserId, 'click') })
    }
    return observedJson(browserId, {
      ...(clicked && typeof clicked === 'object' ? clicked as Record<string, unknown> : { ok: false, error: String(clicked) }),
      hint: formatMissRefsHint(browserId, 'click'),
    }, frame)
  }
  if (name === 'browser_type') {
    const ref = String(args.ref || '').trim()
    const selector = String(args.selector || '').trim()
    const secret = String(args.secret_ref || '')
    if (secret && args.text !== undefined) return JSON.stringify({ ok: false, error: 'text 与 secret_ref 不能同时填写' })
    const text = String(args.text ?? '')
    if (!secret && /\{\{secret:/.test(text)) return JSON.stringify({ ok: false, error: '敏感变量必须放在 secret_ref，不能当作普通文字填写。' })
    const nowUrl = await currentUrl(browserId)
    const onSpaceShell = navigation.isShell(graphNodeId(await graphUrlOf(browserId, nowUrl)), nowUrl)
    if (onSpaceShell && policy.permissionMode === 'strict') {
      return JSON.stringify({ ok: false, error: navigation.shellHint })
    }
    const css = cssSelectorFromArgs(ref, selector)
    const nth = Number(args.nth) > 0 ? Number(args.nth) : undefined
    const frame = String(args.frame || '').trim() || undefined
    const missHint = () => frame ? '请重新核对目标子框与其中的输入框，不要改填顶层同名输入框。' : formatMissRefsHint(browserId, 'fill')
    const runFill = async (locator: BrowserLocator) => {
      if (locator.login) {
        if (!secret || locator.login.action === 'submit' || frame || nth || selector) {
          return JSON.stringify({ ok: false, dispatched: false, reason: 'invalid', error: '内嵌登录只接受当前字段 ref 和对应的 secret_ref。' })
        }
        const result = await callProtocol(browserId, 'login_frame', { ...locator.login, secret_ref: secret })
        if (result.ok && result.filled) {
          invalidatePageSnap(browserId)
          return JSON.stringify({ ...result, protectedSnapshot: true, hint: recordLoginFill(locator.login, result.nextField) })
        }
        return JSON.stringify(result)
      }
      const target = { ...locator, nth: locator.nth ?? nth, frame: locator.frame ?? frame }
      if (secret) return JSON.stringify(await callProtocol(browserId, 'fill_secret', { locator: target, secret_ref: secret }))
      const written = await fillByLocator(browserId, target, text)
      if (written.ok) rememberLoginTyped(nowUrl, `${locator.value} ${locator.name || ''}`, text)
      const result = JSON.parse(typedResult(written, text, undefined, missHint()))
      if (result.ok && result.filled && (locator.role === 'searchbox' || /搜索|查找|检索|\bsearch\b/i.test(locator.name || ''))) {
        result.searchField = true
        result.hint = '已填入搜索词，尚未按回车。若要搜索且输入框仍有焦点，可用 browser_press(key="Enter")。'
      }
      return observedJson(browserId, result,
        target.frameId || written.frameId || target.frame || target.framePath)
    }
    if (ref && !looksLikeCssSelector(ref)) {
      const locator = await resolveRefLocator(browserId, ref)
      if (locator) {
        if (isNativeSelectRef(browserId, ref)) {
          return JSON.stringify({
            ok: false, dispatched: false, reason: 'invalid',
            error: `${ref} 是原生下拉框，不能输入文字或凭据。`,
            hint: '如需选择，使用 browser_select_option 和当前 ref，单选传 value，多选传 values，按完整选项名选择。',
          })
        }
        const role = String(locator.role || '').toLowerCase()
        if (role && !/^(textbox|searchbox|combobox|spinbutton)$/.test(role)) {
          return observedJson(browserId, {
            ok: false,
            error: `${ref} 是${role}「${locator.name || locator.value}」，不是输入框。请使用当前页面输入框的 ref，或已核实的 CSS selector。`,
            hint: missHint(),
          })
        }
        return runFill(locator)
      }
      if (css) return runFill({ by: 'css', value: css })
      return observedJson(browserId, {
        ok: false,
        error: `当前快照没有 ref ${ref}。请使用最新成功快照中输入框的 ref；CSS 选择器应放在 selector 参数中。`,
        hint: missHint(),
      })
    }
    if (!css) {
      return JSON.stringify({
        ok: false,
        error: '缺少填写目标。请传入当前快照中输入框的 ref，或已核实的 CSS selector。',
        hint: missHint(),
      })
    }
    return runFill({ by: 'css', value: css, nth, frame })
  }
  if (name === 'browser_eval') {
    // Validation runs before native dispatch. Returning an explicit rejection
    // lets the run journal distinguish it from a lost execution receipt.
    const reject = (error: string, hint?: string) => JSON.stringify({ ok: false, reason: 'invalid', error, hint })
    const protectedPage = cachedPageSnap(browserId)
    if (hasWrittenLogin(browserId) || (protectedPage?.protectedSnapshot && protectedPage.url === await currentUrl(browserId))) {
      return JSON.stringify({ ok: false, dispatched: false, reason: 'invalid',
        error: '当前登录页受保护，未执行脚本。', hint: '用 browser_get_page 核对当前页面。遇验证或错误请停止。' })
    }
    const script = String(args.script || '').trim()
    if (!script) return reject('缺少 script')
    if (script.length > 20_000) {
      return reject('脚本过长（上限 20000 字）', '只读必要 DOM，不要整页 innerHTML。')
    }
    const blocked = inspectEvalScript(script, role === 'explore' ? 'read' : loop.evalPolicy)
    if (blocked) {
      return reject(blocked, loop.recipe)
    }
    if (/\.src\s*=/.test(script) && navigation.isCourseListUrl(script)) {
      return reject('使用本站课程列表工具，不要改 iframe src。')
    }
    const frame = String(args.frame || '').trim()
    const frameId = String(args.frameId || '').trim()
    const loaderId = String(args.loaderId || '').trim()
    const all = args.all === true
    if (all && (frame || frameId || loaderId)) return reject('all 不能与指定 frame 同时使用')
    if (loaderId && !frameId) return reject('loaderId 必须与 frameId 一起使用')
    try {
      if (all) {
        const report = await evalBrowserFrames(browserId, script)
        logAgentDebug(sessionId, {
          kind: 'browser',
          type: 'eval_frames',
          frames: (report.frames || []).map((item) => ({
            url: item.url,
            error: item.error,
            hasResult: item.result != null,
          })),
          hint: report.hint,
        })
        const note = videoSnapshotNote(browserId, script, cachedPageSnap(browserId)?.snapshot || '')
        return JSON.stringify({
          ok: !report.error || report.frames.some((item) => item.error == null),
          ...report,
          hint: [report.hint, note, resultOrderHint(report.frames)].filter(Boolean).join(' ') || undefined,
        })
      }
      const target = frameId ? { frameId, ...(loaderId ? { loaderId } : {}) } : frame ? { frame } : undefined
      const result = await evaluate(browserId, script, target)
      const note = videoSnapshotNote(browserId, script, cachedPageSnap(browserId)?.snapshot || '')
      return JSON.stringify({
        ok: result == null ? false : (typeof result === 'object' && result !== null && 'ok' in result ? Boolean((result as { ok?: unknown }).ok !== false) : true),
        result,
        frame: frameId || frame || 'top',
        hint: [note, resultOrderHint(result)].filter(Boolean).join(' ') || undefined,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/frame.*(?:不存在|不唯一|移除|更换|就绪)|目标 frame/i.test(message)) {
        const refreshed = JSON.parse(await observedJson(browserId, { ok: false, error: message, requiresRefresh: true,
          hint: '使用本次快照中的精确 frameId 和 loaderId 重新定位；不要原样重试旧 frame，不要退回顶层或全帧执行。快照缺少目标时先 browser_get_page。' }))
        const frames = new Map<string, { frameId: string; loaderId?: string; frame?: string }>()
        if (!refreshed.snapshotStale) for (const ref of listCachedPageRefs?.(browserId) || []) {
          const locator = ref.locator
          if (locator?.frameId && !frames.has(locator.frameId) && frames.size < 16) {
            frames.set(locator.frameId, { frameId: locator.frameId, loaderId: locator.loaderId, frame: locator.frame || locator.framePath })
          }
        }
        return JSON.stringify({ ...refreshed, frames: [...frames.values()] })
      }
      const note = videoSnapshotNote(browserId, script, cachedPageSnap(browserId)?.snapshot || '')
      return JSON.stringify({
        error: explainEvalError(message, script) || '脚本执行失败',
        hint: ['默认只跑顶层。指定 iframe 用 frame；扫各帧用 all=true。不要 iframe.contentDocument。', note].filter(Boolean).join(' '),
      })
    }
  }

  return null
}
