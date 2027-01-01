import { cachedPageSnap, snapshotContentChanged, type CachedPageSnap } from '../../browser/engine/pageSnap'
import type { BrowserReadScope } from './clickReview'
import { freshObservation } from './run'

const complete = (page: CachedPageSnap | null): page is CachedPageSnap => Boolean(page
  && page.documentStamp && page.snapshot.trim() && !page.busy && !page.sensitive && !page.captcha
  && !page.httpStatus && !page.protectedSnapshot && !page.textTruncated && !page.framesCapped
  && freshObservation(page.at))

// A scroll at the boundary may return an identical, newly captured document.
// Bind that no-op to a prior observation. It never verifies a pending write.
export function captureStationaryScroll(browserId: string, page: string, scope?: BrowserReadScope) {
  const before = cachedPageSnap(browserId)
  const start = scope?.(browserId)
  if (!scope || !start || !complete(before) || before.url !== start.url || !/^https?:\/\//i.test(start.url)) return
  const { url, revision } = start
  return (call: string, result: Record<string, unknown>) => {
    const after = cachedPageSnap(browserId)
    const current = scope(browserId)
    if (!complete(after) || before === after || before.documentStamp !== after.documentStamp || after.at < before.at
      || current.revision !== revision || current.url !== url || after.url !== url || result.url !== url
      || result.ok !== true || result.scrolled !== false || result.deltaX !== 0 || result.deltaY !== 0
      || result.snapshot !== after.snapshot || snapshotContentChanged(before.snapshot, after.snapshot)
      || result.busy || result.loading || result.navigated || result.tabChanged || result.empty || result.denied
      || result.error || result.snapshotError || result.snapshotStale || result.snapshotTruncated || result.requiresRefresh
      || result.resultUncertain || result.pendingOperations || result.pageLoadTimedOut || result.httpStatus || result.challenge) return
    return { call, page, browserId }
  }
}
