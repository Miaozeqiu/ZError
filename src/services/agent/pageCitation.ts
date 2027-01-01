import { isPassivePageRead } from './core/browserEffects'
import { freshObservation } from './core/run'

type Step = { id: string; name?: string; status: string; result?: string; arguments?: string }

// A citation can invalidate a proposed finish, never clear another requirement.
// Walk backwards only to the newest read or invalidating browser operation.
export function currentPageCitation(steps: Step[], browserId: string, currentUrl: string,
  observationId: unknown, now = Date.now()): boolean {
  if (!browserId || !currentUrl || typeof observationId !== 'string' || !observationId) return false
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]!
    if (!step.name?.startsWith('browser_') || step.name === 'browser_finish') continue
    if (step.status !== 'done') return false
    if (step.name === 'browser_todo') continue
    if (!isPassivePageRead(step) || step.name === 'browser_wait') return false
    if (step.name !== 'browser_get_page' && step.name !== 'browser_screenshot') continue
    if (step.id !== observationId) return false
    try {
      const read = JSON.parse(step.result || '{}')
      return read.observation_id === step.id && read.observed_browser_id === browserId && read.url === currentUrl
        && freshObservation(read.observed_at, now)
        && !read.challenge && !read.loginRequired && !read.userTakeover
        && read.ok !== false && !read.error && !read.empty && !read.denied && !read.snapshotStale && !read.snapshotError
        && !read.captcha && !read.protectedSnapshot && !read.busy && !read.loading && !read.pageLoadTimedOut
        && !read.requiresRefresh && !read.resultUncertain && !read.pendingOperations?.length && !read.tabChanged
    } catch { return false }
  }
  return false
}
