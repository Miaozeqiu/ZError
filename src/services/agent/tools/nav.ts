import { coursePlanFor, coursePlanSummary } from '../../browser/coursePlan'
import { browserControlRevision, userControlsBrowser } from '../../browser/control'
import { browserCapabilities } from '../../browser/capabilities'
import { isEvalActBusy } from '../../browser/eval'
import { experienceHostForPage } from '../websiteRepository'
import visibleDom from '../../browser/engine/visibleDom.inject.js?raw'
import { ACCESS_DENIED_HINT, searchWindows } from '../../browser/engine/pageSnap'

import { cachedPageSnap, findInSnapshot, observedJson, pageSnapAge, PAGE_SNAP_FRESH_MS, waitForNavigation } from '../../browser/engine'

// Only these two local, read-only operations can be replayed. A timeout in
// a site action, a frame-tree request or a network response is not enough.
function snapshotTimeout(error: unknown) {
  if (error === '网页脚本执行失败 [Runtime.evaluate: timeout]') return 'evaluation'
  if (error === '页面正忙，eval 排队超时') return 'queue'
}

const canProbePage = (page: Record<string, unknown>) => !page.captcha && !page.denied && !page.protectedSnapshot &&
  !page.sensitive && !page.snapshotStale && !page.userTakeover && !page.challenge && !(Number(page.httpStatus) >= 400)

export const handleNavTools = async (ctx: Record<string, any>): Promise<string | null> => {
  const {
    name,
    navigation,
    args,
    browserId,
    sessionId,
    wait,
    policy,
    onNavigation,
    currentUrl,
    graphUrlOf,
    liveHref,
    syncPeekedUrl,
    readBrowserPage,
    getBrowserState,
    peekAppBrowserUrl,
    emptyPageSnaps,
    callProtocol,
    graphNodeId,
    siteGraphNodeForUrl,
    browserTaskIntent,
    navigateBrowserView,
    evalBrowserView,
    pageHostMatches,
    pageHostOf,
    reloadBrowserView,
    goBackBrowserView,
    goForwardBrowserView,
    listAppBrowsers,
    getBrowserState: _gs,
  } = ctx
  if (name === 'browser_get_state') {
    const state = await getBrowserState(browserId).catch(() => null)
    const item = listAppBrowsers().find((browser) => browser.id === browserId)
    const url = String(state?.url || item?.url || '')
    if (state?.url) syncPeekedUrl?.(browserId, url)
    const graphUrl = await graphUrlOf(browserId, url)
    const { siteGraphAgentSnap } = await import('../../browser/siteGraph')
    await experienceHostForPage(url).catch(() => undefined)
    const snap = siteGraphAgentSnap(graphUrl || url)
    const summary = coursePlanSummary(coursePlanFor(browserId))
    const nodeId = graphNodeId(graphUrl || url)
    return JSON.stringify({
      id: browserId,
      url,
      title: state?.title || item?.title || item?.name || '',
      frame: graphUrl && graphUrl !== url ? graphUrl : undefined,
      page: snap?.page || '',
      siteGraph: snap || undefined,
      coursePlan: summary || undefined,
      hint: [
        navigation.isShell(nodeId, graphUrl) ? navigation.shellHint : undefined,
        !snap
          ? '当前网址没有匹配的站点图谱。按当前网页内容操作，需要查看文字与控件时用 browser_get_page。'
          : undefined,
      ].filter(Boolean).join(' ') || undefined,
    })
  }
  if (name === 'browser_get_page') {
    let snapshotRetry: ReturnType<typeof snapshotTimeout>
    try {
      const revision = ctx.currentBrowser && browserControlRevision(sessionId)
      let url = await currentUrl(browserId)
      await experienceHostForPage(url).catch(() => undefined)
      let page = await readBrowserPage(browserId, { maxFrames: 8 })
      const staleTab = () => ctx.currentBrowser && ctx.currentBrowser() !== browserId
      const changed = () => JSON.stringify({ ok: false, requiresRefresh: true, snapshotRetry, error: '页面、标签或控制权已变化，请读取当前页面。' })
      const timeout = snapshotTimeout(page?.error)
      if (timeout && wait && ctx.currentBrowser && getBrowserState && page.url === url && /^https?:\/\//i.test(url) &&
        !page.snapshot && !page.refs?.length && canProbePage(page) && graphNodeId(url) !== 'login' && !/\/login/i.test(url)) {
        const cached = cachedPageSnap(browserId)
        const interrupted = () => {
          ctx.signal?.throwIfAborted()
          return staleTab() || userControlsBrowser(sessionId) || browserControlRevision(sessionId) !== revision
        }
        if (interrupted()) return changed()
        if (!cached || canProbePage(cached)) {
          // A timed-out queue entry never ran. Don't spend the only retry
          // immediately behind the same outstanding evaluation. Check the
          // local lock only, without sending any additional browser commands.
          const pause = 200
          const budget = timeout === 'queue' ? 4000 : pause
          const until = Date.now() + budget
          for (let elapsed = 0; elapsed < budget; elapsed += pause) {
            await wait(pause)
            if (interrupted() || cachedPageSnap(browserId) !== cached) return changed()
            if (Date.now() >= until || !isEvalActBusy(browserId)) break
          }
          const state = await getBrowserState(browserId).catch(() => null)
          if (interrupted() || state?.url !== url || cachedPageSnap(browserId) !== cached) return changed()
          if (timeout === 'evaluation' && (await browserCapabilities()).renderPending) {
            if (interrupted() || cachedPageSnap(browserId) !== cached) return changed()
            const render = await callProtocol(browserId, 'render_pending', { url }).catch(() => null)
            if (interrupted() || render?.requiresRefresh || cachedPageSnap(browserId) !== cached) return changed()
          }
          snapshotRetry = timeout
          page = await readBrowserPage(browserId, { maxFrames: 8 })
          if (interrupted() || (page?.url && page.url !== url)) return changed()
        }
      }
      // A new WebView2 tab can still be about:blank or have a URL with
      // no DOM. Retry the first genuinely blank snapshot inside this read.
      // Do not reload, switch tabs, or turn a protected/error page into a retry.
      const deadline = Date.now() + 2400
      if (!snapshotRetry && !emptyPageSnaps.has(browserId) && wait) {
        for (const delay of [200, 500, 1000]) {
          if (!page || !Object.keys(page).length || page.error || page.snapshot || page.refs?.length ||
            !canProbePage(page) ||
            page.iframes?.length || page.frames?.length || Date.now() + delay > deadline ||
            !/^(?:about:blank$|https?:\/\/)/i.test(page.url || url)) break
          if (staleTab()) return changed()
          await wait(delay)
          ctx.signal?.throwIfAborted()
          if (staleTab()) return changed()
          page = await readBrowserPage(browserId, { maxFrames: 8 })
          if (staleTab()) return changed()
        }
      }
      // A new tab can have a complete document and navigation controls long
      // before its body arrives. Probe only readiness, then read once more.
      let pageLoadTimedOut: true | undefined
      if (!snapshotRetry && page?.busy === true && !page.error && canProbePage(page) && /^https?:\/\//i.test(page.url || url)) {
        if (staleTab()) return changed()
        const from = page.url || url
        const settled = await waitForNavigation(browserId, { from, settleBusy: 'pending', timeout: 8000,
          signal: ctx.signal, currentBrowser: ctx.currentBrowser })
        ctx.signal?.throwIfAborted()
        if (staleTab()) return changed()
        page = await readBrowserPage(browserId, { maxFrames: 8 })
        ctx.signal?.throwIfAborted()
        if (staleTab()) return changed()
        if (settled.reason === 'timeout' && page?.url === from && page.busy && !page.error && canProbePage(page)) pageLoadTimedOut = true
      }
      if (page == null || !Object.keys(page).length) {
        return JSON.stringify({
          ok: false, snapshotRetry,
          error: '页面读取失败',
          hint: '再试一次 get_page。快照够用就用 ref。',
        })
      }
      if (page.error) {
        emptyPageSnaps.delete(browserId)
        const localTimeout = canProbePage(page) && snapshotTimeout(page.error)
        return JSON.stringify({ ok: false, url: page.url || url, snapshotRetry, error: page.error,
          ...(localTimeout ? { reason: 'timeout', snapshotTimeout: localTimeout } : {}),
          ...(page.denied || page.httpStatus === 403 ? { denied: true } : {}),
          ...(page.userTakeover ? { userTakeover: true } : {}),
          ...(page.challenge || page.captcha || page.protectedSnapshot || page.sensitive ? { challenge: true } : {}),
        })
      }
      if (page.url && page.url !== url) {
        url = page.url
        await experienceHostForPage(url).catch(() => undefined)
      }
      const graphUrl = await graphUrlOf(browserId, url)
      const nodeId = graphNodeId(graphUrl)
      if (!page.snapshot && !page.refs?.length) {
        if (!canProbePage(page)) {
          emptyPageSnaps.delete(browserId)
          return JSON.stringify({
            url: page.url || url, empty: true, snapshotRetry, httpStatus: page.httpStatus, denied: page.denied,
            protectedSnapshot: page.protectedSnapshot, captcha: page.captcha, sensitive: page.sensitive, snapshotStale: page.snapshotStale,
            hint: page.httpStatus === 403 ? ACCESS_DENIED_HINT
              : '当前快照不可用。先核对访问权限、验证提示或页面状态，不要据此判空、重连或重放操作。',
          })
        }
        const stateUrl = String((await getBrowserState(browserId).catch(() => null))?.url || peekAppBrowserUrl(browserId) || '')
        const here = page.url || stateUrl || url
        const misses = (emptyPageSnaps.get(browserId) || 0) + 1
        emptyPageSnaps.set(browserId, misses)
        if (misses >= 2 && !snapshotRetry) {
          await callProtocol(browserId, 'rebind').catch(() => null)
          const again = await readBrowserPage(browserId).catch(() => null)
          if (again?.snapshot || again?.refs?.length) {
            emptyPageSnaps.delete(browserId)
            return JSON.stringify({ ...again, url: again.url || here, hint: '快照是重连浏览器通道后读到的。' })
          }
          if (again?.error) {
            emptyPageSnaps.delete(browserId)
            return JSON.stringify({ ok: false, url: again.url || here, error: again.error })
          }
        }
        const sameLogin = graphNodeId(here) === 'login' || /\/login/i.test(here)
        const frameSrc = (page.iframes || []).map((item) => item.src).filter(Boolean).slice(0, 4)
        return JSON.stringify({
          url: here,
          empty: true,
          snapshotRetry,
          busy: page.busy || undefined,
          pageLoadTimedOut,
          jumping: false,
          iframes: page.iframes,
          frames: page.frames,
          hint: sameLogin
            ? '快照暂时为空，当前网址属于登录页。等待页面就绪后重新读取快照，再按实际控件和用户目标操作。'
            : frameSrc.length
              ? `顶层快照空，内容多半在 iframe：${frameSrc.join('、')}。看 frames / preferredFrame，或 screenshot / eval（不要 contentDocument）。`
            : misses >= 2 && !snapshotRetry
              ? '连续两次快照为空，已尝试重连浏览器通道。先截图或只读检查加载状态，确认实际控件后再操作；仍无法读取则说明具体错误，不要按猜测文字点击。'
                : '快照暂时空。先看 url：没变就还在本页，不要当成跳转，不要 reset 图谱。',
        })
      }
      emptyPageSnaps.delete(browserId)
      const wantHw = graphNodeId(graphUrl) === 'course' && browserTaskIntent(sessionId) === 'homework'
      const preferred = page.preferredFrame
      const frameHint = preferred?.url
        ? `优先看 preferredFrame（${preferred.url}）里的内容；顶层壳常只有导航。`
        : undefined
      return JSON.stringify({
        ...page,
        snapshotRetry,
        pageLoadTimedOut: pageLoadTimedOut || page.pageLoadTimedOut,
        page: siteGraphNodeForUrl(graphUrl)?.title || '',
        frame: graphUrl !== url ? graphUrl : preferred?.url || undefined,
        hint: [
          page.httpStatus === 403 ? ACCESS_DENIED_HINT : undefined,
          page.busy && !page.captcha && !page.protectedSnapshot && !page.denied && !(page.httpStatus >= 400)
            ? '已等待正文，页面仍在加载，不能据此判空或确认完成。不要重放操作或连续读页。可用 browser_screenshot 核对可见入口，仍无正文就说明限制。' : undefined,
          navigation.isShell(nodeId, graphUrl) ? navigation.shellHint : undefined,
          wantHw ? navigation.homeworkHint : undefined,
          frameHint,
          page.protectedSnapshot ? '当前是脱敏登录快照。可以按最新 ref 点击控件，输入框内容仅显示填写状态。' : undefined,
          page.framesCapped ? '子 frame 已到上限。要某句文案用 browser_find。' : undefined,
        ].filter(Boolean).join(' ') || undefined,
      })
    } catch (error) {
      ctx.signal?.throwIfAborted()
      const message = error instanceof Error ? error.message : String(error)
      return JSON.stringify({
        ok: false, snapshotRetry,
        error: message || '页面读取失败',
        hint: '页面读取失败。再试一次 get_page。',
      })
    }
  }
  if (name === 'browser_open_tab' || name === 'browser_close_tab') {
    try { return JSON.stringify(await ctx.manageBrowserTab()) }
    catch (error) { return JSON.stringify({ ok: false, reason: 'invalid', error: String(error) }) }
  }
  if (name === 'browser_navigate') {
    const url = String(args.url || '').trim()
    if (!url) return JSON.stringify({ error: '缺少网址' })
    const nowCourse = await currentUrl(browserId)
    if (navigation.sameCourse(url, nowCourse)) {
      return JSON.stringify({
        ok: false,
        error: '已经在这门课。切「章节 / 任务 / 作业」用 click_text，不要重新打开课页。',
        url: nowCourse,
      })
    }
    const iframePage = navigation.isFrameUrl(url)
    const blockedNav = iframePage || navigation.isCourseListUrl(url)
    if (blockedNav && policy.permissionMode === 'strict') {
      return JSON.stringify({
        ok: false,
        error: navigation.isCourseListUrl(url)
          ? '严格模式下请使用本站只读课表工具。'
          : navigation.frameHint,
      })
    }
    const navWarning = blockedNav
      ? (navigation.isCourseListUrl(url)
        ? '这是课表内嵌地址，请优先使用本站课程列表工具。'
        : navigation.frameHint)
      : undefined
    const target = url
    const from = ctx.nativeNavigation === true ? nowCourse : await liveHref(browserId).catch(() => currentUrl(browserId))
    await navigateBrowserView(browserId, target)
    onNavigation?.()
    let landed = ''
    const native = ctx.nativeNavigation === true
    // WebView2 在首个响应到达前仍会报告旧地址。只延长等待首次跳转的时间，不重发导航。
    let waitedMs = 0
    while (waitedMs < (native && !landed ? 20_000 : 8_000)) {
      const delay = native && waitedMs < 400 ? 200 : waitedMs >= 8_000 ? 800 : 400
      await wait(delay)
      waitedMs += delay
      ctx.signal?.throwIfAborted?.()
      if (native) {
        // 仅使用原生视图已到达的地址，不能把预先写入的目标网址当成导航回执。
        const actual = (await getBrowserState(browserId).catch(() => null))?.url
        if (!actual || (actual === from && from !== target)) continue
        landed = actual
        if (pageHostMatches(actual, target)) break
        continue
      }
      // CDP 失联时 eval 会空；CEF 帧事件仍会写 state / peek，不能只信 evaluate
      const href = await evalBrowserView(
        browserId,
        `(function(){ try { return String(location.href || ''); } catch (e) { return ''; } })()`,
      ).catch(() => '')
      const fromEval = String(href || '').trim()
      const fromState = String(
        (await getBrowserState(browserId).catch(() => null))?.url
        || peekAppBrowserUrl(browserId)
        || '',
      ).trim()
      const live = fromEval || fromState
      if (!live) continue
      landed = live
      if (pageHostMatches(live, target)) break
    }
    if (!pageHostMatches(landed, target)) {
      const here = landed || from || await currentUrl(browserId)
      if (/browser-home|localhost:1420/i.test(here) && !/browser-home|localhost:1420/i.test(target)) {
        return observedJson(browserId, {
          ok: false,
          error: '仍在应用首页，目标页尚未打开。先核对导航结果、加载状态和网址，再决定是否重试。',
          url: here,
          want: target,
        })
      }
      return observedJson(browserId, {
        ok: false,
        error: `没有打开 ${target}。当前仍是 ${here || '原页面'}。`,
        url: here,
        want: target,
      })
    }
    // 工具目录从当前标签网址装配。导航已确认后同步地址，避免下一轮仍沿用起始页。
    syncPeekedUrl?.(browserId, landed)
    await experienceHostForPage(landed).catch(() => undefined)
    const note = pageHostOf(landed) !== pageHostOf(target)
      ? `已到同站 ${pageHostOf(landed)}，路径发生变化。请根据当前网址和页面内容核对导航结果。`
      : undefined
    return observedJson(browserId, {
      ok: true,
      url: landed,
      ...(note ? { note } : {}),
      ...(navWarning ? { warning: navWarning } : {}),
    })
  }
  if (name === 'browser_reload') {
    await reloadBrowserView(browserId)
    await wait(500)
    return observedJson(browserId, { ok: true })
  }
  if (name === 'browser_go_back') {
    await goBackBrowserView(browserId)
    await wait(400)
    return observedJson(browserId, { ok: true })
  }
  if (name === 'browser_go_forward') {
    await goForwardBrowserView(browserId)
    await wait(400)
    return observedJson(browserId, { ok: true })
  }
  if (name === 'browser_find') {
    const query = String(args.query || args.text || '').trim()
    const regex = args.regex === true
    if (!query) return JSON.stringify({ ok: false, error: '缺少 query' })
    const switched = () => ctx.currentBrowser && ctx.currentBrowser() !== browserId
    const changed = (timeout?: ReturnType<typeof snapshotTimeout>) => JSON.stringify({
      ok: false, reason: 'stale', requiresRefresh: true,
      ...(switched() ? { tabChanged: true } : timeout ? { snapshotStale: true, snapshotTimeout: timeout } : {}),
      error: '页面已变化或未能读取新快照。请在当前标签重新读取，不沿用旧结果。' })
    const before = cachedPageSnap(browserId)
    const restricted = (page: typeof before) => !!(page?.sensitive || page?.captcha || page?.protectedSnapshot || page?.httpStatus || page?.busy)
    if (switched()) return changed()
    const expired = !before?.snapshot || pageSnapAge(browserId) > PAGE_SNAP_FRESH_MS
    const expand = before?.textTruncated && !before.searchExpanded && !restricted(before)
    let snap = before
    if (expired || expand) {
      const page = await readBrowserPage(browserId, { maxFrames: 8, search: !restricted(before) }).catch(() => null)
      ctx.signal?.throwIfAborted()
      snap = cachedPageSnap(browserId)
      // A failed refresh may leave the old cache in place for diagnostics.
      // That cache cannot supply hits or prove absence in the new document.
      // A timed-out local search has no effects. It still invalidates any
      // earlier evidence. Never label an unknown failure or denial this way.
      if (page?.error && canProbePage(page) && !restricted(before) && !page.pendingOperations?.length &&
        !page.resultUncertain && !page.tabChanged && ctx.currentBrowser && page.url && (!before || before.url === page.url)) {
        return changed(snapshotTimeout(page.error))
      }
      if (switched() || !page || page.ok === false || page.error || page.denied || page.snapshotStale || page.requiresRefresh || snap === before ||
        (snap && page.url && page.url !== snap.url)) return changed()
    }
    if (!snap?.snapshot) {
      return JSON.stringify({ ok: false, error: '还没有快照。先 get_page。', url: snap?.url })
    }
    if (currentUrl) {
      const url = await currentUrl(browserId)
      if (switched() || !url || url !== snap.url || cachedPageSnap(browserId) !== snap) return changed()
    }
    if (args.offset) {
      const cursor = searchWindows.get(snap)
      if (restricted(snap) || !cursor || cursor.query !== query || cursor.regex !== regex || cursor.nextOffset !== args.offset) {
        return JSON.stringify({ ok: false, reason: 'stale', requiresRefresh: true,
          error: '页面、查询或命中位置已改变。不要合并旧结果，请从 offset=0 重新查找。' })
      }
    }
    const found = findInSnapshot(snap.snapshot, query, regex, args, restricted(snap) ? undefined : snap.sourceRows)
    if (found.error) return JSON.stringify({ ok: false, error: found.error })
    let domHits: Array<{ text: string; role: string; frame: string }> = []
    const partial = restricted(snap) || snap.textTruncated || snap.framesCapped || /\[frame=[^\]]+\] cross-origin/.test(snap.snapshot)
    if (!found.matchCount && !regex && !args.offset && !restricted(snap) && evalBrowserView) {
      const script = `(function(){
        ${visibleDom}
        var q = ${JSON.stringify(query.toLowerCase())};
        var hits = [];
        function walk(doc, frame){
          if (!doc || hits.length >= 12) return;
          var nodes = [];
          try { nodes = doc.querySelectorAll('[role="treeitem"],[role="listitem"],[role="option"],a,button,details > summary,[role="button"],[role="tab"],[role="menuitem"]'); } catch (e) { nodes = []; }
          for (var i = 0; i < nodes.length && hits.length < 12; i++) {
            var el = nodes[i];
            if (!__zePainted(el) || (el.localName === 'summary' && !__zeDisclosure(el))) continue;
            var name = '';
            try { name = String(el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim(); } catch (e2) { name = ''; }
            if (!name || name.toLowerCase().indexOf(q) < 0) continue;
            var role = '';
            try { role = String(el.getAttribute('role') || el.tagName || '').toLowerCase(); } catch (e3) { role = ''; }
            hits.push({ text: name.slice(0, 80), role: role, frame: frame });
          }
          var frames = [];
          try { frames = doc.querySelectorAll('iframe,frame'); } catch (e4) { frames = []; }
          for (var f = 0; f < frames.length && f < 8; f++) {
            try { if (__zePainted(frames[f])) walk(frames[f].contentDocument, frame ? frame + '/' + f : String(f)); } catch (e5) {}
          }
        }
        walk(document, '');
        return hits;
      })()`
      const raw = await evalBrowserView(browserId, script).catch(() => null)
      if (Array.isArray(raw)) domHits = raw.filter((item) => item && typeof item.text === 'string')
    }
    ctx.signal?.throwIfAborted()
    if (switched() || cachedPageSnap(browserId) !== snap) return changed()
    if (found.nextOffset && !restricted(snap)) searchWindows.set(snap, { query, regex, nextOffset: found.nextOffset })
    else searchWindows.delete(snap)
    return JSON.stringify({
      ok: true, browser_id: browserId, url: snap.url, query, ...found,
      ...(partial ? { partial: true, busy: snap.busy, sensitive: snap.sensitive, captcha: snap.captcha,
        protectedSnapshot: snap.protectedSnapshot, httpStatus: snap.httpStatus } : {}),
      domHits: domHits.length ? domHits : undefined,
      hint: [
        partial ? '仅统计本次可读范围，未匹配不能判空。' : '',
        domHits.length ? '快照外另有可见控件命中。用 browser_click_text 点 text，同文案用 nth。'
          : !partial && (found.unmatchedInSnapshot?.length || !found.matchCount)
            ? '已查过当前快照中包括动作回执省略的行。只说明本页未见，不能判断尚未加载的内容。' : '',
        found.rowCount != null
          ? 'rowCount 是本次可读范围内命中的列表或表格行数，同一行有多个控件只计一次。lastRow 为最后一行。' +
            (partial ? '范围不完整，不能当作整页总数。' : '只问本页数量和末项可直接按此回答。')
          : found.nextOffset != null ? 'matchCount 是快照命中行数，非业务条数。lastMatch 是最后命中行。' : '',
        found.nextOffset != null ? '需中间行可用相同查询和 offset=nextOffset。' : '',
      ].filter(Boolean).join(' ') || undefined,
    })
  }
  return null
}
