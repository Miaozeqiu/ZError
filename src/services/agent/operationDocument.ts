import { evalBrowserViewMain } from '../browser/eval'
import type { OperationDocument } from './core/operationEvidence'

// The tab list can lag behind pushState and fragment changes. A reload at
// the same URL starts a new document. This probe never reads page content.
export async function readOperationDocument(id: string): Promise<OperationDocument | undefined> {
  const page = await evalBrowserViewMain(id,
    'document.readyState === "loading" ? null : ({ url: location.href, started: performance.timeOrigin })',
  ).catch(() => null)
  if (typeof page?.url !== 'string' || !page.url || !Number.isFinite(page.started) || page.started <= 0) return
  return { url: page.url, started: page.started }
}
