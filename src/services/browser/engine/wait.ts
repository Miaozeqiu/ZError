import { invoke } from '@tauri-apps/api/core'
import { readBrowserPage } from '../appBrowser'
import { browserCapabilities } from '../capabilities'
import { asObject, evalBrowserView, evalBrowserViewInFrame, evalBrowserViewMainIdle, isEvalActBusy, waitMs } from '../eval'
import { callProtocol } from '../protocol'
import { probeOnBrowser } from './act'
import {
  abandonPageSnap,
  ACCESS_DENIED_HINT,
  ACTION_SNAPSHOT_HINT,
  actionSnapBudgetMs,
  beginPageSnap,
  cachedPageSnap,
  clipSnapshot,
  snapshotContentChanged,
} from './pageSnap'
import { resolveRefLocator } from './refs'
import type { ActResult, BrowserLocator } from './types'
import { noteCourseNavigation } from '../coursePlan'

const lastFocus = new Map<string, string>()

const WAIT_POLL_MS = 150
const WAIT_TIMEOUT_MS = 8000
const MAX_ACTION_READ_MS = 4000
const RESPONSE_LOOKBACK_MS = 8000

const watched = new Set<string>()

const hostPathOf = (value: string) => {
  try {
    const parsed = new URL(value)
    return `${parsed.hostname}${parsed.pathname}`.toLowerCase()
  } catch {
    return String(value || '').split(/[?#]/)[0].toLowerCase()
  }
}

const urlMatches = (url: string, want: string) => {
  const needle = String(want || '').trim().toLowerCase()
  if (!needle) return false
  return hostPathOf(url).includes(needle)
}

/** 比较落地页和目标是不是同一个站（忽略 www.，认同根域子域）。 */
export const pageHostOf = (value: string) => {
  try {
    return new URL(value).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

const pageSiteRoot = (host: string) => {
  const parts = String(host || '').split('.').filter(Boolean)
  if (parts.length <= 2) return host
  return parts.slice(-2).join('.')
}

export const pageHostMatches = (landed: string, want: string) => {
  const a = pageHostOf(landed)
  const b = pageHostOf(want)
  if (!a || !b) return false
  if (a === b) return true
  return pageSiteRoot(a) === pageSiteRoot(b)
}

export const responseMatches = (url: string, want: string) => {
  const needle = String(want || '').trim().toLowerCase()
  const hay = String(url || '').toLowerCase()
  if (!needle || !hay) return false
  return hay.includes(needle)
}

/** `{ ok: false }` 继续等；其余按 JS 真值。 */
export const isWaitTruthy = (value: unknown) => {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'ok' in (value as object)) {
    return (value as { ok?: unknown }).ok !== false && (value as { ok?: unknown }).ok !== 0
  }
  return Boolean(value)
}

const pageUrl = async (id: string) => {
  const state = await invoke<{ url?: string }>('browser_get_state', { id }).catch(() => null)
  return String(state?.url || '')
}

// Include this small read in the existing navigation probe. Never dispatch
// another click, and don't wait for unrelated background network activity.
const visibleBusy = (marker?: string) => `(function(){
  function shown(el) {
    if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity || 1) > 0 &&
      (!el.checkVisibility || el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}));
  }
  var marker = ${JSON.stringify(marker || '')};
  if (marker) {
    var texts = document.createTreeWalker(document.body || document.documentElement, 4);
    var node, budget = 3000;
    while (budget-- > 0 && (node = texts.nextNode())) {
      if (node.data.length > 120 || node.data.trim().replace(/\\s+/g, ' ') !== marker) continue;
      var parent = node.parentElement;
      if (parent && !parent.closest('button,a,textarea,select,script,style,[contenteditable]') &&
          shown(parent) && parent.getBoundingClientRect().width > 1) return true;
    }
  }
  return Array.prototype.some.call(document.querySelectorAll('[aria-busy="true"]'), function(el) {
    var box = el.getBoundingClientRect();
    if (box.width <= 1 || !shown(el)) return false;
    if (box.height > 1) return true;
    // An expanded panel may have no height until its first response.
    // Only follow the focused control's explicit, current relationship.
    var owner = document.activeElement;
    if (!el.id || !owner || owner.getAttribute('aria-expanded') !== 'true' ||
        !(owner.getAttribute('aria-controls') || '').split(/\\s+/).includes(el.id) ||
        document.getElementById(el.id) !== el || !shown(owner)) return false;
    var button = owner.getBoundingClientRect();
    return button.width > 1 && button.height > 1;
  });
})()`

const pageReady = async (id: string, checkBusy = false, marker?: string, afterScroll = false) => {
  const raw = await evalBrowserView(id, `(function(){
    var busy = ${checkBusy ? visibleBusy(marker) : 'false'};
    return { ready: document.readyState === 'complete' || document.readyState === 'interactive', url: location.href || '', busy: busy,
      needsPaint: (busy || ${afterScroll}) && document.visibilityState === 'hidden' &&
        !document.querySelector('input[type="password"], video, audio, [autocomplete="one-time-code"]') };
  })()`).catch(() => null)
  if (raw && typeof raw === 'object') return raw as { ready?: boolean; url?: string; busy?: boolean; needsPaint?: boolean }
  return { ready: false, url: '' }
}

export const waitForNavigation = async (
  id: string,
  input: { from?: string; expect?: string; timeout?: number; reload?: boolean; settleBusy?: boolean | 'pending'; marker?: string; afterScroll?: boolean; signal?: AbortSignal; currentBrowser?: () => string },
) => {
  const timeout = Math.min(20000, Math.max(400, input.timeout ?? WAIT_TIMEOUT_MS))
  const started = Date.now()
  const from = String(input.from || '').split('#')[0]
  const expect = String(input.expect || '').trim()
  let url = input.settleBusy === 'pending' ? from : await pageUrl(id)
  let sawUnready = false
  let waitingForContent = input.settleBusy === 'pending'
  let triedPaint = false
  const busyLimit = Math.max(timeout, 6000)
  while (Date.now() - started < (waitingForContent ? busyLimit : timeout)) {
    input.signal?.throwIfAborted()
    if (input.currentBrowser && input.currentBrowser() !== id) return { ok: false, url }
    const ready = await pageReady(id, Boolean(input.settleBusy), input.marker, input.afterScroll)
    input.signal?.throwIfAborted()
    if (input.currentBrowser && input.currentBrowser() !== id) return { ok: false, url }
    url = ready.url || await pageUrl(id)
    const bare = url.split('#')[0]
    // A new route may already be interactive while its list is loading.
    // Only a fresh snapshot can confirm the contents, never the URL change.
    // A hidden WebView2 may defer both the very first paint and scroll
    // events. A changed scrollTop does not imply the list listener ran.
    // Lease one render for the same URL; never dispatch a synthetic event.
    const scrollPaint = input.afterScroll && ready.url === input.from
    if (!triedPaint && ready.ready && ready.needsPaint && ready.url && /^https?:\/\//i.test(ready.url) &&
      (scrollPaint || (input.settleBusy && ready.busy && Date.now() - started >= 300))) {
      triedPaint = true
      const { renderPending } = await browserCapabilities()
      input.signal?.throwIfAborted()
      if (input.currentBrowser && input.currentBrowser() !== id) return { ok: false, url }
      if (renderPending) {
        await callProtocol(id, 'render_pending', { url: ready.url }).catch(() => null)
        continue
      }
    }
    if (input.settleBusy && ready.busy === true) {
      waitingForContent = true
      await waitMs(Date.now() - started < 2400 ? 300 : 600)
      continue
    }
    if (waitingForContent && ready.ready && ready.busy === false) {
      return { ok: true, url, busyCleared: bare === from }
    }
    if (ready.ready === false) sawUnready = true
    const settled = ready.ready !== false && (sawUnready || Date.now() - started > 280)
    if (!settled) {
      await waitMs(WAIT_POLL_MS)
      continue
    }
    if (input.reload) return { ok: true, url }
    if (expect && urlMatches(url, expect)) return { ok: true, url }
    if (!expect && from && bare && bare !== from) return { ok: true, url }
    await waitMs(WAIT_POLL_MS)
  }
  if (input.currentBrowser && input.currentBrowser() !== id) return { ok: false, url }
  url = await pageUrl(id)
  return { ok: Boolean(url), url, reason: 'timeout' as const }
}

export const waitForFunction = async (
  id: string,
  script: string,
  input: { timeout?: number; frame?: string; poll?: number } = {},
) => {
  const body = String(script || '').trim()
  if (!body) return { ok: false, reason: 'invalid' as const, error: '缺少函数' }
  const timeout = Math.min(20000, Math.max(400, input.timeout ?? WAIT_TIMEOUT_MS))
  const poll = Math.min(2000, Math.max(80, input.poll ?? WAIT_POLL_MS))
  const frame = String(input.frame || '').trim()
  const started = Date.now()
  let last: unknown = null
  while (Date.now() - started < timeout) {
    try {
      last = frame
        ? await evalBrowserViewInFrame(id, body, frame)
        : await evalBrowserViewMainIdle(id, body)
      if (last != null && isWaitTruthy(last)) {
        return { ok: true, value: last, url: await pageUrl(id) }
      }
    } catch {
      last = null
    }
    await waitMs(poll)
  }
  return { ok: false, reason: 'timeout' as const, error: '等待超时', value: last, url: await pageUrl(id) }
}

const ensureNetworkWatch = async (id: string) => {
  if (watched.has(id)) return true
  try {
    const raw = asObject(await callProtocol(id, 'network', { action: 'watch' }))
    if (raw.ok !== false) {
      watched.add(id)
      return true
    }
  } catch {
    // 非 CEF 走 performance timing
  }
  return false
}

const recentNetworkHits = async (id: string) => {
  try {
    const raw = asObject(await callProtocol(id, 'network', { action: 'recent' }))
    return (Array.isArray(raw.hits) ? raw.hits : []).map((item) => {
      const row = asObject(item)
      return {
        url: String(row.url || ''),
        status: Number(row.status) || 0,
        mime: String(row.mime || ''),
        type: String(row.type || ''),
        at: Number(row.at) || 0,
      }
    }).filter((item) => item.url)
  } catch {
    return []
  }
}

const timingHit = async (id: string, want: string) => {
  const raw = asObject(await evalBrowserViewMainIdle(id, `(function(){
    var want = ${JSON.stringify(want.toLowerCase())};
    var list = [];
    try { list = performance.getEntriesByType('resource') || []; } catch (e) {}
    for (var i = list.length - 1; i >= 0; i--) {
      var name = String((list[i] && list[i].name) || '');
      if (name && name.toLowerCase().indexOf(want) >= 0) {
        return { ok: true, url: name, via: 'timing' };
      }
    }
    return { ok: false };
  })()`).catch(() => null))
  if (raw.ok && raw.url) return { url: String(raw.url), status: 0, mime: '', type: '', at: Date.now(), via: 'timing' as const }
  return null
}

export type NetworkHit = {
  url: string
  status: number
  mime: string
  type: string
  at: number
  via?: string
}

const peekResponse = async (id: string, want: string, since: number, cdp: boolean): Promise<NetworkHit | null> => {
  if (cdp) {
    return (await recentNetworkHits(id)).find((item) => item.at >= since && responseMatches(item.url, want)) || null
  }
  return timingHit(id, want)
}

export const waitForResponse = async (
  id: string,
  input: { url: string; timeout?: number; lookback?: number },
) => {
  const want = String(input.url || '').trim()
  if (!want) return { ok: false, reason: 'invalid' as const, error: '缺少 response' }
  const timeout = Math.min(20000, Math.max(400, input.timeout ?? WAIT_TIMEOUT_MS))
  const lookback = Math.min(20000, Math.max(0, input.lookback ?? RESPONSE_LOOKBACK_MS))
  const started = Date.now()
  const since = started - lookback
  const cdp = await ensureNetworkWatch(id)
  while (Date.now() - started < timeout) {
    const hit = await peekResponse(id, want, since, cdp)
    if (hit) return { ok: true, url: await pageUrl(id), response: hit }
    await waitMs(WAIT_POLL_MS)
  }
  return { ok: false, reason: 'timeout' as const, error: '等待超时', url: await pageUrl(id) }
}

export const waitForBrowser = async (
  id: string,
  input: {
    url?: string
    text?: string
    selector?: string
    ref?: string
    locator?: BrowserLocator
    fn?: string
    response?: string
    frame?: string
    timeout?: number
  },
) => {
  const timeout = Math.min(20000, Math.max(400, input.timeout ?? WAIT_TIMEOUT_MS))
  const started = Date.now()
  const wantUrl = String(input.url || '').trim()
  const wantText = String(input.text || '').trim()
  const wantFn = String(input.fn || '').trim()
  const wantResponse = String(input.response || '').trim()
  const frame = String(input.frame || '').trim()
  let locator = input.locator || null
  if (!locator && input.selector) locator = { by: 'css', value: String(input.selector).trim(), frame: frame || undefined }
  if (!locator && input.ref) locator = await resolveRefLocator(id, String(input.ref))
  if (!wantUrl && !wantText && !locator && !wantFn && !wantResponse) {
    return { ok: false, error: '缺少 url / text / selector / ref / fn / response' }
  }
  const since = started - RESPONSE_LOOKBACK_MS
  const cdp = wantResponse ? await ensureNetworkWatch(id) : false
  let lastUrl = ''
  while (Date.now() - started < timeout) {
    lastUrl = await pageUrl(id)
    if (wantResponse) {
      const hit = await peekResponse(id, wantResponse, since, cdp)
      if (hit) return { ok: true, url: lastUrl, response: hit }
    }
    if (wantFn) {
      try {
        const value = frame
          ? await evalBrowserViewInFrame(id, wantFn, frame)
          : await evalBrowserViewMainIdle(id, wantFn)
        if (value != null && isWaitTruthy(value)) return { ok: true, url: lastUrl, value }
      } catch {
        // 下一轮再探
      }
    }
    if (wantUrl && urlMatches(lastUrl, wantUrl)) {
      return { ok: true, url: lastUrl }
    }
    if (wantText) {
      const found = await evalBrowserView(id, `(function(){
        var want = ${JSON.stringify(wantText)};
        var t = ((document.body && document.body.innerText) || '');
        return { ok: t.indexOf(want) >= 0, found: t.indexOf(want) >= 0, url: location.href || '' };
      })()`).catch(() => null) as { ok?: boolean; url?: string } | null
      if (found?.ok) return { ok: true, url: found.url || lastUrl }
      const probed = await probeOnBrowser(id, { by: 'text', value: wantText, frame: frame || undefined })
      if (probed.ok) return { ok: true, url: lastUrl, text: probed.text }
    }
    if (locator) {
      const ready = await probeOnBrowser(id, locator)
      if (ready.ok) return { ok: true, url: lastUrl, text: ready.text }
    }
    await waitMs(WAIT_POLL_MS)
  }
  return {
    ok: false,
    reason: 'timeout',
    error: '等待超时',
    url: lastUrl || await pageUrl(id),
  }
}

/** 动作做完把新快照交回去。超时用上一份缓存，并作废晚到的 CDP，避免暗中重编号。 */
export const attachActionSnapshot = async <T extends ActResult>(
  browserId: string,
  result: T,
  frame?: string,
  includeFrames = false,
  canSettle?: () => boolean,
): Promise<T> => {
  const id = String(browserId || '').trim()
  if (!id) return result
  const gen = beginPageSnap(id)
  const prev = cachedPageSnap(id)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const broad = result.requiresRefresh || includeFrames
    const read = readBrowserPage(id, { frame: result.requiresRefresh ? undefined : frame,
      acted: !broad, maxFrames: broad ? 8 : 2, gen })
    const within = (ms: number) => Promise.race([read, new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), ms)
    })])
    const budget = broad ? MAX_ACTION_READ_MS : actionSnapBudgetMs()
    let page = await within(budget)
    // An evaluate may still hold the tab's queue. Keep this generation
    // alive instead of discarding it and queueing a read behind itself.
    if (!page && budget < MAX_ACTION_READ_MS && canSettle?.() && isEvalActBusy(id)) {
      page = await within(MAX_ACTION_READ_MS - budget)
    }
    if (!page) {
      abandonPageSnap(id, gen)
      const changedPage = result.url && prev?.url && result.url !== prev.url
      const clip = clipSnapshot(changedPage ? '' : prev?.snapshot || '')
      return {
        ...result,
        url: String(result.url || prev?.url || ''),
        ...(prev?.title ? { title: prev.title } : {}),
        ...(clip.text ? { snapshot: clip.text } : {}),
        snapshotStale: true,
        ...(clip.truncated ? { snapshotTruncated: true } : {}),
        hint: [result.hint, '新快照尚未就绪；缓存仅供参考，先 get_page 更新后再使用 ref。'].filter(Boolean).join(' '),
      }
    }
    if ('error' in page && page.error) {
      abandonPageSnap(id, gen)
      return { ...result, snapshotError: page.error, snapshotStale: true,
        hint: [result.hint, `动作后的页面读取失败：${page.error}。不能据此认定页面为空或操作已完成。`].filter(Boolean).join(' ') }
    }
    const clip = clipSnapshot(page.snapshot || '')
    const busy = 'busy' in page && page.busy === true
    const denied = 'httpStatus' in page && page.httpStatus === 403
    return {
      ...result,
      ...(denied ? { httpStatus: 403 } : {}),
      ...(busy ? { busy: true } : {}),
      url: String(page.url || result.url || ''),
      ...(page.title ? { title: page.title } : {}),
      ...(clip.text ? { snapshot: clip.text } : {}),
      ...(clip.truncated ? { snapshotTruncated: true } : {}),
      hint: [
        result.hint,
        denied ? ACCESS_DENIED_HINT : '',
        clip.completeDates && !busy && !denied && !page.snapshot?.includes('部分正文已省略')
          ? `原快照中带标题和截止日期的 ${clip.completeDates} 行均已保留。仅查询这些字段时按原文回答，不必滚动或重读。其他分页和未加载内容未知。`
          : clip.truncated ? '快照已截到约 80 行，其余用 browser_find。' : '',
        busy ? '页面仍在加载，等待内容就绪后只读核对，不要重复点击。' : '',
      ].filter(Boolean).join(' ') || result.hint,
    }
  } catch {
    abandonPageSnap(id, gen)
    const clip = clipSnapshot(prev?.snapshot || '')
    return {
      ...result,
      url: String(result.url || prev?.url || ''),
      ...(clip.text ? { snapshot: clip.text } : {}),
      snapshotStale: true,
      hint: [result.hint, '页面读取失败，缓存仅供参考；先 get_page 更新后再使用 ref。'].filter(Boolean).join(' '),
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export const observedJson = async (browserId: string, body: Record<string, unknown>, frame?: string) => (
  JSON.stringify(await attachActionSnapshot(browserId, body as ActResult, frame))
)

const readFocus = async (id: string) => {
  const raw = await evalBrowserView(id, `(function(){ var el = document.activeElement; if (!el || el === document.body) return ''; return String(el.id || el.getAttribute('name') || el.tagName || ''); })()`).catch(() => '')
  return typeof raw === 'string' ? raw : ''
}

// Plain live messages are common on pages without ARIA. Consider only a
// newly appeared short, standalone status, never prose, links or user input.
function newLoadingText(before: string, after: string) {
  const old = new Set(before.split('\n'))
  const loading = /^(?:(?:正在)?(?:查询|加载|读取|获取|刷新)(?:数据|内容|列表|结果)?中?(?:[，, ]*请稍[候后等])?|请稍[候等]|(?:loading|fetching|please wait)(?: (?:data|results))?)[.…。 ]*$/i
  for (const line of after.split('\n')) {
    const text = line.match(/^- (?:text|status) "([^"\\]{2,48})"$/)?.[1]
    if (text && !old.has(line) && loading.test(text) && /正在|中|请稍|[.…。]|loading|fetching|please wait/i.test(text)) return text
  }
}

// Some pages disable "more" during a fetch without setting aria-busy.
// The only difference must be the host's marker on a single button line.
function onlyButtonDisabled(before: string, after: string) {
  if (!before || after.length !== before.length + ' [disabled]'.length) return false
  const lines = before.split('\n')
  let count = 0
  const next = after.split('\n')
  return lines.length === next.length && next.every((line, i) => {
    if (line === lines[i]) return true
    if (++count > 1 || !/^\s*- button /.test(line)) return false
    return line.replace(/(\[ref=e\d+\]) \[disabled\]/, '$1') === lines[i]
  })
}

export const observeAfterClick = async (
  id: string,
  result: ActResult,
  fromUrl: string,
  frame?: string,
  signal?: AbortSignal,
  currentBrowser?: () => string,
): Promise<ActResult> => {
  // A hidden opener may stop servicing DOM probes on WebView2. Its focus
  // and snapshot cannot provide evidence for the newly selected tab.
  const switched = () => currentBrowser && currentBrowser() !== id
  signal?.throwIfAborted()
  if (switched()) return result
  const previous = cachedPageSnap(id)
  const beforeSnap = previous?.snapshot || ''
  let busyCleared = false
  let base: ActResult
  if (!result.ok) {
    base = {
      ...result,
      ok: false,
      error: result.error || '点击失败',
    }
  } else {
    const from = String(fromUrl || '').split('#')[0]
    const beforeFocus = lastFocus.get(id)
    const timeout = /passport2|\/login/i.test(from) ? 3500 : 900
    try {
      const nav = await waitForNavigation(id, { from, timeout, settleBusy: !previous?.busy, signal, currentBrowser })
      signal?.throwIfAborted()
      if (switched()) return result
      busyCleared = nav.busyCleared === true
      const url = String(nav.url || from)
      const navigated = Boolean(url && from && url.split('#')[0] !== from)
      if (navigated) noteCourseNavigation(id, from, url)
      const focus = await readFocus(id)
      if (switched()) return result
      if (focus) lastFocus.set(id, focus)
      base = {
        ok: true,
        text: result.text,
        url,
        navigated,
        focusChanged: beforeFocus != null && focus !== '' ? beforeFocus !== focus : undefined,
        hint: navigated ? `已跳到 ${url}` : undefined,
      }
    } catch {
      signal?.throwIfAborted()
      base = {
        ok: true,
        text: result.text,
        url: from,
        navigated: false,
      }
    }
  }
  signal?.throwIfAborted()
  if (switched()) return result
  const samePage = () => Boolean(result.ok && result.dispatched !== false && !result.requiresRefresh && !frame
    && !base.navigated && base.url === fromUrl && previous && previous.url === fromUrl
    && !previous.sensitive && !previous.protectedSnapshot && !previous.captcha && !previous.httpStatus
    && previous === cachedPageSnap(id) && !signal?.aborted && !switched())
  let seen = await attachActionSnapshot(id, base, frame, false, samePage)
  signal?.throwIfAborted()
  if (switched()) return result
  // The click already ran. On a slow renderer, get one fresh observation
  // before the next action can replace this view. Never repeat the click.
  if (seen.snapshotStale && !seen.snapshotError && !seen.requiresRefresh && !seen.navigated && seen.url === fromUrl && samePage()) {
    seen = await attachActionSnapshot(id, base)
    signal?.throwIfAborted()
    if (switched()) return result
  }
  if (result.ok) {
    const pending = !result.requiresRefresh && !previous?.busy && previous?.url === fromUrl &&
      !seen.navigated && !seen.busy && !seen.snapshotStale && !seen.snapshotError && !seen.requiresRefresh &&
      seen.url === fromUrl && !seen.httpStatus && newLoadingText(beforeSnap, String(seen.snapshot || ''))
    if (pending) {
      const atMarker = cachedPageSnap(id)
      if (atMarker?.url === fromUrl && !atMarker.sensitive && !atMarker.captcha && !atMarker.protectedSnapshot) {
        const nav = await waitForNavigation(id, { from: fromUrl, settleBusy: 'pending', marker: pending, signal, currentBrowser })
        signal?.throwIfAborted()
        if (switched()) return result
        if (cachedPageSnap(id) !== atMarker) return { ...base, snapshotStale: true, requiresRefresh: true }
        seen = await attachActionSnapshot(id, base, frame)
        signal?.throwIfAborted()
        if (switched()) return result
        if (seen.url === fromUrl && newLoadingText(beforeSnap, String(seen.snapshot || ''))) {
          seen.busy = true
          seen.hint = '内容仍在加载，稍后只读核对，不要重复操作。'
        } else if (nav.busyCleared && !nav.reason && seen.url === fromUrl) busyCleared = true
      }
    }
    const transition = (page: ActResult) => !page.navigated && !page.busy && !page.snapshotStale &&
      !page.snapshotError && !page.snapshotTruncated && !page.requiresRefresh && page.url === fromUrl &&
      onlyButtonDisabled(beforeSnap, String(page.snapshot || ''))
    if (!result.requiresRefresh && !previous?.busy && previous?.url === fromUrl && transition(seen)) {
      signal?.throwIfAborted()
      const current = cachedPageSnap(id)
      if (current?.url === fromUrl && (current === previous || current.snapshot === seen.snapshot)) {
        // One extra read only. A permanent disabled state must not block the turn.
        await waitMs(600)
        signal?.throwIfAborted()
        if (switched()) return result
        if (cachedPageSnap(id) === current) {
          seen = await attachActionSnapshot(id, base, frame)
          if (switched()) return result
          signal?.throwIfAborted()
        }
      }
    }
    if (seen.snapshotStale) seen.hint = [seen.hint, '操作结果仍需核对。先用 browser_get_page 读取当前内容，不要重复点击。'].filter(Boolean).join(' ')
    const landed = String(seen.url || '').split('#')[0]
    const from = String(fromUrl || '').split('#')[0]
    if (landed && from && landed !== from && !seen.navigated) {
      seen.navigated = true
      noteCourseNavigation(id, from, landed)
    }
    const after = String(seen.snapshot || '')
    const before = clipSnapshot(beforeSnap).text
    const frameScope = (text: string) => (text.match(/^- iframe .*$/gm) || []).sort().join('\n')
    const comparable = frameScope(before) === frameScope(after)
    seen.domChanged = Boolean(seen.navigated) || (!seen.snapshotStale && comparable && snapshotContentChanged(before, after))
    if (after.trim() && !seen.busy && !seen.snapshotStale && !seen.snapshotError && !seen.requiresRefresh) {
      // Describe what changed, independently of whether the user's goal is met.
      if (busyCleared && !seen.navigated && landed && landed === from) seen.busyCleared = true
      const state = transition(seen) ? '仅观察到按钮禁用，结果尚未确认。等待后只读核对，不要重复点击。'
        : seen.busyCleared ? '同页加载标记已消失。' : seen.domChanged && !seen.navigated ? '同页内容已变化。' : ''
      const use = seen.snapshotTruncated || seen.httpStatus === 403 ? '' : ACTION_SNAPSHOT_HINT
      seen.hint = [seen.hint, state, use].filter(Boolean).join(' ') || undefined
    }
  }
  return seen
}
