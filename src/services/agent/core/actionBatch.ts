import { cachedPageSnap, type CachedPageSnap } from '../../browser/engine/pageSnap'
import type { BrowserReadScope } from './clickReview'
import { linkDestinations, popupDestinations, viewSwitches, type PageRef } from '../../browser/engine/refs'

const targeting = /^browser_(?:click|click_text|drag|hover|press|scroll|select_option|set_checked|speech_input|type|upload)$/
function sameTarget(before?: PageRef, after?: PageRef) {
  if (!before || !after || before.id !== after.id || before.value !== after.value) return false
  // A virtual list may reuse the same name and CSS locator for another
  // destination. The private URL and login binding never leave this check.
  if (linkDestinations.get(before) !== linkDestinations.get(after) ||
    popupDestinations.get(before) !== popupDestinations.get(after)) return false
  const oldView = viewSwitches.get(before), newView = viewSwitches.get(after)
  if (oldView?.path !== newView?.path || oldView?.origin !== newView?.origin) return false
  // A dependent select may keep its locator and name while its meaning
  // changes. A clipped option list cannot establish that it stayed stable.
  const first = before.nativeSelect, next = after.nativeSelect
  if ((first || next) && (!first || !next || first.truncated || next.truncated ||
    first.multiple !== next.multiple || first.options.length !== next.options.length ||
    first.options.some((choice, index) => choice !== next.options[index]))) return false
  const a = before.locator, b = after.locator
  return before.role === after.role && before.name === after.name && before.context === after.context &&
    before.framePath === after.framePath && !!before.disabled === !!after.disabled &&
    before.checked === after.checked && before.expanded === after.expanded && before.opensTab === after.opensTab &&
    a.by === b.by && a.value === b.value && a.name === b.name && a.exact === b.exact && a.nth === b.nth && a.frame === b.frame &&
    a.framePath === b.framePath && a.frameId === b.frameId && a.loaderId === b.loaderId && a.backend === b.backend &&
    a.role === b.role && JSON.stringify(a.login) === JSON.stringify(b.login)
}

const stamp = (snap: CachedPageSnap) => snap.documentStamp ?? snap.navigationStamp

// A model emits all calls in one response against the same observation.
// Serial execution alone doesn't prevent e2 from becoming a delete button
// after an earlier click. Keep this guard in memory, never in the audit log.
export function createActionBatch(tab: () => string, scope?: BrowserReadScope) {
  let start: { id:string; url:string; revision:number; page:CachedPageSnap | null } | undefined
  return {
    begin() {
      const id = tab()
      start = id && scope ? { id, ...scope(id), page:cachedPageSnap(id) } : undefined
    },
    stale(name: string, args: Record<string, any>) {
      if (!start || !scope || !targeting.test(name)) return false
      if (tab() !== start.id) return true
      const current = scope(start.id)
      if (start.url !== current.url || start.revision !== current.revision) return true
      const page = cachedPageSnap(start.id)
      const before = start.page
      if (page === before) return false
      const items = Array.isArray(args.items) ? args.items : []
      const refs = [args.ref, args.from_ref, args.to_ref, ...items.map(item => item?.ref)]
        .filter((ref): ref is string => typeof ref === 'string' && /^e\d+$/.test(ref.trim()))
      if (!before || !page) return true
      if (page.url !== before.url || stamp(page) !== stamp(before) || page.busy || page.httpStatus ||
        Boolean(page.sensitive) !== Boolean(before.sensitive) || !!page.captcha !== !!before.captcha ||
        !!page.protectedSnapshot !== !!before.protectedSnapshot) return true
      if (args.region && !page.scrollRegions?.some(r => r.id === args.region &&
        before.scrollRegions?.some(old => old.id === r.id && old.key === r.key))) return true
      // Text, ordinal and CSS targets cannot reliably be matched to one
      // cached ref. If the view changed, ask for a fresh decision. Scrolling
      // the document or an identified region does not choose a form control.
      const unbound = !refs.length || args.selector || items.some(item => !item?.ref || item.selector)
      if (unbound && (name !== 'browser_scroll' || args.selector || args.ref)) {
        if (before.snapshot !== page.snapshot || before.refs.length !== page.refs.length ||
          before.refs.some((ref, i) => !sameTarget(ref, page.refs[i]))) return true
      }
      return refs.some(raw => {
        const ref = raw.trim()
        return before.sourceRows?.get(ref)?.key !== page.sourceRows?.get(ref)?.key ||
          !sameTarget(before.refs.find(r => r.id === ref), page.refs.find(r => r.id === ref))
      })
    },
  }
}
