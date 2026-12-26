import { ACTION_SNAPSHOT_HINT, cachedPageSnap, clipSnapshot, type CachedPageSnap } from '../../browser/engine/pageSnap'
import { disclosureDocuments, linkDestinations, type PageRef } from '../../browser/engine/refs'

type Fields = Record<string, unknown>
export type BrowserReadScope = (id: string) => { url: string; revision: number }

export function newTextHint(lines: number[], hint: unknown) {
  const position = lines.slice(0, 8).join('、') + (lines.length > 8 ? ' 等' : '')
  const original = typeof hint === 'string' ? hint.replace(ACTION_SNAPSHOT_HINT, '').trim() : ''
  return [original, `新增正文在 snapshot 第 ${position} 行。只读查询核对指定对象和字段后，信息齐全就直接回答，无需滚动、重读或另找入口。`].filter(Boolean).join(' ')
}

export function singleClickRef(args: Fields) {
  if (Object.keys(args).every(key => key === 'ref' || (key === 'effect' && args.effect === 'interact')
    || (key === 'button' && args.button === 'left') || (key === 'click_count' && args.click_count === 1))
    && typeof args.ref === 'string' && /^e\d+$/.test(args.ref)) return args.ref
}

const usable = (page: CachedPageSnap | null): page is CachedPageSnap => {
  if (!page || !/^https?:\/\//i.test(page.url) || !page.snapshot || page.busy || page.sensitive
    || page.captcha || page.protectedSnapshot || page.httpStatus === 403) return false
  const age = Date.now() - page.at
  return age >= 0 && age <= 120_000
}

const native = (ref: PageRef, expanded: boolean) => ref.role === 'button' && !ref.disabled && ref.expanded === expanded
  && ref.locator.by === 'css' && ref.locator.value && disclosureDocuments.has(ref)

// An anchor may also log out, enroll, vote or perform another action via GET.
// Only allow ordinary, direct same-origin document links for passive review.
function destinationOf(target: PageRef, before: CachedPageSnap) {
  const href = linkDestinations.get(target)
  if (!href || target.disabled || target.role !== 'link' || target.opensTab || target.framePath || target.locator.framePath
    || !before.navigationStamp || href.split('#')[0] === before.url.split('#')[0]) return
  try {
    const to = new URL(href)
    if (to.origin !== new URL(before.url).origin || to.username || to.password || !/^https?:$/.test(to.protocol)) return
    const action = /退出|登[录出]|注销|注册|报名|加入|订阅|退课|选课|预约|支付|购买|同意|确认|投票|提交|交卷|保存|删除|发布|下载|上传|(?:^|[^a-z])(?:log[-_ ]?(?:in|out)|sign[-_ ]?(?:in|out|up)|register|enroll|join|subscribe|unsubscribe|book|reserve|checkout|pay|confirm|vote|submit|save|delete|remove|publish|download|upload)(?![a-z])/i
    if (!action.test(target.name) && !action.test(decodeURIComponent(to.pathname + to.search + to.hash))) return to.href
  } catch { return }
}

// This is evidence for a read-only review, never permission to click,
// verification of a pending write or proof of a site workflow.
export function captureReviewClick(browserId: string, args: Fields, scope?: BrowserReadScope) {
  const ref = singleClickRef(args)
  const before = cachedPageSnap(browserId)
  if (!ref || !browserId || !usable(before)) return
  const target = before.refs.find(entry => entry.id === ref)
  if (!target) return
  const start = scope?.(browserId)
  const destination = destinationOf(target, before)
  if (destination ? start?.url !== before.url : !native(target, false)) return
  const origin = disclosureDocuments.get(target)?.origin
  return (call: string, result: Fields) => {
    const page = cachedPageSnap(browserId)
    const current = scope?.(browserId)
    if (!usable(page) || page === before || page.at < before.at || page.url !== result.url
      || current?.revision !== start?.revision || result.ok !== true || result.tabChanged || result.requiresRefresh
      || result.busy || result.loading || result.empty || result.snapshotError || result.snapshotStale || result.pageLoadTimedOut
      || result.resultUncertain || result.denied || result.error || result.dispatched === false || !result.snapshot
      || result.challenge || result.loginRequired || result.httpStatus === 403 || result.snapshot !== clipSnapshot(page.snapshot).text) return
    // Point to new text in the exact snapshot the model receives. Do not
    // copy untrusted page text into control instructions or infer an answer.
    const previous = new Set(before.snapshot.split('\n'))
    const lines: number[] = []
    if (!result.snapshotTruncated) {
      String(result.snapshot).split('\n').forEach((line, index) => {
        if (destination && !line.startsWith('-')) return
        if (/^\s*- (text|item|row) /.test(line) && !previous.has(line)) lines.push(index + 1)
      })
    }
    if (destination) {
      if (result.navigated !== true || page.url !== destination || current?.url !== destination
        || !page.navigationStamp || !before.navigationStamp || page.navigationStamp <= before.navigationStamp) return
      return { lines, linkNavigation: { call, ref, browserId, at: page.at, revealed: lines.length > 0 } }
    }
    if (result.navigated || page.url !== before.url) return
    const opened = page.refs.find(entry => native(entry, true) && entry.name === target.name
      && entry.framePath === target.framePath && entry.locator.framePath === target.locator.framePath
      && entry.locator.value === target.locator.value)
    const document = opened && disclosureDocuments.get(opened)
    if (!document || document.origin !== origin) return
    if (!document.hasBody) lines.length = 0
    return { lines, disclosure: { call, ref, browserId, at: page.at, revealed: lines.length > 0 } }
  }
}
