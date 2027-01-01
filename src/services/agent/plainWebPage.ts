import { cachedPageSnap } from '../browser/engine/pageSnap'
import { parseToolArgs } from './toolArgs'
import { knownWebsite } from './websiteIdentity'

export type BrowserPageContext = { url: string; browserId?: string; hasAttachments?: boolean }

const siteActions = new Set(['browser_request_credentials', 'install_website_repository', 'browser_course_plan',
  'browser_watch', 'browser_site_graph', 'browser_workflows', 'read_agent_skill_file', 'write_agent_skill_file'])

// Share the same site state between the live prompt and discovery. An actual
// login page, a selected site workflow or a failed install keeps full guidance.
export function plainWebPage(page: BrowserPageContext | undefined,
  steps: readonly { name?: string; result?: string; arguments?: string }[] = []) {
  if (!page || page.hasAttachments || knownWebsite(page.url)) return false
  try {
    if (!['http:', 'https:'].includes(new URL(page.url).protocol)) return false
  } catch { return false }
  const snap = page.browserId && cachedPageSnap(page.browserId)
  if (snap && snap.url === page.url && (snap.loginInput || snap.sensitive || snap.captcha || snap.protectedSnapshot)) return false
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step.name && siteActions.has(step.name)) return false
    if (step.name === 'read_agent_skill' && ['site-learn', 'site-graph'].includes(String(parseToolArgs(step.arguments || '').skill_id))) return false
    if (step.name === 'browser_navigate' || step.name === 'browser_open_tab') {
      const experience = parseToolArgs(step.result || '').website_experience
      return !experience || (typeof experience === 'object' && 'status' in experience && experience.status === 'unavailable')
    }
  }
  return true
}
