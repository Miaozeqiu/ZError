// Per-turn hints only. No page text, tool arguments or fingerprints go into a checkpoint.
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

export const createReadProgress = () => {
  const recent: string[] = []
  let scope = '', repository = ''
  const reset = () => { recent.length = 0; scope = ''; repository = '' }
  return {
    reset,
    observe(name: string, args: Record<string, unknown>, receipt: Record<string, any>, identity: string) {
      if (!identity || args.refresh || args.force_refresh || args.wait || waiting(receipt)
        || receipt.empty || receipt.snapshotStale || receipt.resultUncertain || receipt.pendingOperations?.length) return reset()
      let evidence: string
      if (name === 'browser_get_page' && typeof receipt.snapshot === 'string' && receipt.snapshot.trim()) {
        evidence = JSON.stringify([receipt.url, receipt.frameId, receipt.loaderId, receipt.accountPage,
          receipt.snapshot.replace(/ref=e\d+/g, 'ref=[current]')])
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
