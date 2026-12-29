// Per-turn detection only. No page text, tool arguments or fingerprints go into a checkpoint.
// A match must never authorize an action, suppress verification or prove completion.
const maxPeriod = 3
const fingerprint = (value: string) => {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return value.length + '/' + hash
}

const waiting = (row: Record<string, unknown>) => (
  row.waiting || row.watching || row.loading || row.busy || row.workflowPending || row.challenge
  || row.loginRequired || row.pageLoadTimedOut || row.currentTime != null
  || ['waiting', 'pending', 'loading', 'playing', 'watching'].includes(String(row.status))
)

// Older packages can report a business block without setting noProgress.
// A verified empty search, a pending workflow or a sign-in challenge is not
// evidence that the agent is stuck.
export function siteStalled(row: Record<string, any>) {
  const data = row.result
  if (row.ok !== true || !data || typeof data !== 'object' || data.ok === false) return false
  if (data.noProgress === true) return true
  if (waiting(row) || waiting(data) || row.authentication_only || row.workflow_id || row.resultUncertain
    || row.captcha || data.captchaImage || data.loggedIn === false || data.retryAfterMs > 0) return false
  return data.status === 'blocked' || (data.status === 'not_found' && row.observed === false && row.read_only === true)
}

// A package refusing to start on the current page will return the same
// explanation even if the model cycles through different target IDs.
export function siteBlockKey(tool: string, row: Record<string, any>, scope: string) {
  const data = row.result
  if (row.read_only !== true || row.observed !== false || data.status !== 'blocked'
    || !data.message || waiting(row) || waiting(data) || data.retryAfterMs > 0 || row.workflow_id
    || row.resultUncertain || row.captcha || data.captchaImage || data.loggedIn === false) return ''
  return fingerprint(JSON.stringify([scope, tool, row.repository, data]))
}

// Count only full, expired waits followed by a fresh, still-busy read.
// A new tab, document, visible change or other browser action starts over.
export const createPendingPageLimit = () => {
  let previous = '', count = 0
  return (name: string, page: Record<string, any>, browserId: string, revision: number) => {
    if (!name.startsWith('browser_') || name === 'browser_todo' || name === 'browser_run_status') return false
    if (name !== 'browser_get_page' || !browserId || !page.url || page.pageLoadTimedOut !== true || !page.busy ||
      page.error || page.denied || page.captcha || page.protectedSnapshot || page.snapshotStale || page.ok === false) {
      previous = ''
      return false
    }
    const key = fingerprint(JSON.stringify([browserId, revision, page.url, page.frameId, page.loaderId,
      String(page.snapshot || '').replace(/\[ref=e\d+\]/g, '[ref]')]))
    count = key === previous ? count + 1 : 1
    previous = key
    return count >= 3
  }
}

// A click, a page read and a scroll may all return the same visible content.
// This comparison never authorizes replay, verifies a write or blocks a read.
export const createSnapshotProgress = () => {
  let generation = 0
  let last: { key: string; count: number; acted: boolean; cleared: boolean } | undefined
  return (name: string) => {
    if (!name.startsWith('browser_') || ['browser_find', 'browser_run_status', 'browser_todo'].includes(name)) return
    const token = ++generation
    const prior = last
    // Starting another operation, throwing or stopping breaks the chain.
    last = undefined
    if (!/^browser_(get_page|click|click_text|scroll)$/.test(name)) return
    return (args: Record<string, unknown>, page: Record<string, any>, scope: string) => {
      const snap = page.snapshot
      if (token !== generation || !scope || !page.url || typeof snap !== 'string' || !snap.trim()
        || waiting(page) || args.refresh || args.force_refresh || args.wait || (args.effect && args.effect !== 'interact')
        || page.navigated || page.tabChanged || page.empty || page.truncated || page.requiresRefresh
        || page.snapshotError || page.snapshotStale || page.snapshotTruncated || page.framesCapped
        || page.protectedSnapshot || page.captcha || page.denied || page.dispatched === false
        || page.resultUncertain || page.pendingOperations?.length) return
      const frames = Array.isArray(page.frames) ? page.frames.map(frame => [frame?.frameId, frame?.loaderId]) : []
      const key = fingerprint(JSON.stringify([scope, page.url, page.frame, page.frameId, page.loaderId,
        frames, page.accountPage, snap.replace(/\[ref=e\d+\]/g, '[ref]')]))
      const same = prior?.key === key ? prior : undefined
      const count = (same?.count || 0) + 1
      const acted = name !== 'browser_get_page' || Boolean(same?.acted)
      const cleared = page.busyCleared === true && page.domChanged === true
      last = { key, count, acted, cleared }
      if (!acted || count < 2) return
      const items = snap.match(/^- item "/gm)?.length || 0
      const visible = items ? '当前快照有 ' + items + ' 条可见列表项。' : ''
      if (count >= 3) return { repeated: true, hint: '连续三份快照的文字和控件相同。' + visible
        + '若已能回答就直接回复。若目标未出现，检查定位或加载状态，不能据此认定为空、宣告操作成功或重复提交。' }
      if (name === 'browser_get_page' && same?.cleared && items) {
        return { repeated: false, hint: '本次读取的内容与操作后相同。' + visible + '用户只问这些条目时直接按原文回复。' }
      }
    }
  }
}

// Charge a round only when every observation in the model response was
// already repeated three times. A mixed batch, an action or a real wait
// breaks the streak. Never cancel an in-flight read or skip a queued check.
export const createRepeatedRoundLimit = () => {
  let previous = 0, repeated = false, changed = false
  let block = '', priorBlock = '', blockedRounds = 0, mixed = false
  return {
    begin() {
      previous = repeated && !changed ? previous + 1 : 0
      repeated = changed = false
      blockedRounds = block && !mixed ? (block === priorBlock ? blockedRounds + 1 : 1) : 0
      priorBlock = block
      block = ''
      mixed = false
    },
    record(duplicate: boolean, reason = '') {
      if (duplicate) repeated = true
      else changed = true
      if (!reason || (block && block !== reason)) mixed = true
      block = reason
    },
    // Stop only *between* rounds. Give the model two chances to change
    // paths and preserve any successful observation in a mixed batch.
    reached: () => (repeated && !changed && previous >= 3)
      || (!mixed && !!block && block === priorBlock && blockedRounds >= 2),
  }
}

export const createReadProgress = () => {
  const recent: string[] = []
  let scope = '', repository = ''
  const reset = () => { recent.length = 0; scope = ''; repository = '' }
  return {
    reset,
    observe(name: string, args: Record<string, unknown>, receipt: Record<string, any>, identity: string) {
      if (!identity || args.refresh || args.force_refresh || args.wait || waiting(receipt)
        || receipt.empty || receipt.snapshotStale || receipt.resultUncertain || receipt.pendingOperations?.length
        || receipt.snapshotError || receipt.requiresRefresh || receipt.tabChanged || receipt.captcha
        || receipt.sensitive || receipt.protectedSnapshot || receipt.denied || receipt.error || receipt.ok === false
        || receipt.httpStatus || receipt.workflow_id || receipt.result?.workflowPending) return reset()
      let evidence: string
      if (name === 'browser_get_page' && typeof receipt.snapshot === 'string' && receipt.snapshot.trim()) {
        evidence = JSON.stringify([receipt.url, receipt.frameId, receipt.loaderId, receipt.accountPage,
          receipt.snapshot.replace(/ref=e\d+/g, 'ref=[current]')])
      } else if (name === 'browser_find' && receipt.ok && receipt.url && Array.isArray(receipt.hits)
        && Number.isSafeInteger(receipt.matchCount)) {
        // No match is evidence about this query and range only. Search is
        // never an observation for verification of an uncertain write.
        const rows = receipt.hits.map((hit: any) => [hit?.line, hit?.text, hit?.context])
        evidence = JSON.stringify([receipt.url, receipt.matchCount, receipt.nextOffset, receipt.partial,
          rows, receipt.lastMatch, receipt.domHits]).replace(/ref=e\d+/g, 'ref=[current]')
      } else {
        const data = receipt.result
        if (receipt.ok !== true || receipt.observed !== true || receipt.read_only !== true
          || receipt.document_list_only || receipt.authentication_only || !data || waiting(data)
          || (!data.noProgress && !['items', 'rows', 'courses', 'chapters', 'questions'].some(key => Array.isArray(data[key])))) {
          return reset()
        }
        // Compare the business result, not the per-invocation observation ID or timestamp.
        evidence = JSON.stringify(data)
      }
      const nextScope = fingerprint(identity)
      const revision = receipt.repository && fingerprint(JSON.stringify(receipt.repository))
      if (scope !== nextScope || (revision && repository && repository !== revision)) reset()
      scope = nextScope
      if (revision) repository = revision
      const params = Object.keys(args).sort().map(key => [key, args[key]])
      recent.push(fingerprint(JSON.stringify([name, params])) + '/' + fingerprint(evidence))
      if (recent.length > maxPeriod * 3) recent.shift()
      for (let period = 1; period <= maxPeriod && period * 3 <= recent.length; period++) {
        const start = recent.length - 3 * period
        if (recent.slice(start + period).every((key, i) => key === recent[start + i])) return period
      }
    },
  }
}
