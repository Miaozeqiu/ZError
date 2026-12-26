import { cachedPageSnap, clipSnapshot, type CachedPageSnap } from '../../browser/engine/pageSnap'
import { disclosureDocuments, type PageRef } from '../../browser/engine/refs'

type Fields = Record<string, unknown>

export function disclosureRef(args: Fields) {
  if (Object.keys(args).every(key => key === 'ref' || (key === 'effect' && args.effect === 'interact')
    || (key === 'button' && args.button === 'left') || (key === 'click_count' && args.click_count === 1))
    && typeof args.ref === 'string' && /^e\d+$/.test(args.ref)) return args.ref
}

const usable = (page: CachedPageSnap | null): page is CachedPageSnap => {
  if (!page || !/^https?:\/\//i.test(page.url) || !page.snapshot || page.busy || page.sensitive || page.captcha || page.protectedSnapshot) return false
  const age = Date.now() - page.at
  return age >= 0 && age <= 120_000
}

const native = (ref: PageRef, expanded: boolean) => ref.role === 'button' && !ref.disabled && ref.expanded === expanded
  && ref.locator.by === 'css' && ref.locator.value && disclosureDocuments.has(ref)

// This allows a read-only *review* of visible information. It neither gives
// permission to click nor verifies a pending write or a site workflow.
export function captureDisclosure(browserId: string, args: Fields, scope?: (id: string) => string) {
  const ref = disclosureRef(args)
  const before = cachedPageSnap(browserId)
  if (!ref || !browserId || !usable(before)) return
  const target = before.refs.find(entry => entry.id === ref)
  if (!target || !native(target, false)) return
  const origin = disclosureDocuments.get(target)?.origin
  const revision = scope?.(browserId)
  return (call: string, result: Fields) => {
    const page = cachedPageSnap(browserId)
    if (!usable(page) || page === before || page.at < before.at || page.url !== before.url || page.url !== result.url
      || scope?.(browserId) !== revision || result.ok !== true || result.navigated || result.tabChanged || result.requiresRefresh
      || result.busy || result.loading || result.empty || result.snapshotError || result.snapshotStale || result.pageLoadTimedOut
      || result.resultUncertain || result.denied || result.error || result.dispatched === false || !result.snapshot
      || result.snapshot !== clipSnapshot(page.snapshot).text) return
    const opened = page.refs.find(entry => native(entry, true) && entry.name === target.name
      && entry.framePath === target.framePath && entry.locator.framePath === target.locator.framePath
      && entry.locator.value === target.locator.value)
    const document = opened && disclosureDocuments.get(opened)
    if (!document || document.origin !== origin) return
    const previous = new Set(before.snapshot.split('\n'))
    const revealed = document.hasBody && !result.snapshotTruncated && String(result.snapshot).split('\n')
      .some(line => /^\s*- (text|item|row) /.test(line) && !previous.has(line))
    return { call, ref, browserId, at: page.at, revealed }
  }
}
