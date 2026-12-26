import { cachedPageSnap } from '../browser/engine/pageSnap'
import type { AgentChatMessage } from './chatTypes'

const noScreenshots = /(?:不要|不许|不允许|不用|无需|禁止|别|勿|不能|不得|避免)[^，。！？\n]{0,10}(?:截图|截屏|拍屏|看图|图像)|只(?:读|看|用)(?:页面)?(?:文字|文本)|\b(?:no|without|don't|do not|avoid|never)\b[^.,!?\n]{0,24}(?:screenshots?|screen ?captures?|images?)/i
const privatePage = /(?:^|[./_-])(?:login|sign[-_]?in|passport\d*|password|auth|oauth\d*|captcha|checkout|payment|pay)(?:[./_?#-]|$)/i

// Only recommend a different observation method, never take a screenshot or
// grant permission. The evidence is local to this task, tab and current URL.
export function visualObservationHint(browserId: string, url: string, task: string, active: AgentChatMessage) {
  const page = cachedPageSnap(browserId)
  if (!task || !page || !/^https?:\/\//i.test(url) || page.url !== url || page.captcha || page.busy ||
      page.protectedSnapshot || page.sensitive || page.httpStatus === 403 || privatePage.test(url) || noScreenshots.test(task) ||
      active.run?.needsObservation || active.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')) return ''

  let lastMatches: string | undefined
  let snapshot = ''
  let stalled = false
  const steps = active.steps || []
  for (let i = steps.length - 1; i >= 0 && i >= steps.length - 12; i--) {
    const step = steps[i]
    if (step.kind !== 'tool' || ['load_agent_tools', 'browser_todo', 'browser_run_status'].includes(step.name)) continue
    if (step.name === 'browser_screenshot') return ''
    if (step.name !== 'browser_get_page' && step.name !== 'browser_find') break
    if (step.status !== 'done' || !step.result) return ''
    let result
    try { result = JSON.parse(step.result) } catch { return '' }
    if (!result || result.url !== url || (result.observed_browser_id && result.observed_browser_id !== browserId) ||
        result.ok === false || result.error || result.snapshotStale || result.snapshotError || result.requiresRefresh ||
        result.loading || result.busy || result.jumping || result.loginRequired || result.captcha || result.protectedSnapshot ||
        result.resultUncertain || result.pendingOperations?.length) return ''
    if (step.name === 'browser_find') {
      if (result.ok !== true || !Array.isArray(result.hits) || result.domHits?.length) break
      // Different queries can keep finding the same historical line. New
      // context or another row is progress, even if the label is unchanged.
      const matches = JSON.stringify(result.hits)
      if (lastMatches != null && matches !== lastMatches) break
      if (lastMatches === matches) stalled = true
      lastMatches = matches
    } else {
      if (typeof result.snapshot !== 'string' || !result.snapshot.trim()) break
      const current = result.snapshot.replace(/\[ref=e\d+\]/g, '[ref]')
      if (snapshot && current !== snapshot) break
      if (snapshot) stalled = true
      snapshot = current
    }
  }
  if (page.hasGraphics) return '当前可视区有图形。目标在图中且文字不足时，直接用 browser_screenshot 读图，核对图中的时间和对象。'
  if (stalled) return '连续读取未获得新证据。已有答案就直接回复，否则下一步用 browser_screenshot 核对可视区，不再重复查找、刷新或重开页面。'
  return ''
}
