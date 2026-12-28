import type { CompletionStep } from './taskCompletion'
import { withoutInputValues } from '../browser/engine/pageSnap'
import { usablePage } from '../model/browserEvidence'

type Result = Record<string, any>
type Active = { id: string; url: string; revision: number }
type ReadTab = (id: string) => Promise<Result>

function origin(raw: unknown) {
  if (typeof raw !== 'string') return
  try {
    const url = new URL(raw)
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.origin
  } catch { /* not a page */ }
}

// Per turn, track only the same-origin opener/child pair attested by the
// native popup event. A random tab selection never initiates an extra read.
export function createTabReadback(current: () => Active, urlOf: (id: string) => string) {
  let pair: { from: string; to: string; opener: string; revision: number } | undefined
  return async function follow(call: { id: string; name: string }, receipt: Result, read: ReadTab) {
    if (receipt.ok !== true || receipt.denied || receipt.error || receipt.resultUncertain || receipt.challenge ||
      receipt.requiresRefresh || receipt.dispatched === false || receipt.pendingOperations?.length) return
    const active = { ...current() }
    if (call.name === 'browser_click') {
      const target = receipt.popupNavigation
      if (!receipt.tabChanged || !target?.from || target.to !== active.id || target.from === active.id || target.call !== call.id) return
      const opener = urlOf(target.from)
      if (!origin(opener) || origin(active.url) !== origin(opener)) return
      pair = { from: target.from, to: active.id, opener, revision: active.revision }
    } else if (call.name === 'browser_select_tab') {
      const back = pair
      pair = undefined
      if (!back || receipt.browser_id !== active.id || back.from !== active.id || active.url !== back.opener ||
        active.revision !== back.revision || origin(urlOf(back.to)) !== origin(active.url)) return
    } else return
    const page = await read(active.id)
    const latest = current()
    // A read is still a real, separately audited browser_get_page. Only
    // inline the public text of the exact selected page in the tool reply.
    if (!usablePage(page) || !page.observation_id || page.observed_browser_id !== active.id ||
      latest.id !== active.id || latest.revision !== active.revision || active.url !== latest.url ||
      page.url !== latest.url || typeof page.snapshot !== 'string' || !page.snapshot.trim()) return
    const selectedPage = Object.fromEntries(['url', 'title', 'snapshot', 'snapshotTruncated', 'framesCapped',
      'observation_id', 'observed_at', 'observed_browser_id', 'hint'].filter(k => page[k] !== undefined).map(k => [k, page[k]]))
    selectedPage.snapshot = withoutInputValues(page.snapshot)
    return JSON.stringify({ ...receipt, selectedPage,
      hint: '已切换并读取当前标签。只用 selectedPage 的新快照。信息齐全可直接回答，不必重复读取。' })
  }
}

const parse = (step: CompletionStep): Result => {
  try { return JSON.parse(step.result || '{}') || {} } catch { return {} }
}

// A natural request needn't use the words “read only”. Require the same
// host-bound observations in both tabs before proposing a normal finish.
export function verifiedPopupReturn(steps: CompletionStep[], browserId?: string, url?: string, now = Date.now()) {
  const [click, ...rest] = steps
  if (!click || click.status !== 'done' || click.name !== 'browser_click' || !browserId || !origin(url)) return false
  const result = parse(click)
  const popup = result.popupNavigation
  if (result.ok !== true || result.tabChanged !== true || popup?.call !== click.id || popup.from !== browserId ||
    !popup.to || popup.to === browserId || result.resultUncertain || result.denied) return false
  let returned = false, seen = false
  for (const step of rest) {
    if (step.status !== 'done') return false
    if (['load_agent_tools', 'browser_run_status'].includes(step.name)) continue
    const data = parse(step)
    if (!usablePage(data)) return false
    if (step.name === 'browser_select_tab') {
      if (!seen || returned || data.ok !== true || data.browser_id !== browserId) return false
      returned = true
      seen = false
      continue
    }
    if (step.name === 'browser_find' && seen && data.ok && (returned ? data.url === url : origin(data.url) === origin(url))) continue
    if (step.name !== 'browser_get_page' || data.observation_id !== step.id || !Number.isFinite(data.observed_at) ||
      data.observed_at > now || now - data.observed_at > 120000 || data.observed_browser_id !== (returned ? browserId : popup.to) ||
      (returned ? data.url !== url : origin(data.url) !== origin(url))) return false
    seen = true
  }
  return returned && seen
}
