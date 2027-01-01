import { cachedPageSnap, withoutInputValues } from '../browser/engine/pageSnap'
import { usablePage } from '../model/browserEvidence'
import { knownWebsite } from './websiteIdentity'
import { allowsPageContext } from './pageContextUrl'
import { freshObservation } from './core/run'

export type OpeningPage = Readonly<{ id: string; url: string; revision: number; documentStamp?: number }>
type Tab = OpeningPage & { userControls: boolean }

export const pageUnavailable = '无法附加当前网页。请确认标签页和控制权未变化，或移除网页后重试。'

// Called only by the attachment picker and the CLI. No message, model, page
// text or prior turn can grant a read. Never persist this per-send binding.
export function captureOpeningPage(tab: Tab): OpeningPage | undefined {
  if (!tab.id || tab.userControls || !allowsPageContext(tab.url) || knownWebsite(tab.url)) return
  const snap = cachedPageSnap(tab.id)
  if (snap && (snap.url !== tab.url || snap.sensitive || snap.loginInput || snap.captcha || snap.protectedSnapshot || snap.httpStatus)) return
  return { id: tab.id, url: tab.url, revision: tab.revision, documentStamp: snap?.documentStamp }
}

// Never store page text, frame contents, title, field values or error echoes
// from the attachment in the chat. Keep only host facts for this turn's checks.
export function attachmentReceipt(expected: OpeningPage, page: Record<string, unknown>) {
  if (!usablePage(page) || page.loginInput || page.observed_browser_id !== expected.id || page.url !== expected.url
    || typeof page.observation_id !== 'string' || !page.observation_id || !freshObservation(page.observed_at)) {
    return { ok: false, error: pageUnavailable }
  }
  return { ok: true, url: expected.url, observation_id: page.observation_id, observed_browser_id: expected.id,
    observed_at: page.observed_at, attachment_only: true }
}

export function sameOpeningPage(expected: OpeningPage, now: OpeningPage | undefined) {
  return !!now && now.id === expected.id && now.url === expected.url && now.revision === expected.revision &&
    (expected.documentStamp == null || now.documentStamp === expected.documentStamp)
}

// The regular, audited host tool is used so all control gates, cancellation,
// limits, redaction and verification apply. Never manufacture an observation ID.
export async function openingObservation(expected: OpeningPage, active: () => Tab,
  read: (id: string) => Promise<Record<string, any>>) {
  const matches = (bound: OpeningPage) => sameOpeningPage(bound, captureOpeningPage(active()))
  if (!matches(expected)) return
  const page = await read(expected.id)
  const observed = captureOpeningPage(active())
  if (!observed || !sameOpeningPage(expected, observed) || !attachmentReceipt(expected, page).ok ||
    typeof page.snapshot !== 'string' || !page.snapshot.trim()) return
  const current = () => matches(observed) && freshObservation(page.observed_at)
  const result = Object.fromEntries(['url', 'title', 'snapshotTruncated', 'framesCapped', 'observation_id',
    'observed_browser_id', 'observed_at', 'hint', 'hasGraphics'].filter(k => page[k] !== undefined).map(k => [k, page[k]]))
  // The model can request individual frame metadata on demand. Do not include
  // typed values or the host-only ref registry in the opening message.
  result.snapshot = withoutInputValues(page.snapshot)
  return { id: page.observation_id, name: 'browser_get_page', result: JSON.stringify(result), current }
}
