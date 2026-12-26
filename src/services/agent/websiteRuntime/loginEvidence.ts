import { sameBrowserDocument, type BrowserDocument } from '../../browser/documents'

// Only for deciding whether a subsequent review can finish. This never
// authorizes a credential request, field fill, click or retry.
export function loginEvidence() {
  let valid = true, clicked = false
  let form: BrowserDocument | undefined, landing: BrowserDocument | undefined
  let grant: string | undefined
  const fields = new Set<string>()
  return {
    record(op: string, args: Record<string, unknown>, mutation: boolean, receipt: Record<string, unknown> | null) {
      if (!valid) return
      if (op === 'workflow.checkpoint') { valid = false; return }
      const document = args.document as BrowserDocument | undefined
      const ok = receipt?.ok === true && !receipt.error && !receipt.denied && !receipt.resultUncertain
      if (!mutation) {
        if (clicked && op === 'document.query' && ok && document && form && document.loaderId !== form.loaderId
          && Array.isArray(receipt.nodes) && receipt.nodes.some(node => node?.visible === true)) landing = document
        return
      }
      if (!ok || clicked || receipt.dispatched === false || (args.effect !== undefined && args.effect !== 'interact')) {
        valid = false
        return
      }
      if (!form && (op === 'browser.navigate' || op === 'document.navigate')) return
      if (!form && op === 'credentials.request' && document?.url.startsWith('https://')
        && args.replaceRejected !== true && typeof receipt.credential_id === 'string' && receipt.credential_id) {
        form = document
        grant = receipt.credential_id
        return
      }
      if (!document || !form || !sameBrowserDocument(form, document)) { valid = false; return }
      if (op === 'credentials.fill' && args.credential_id === grant && receipt.filled === true
        && (args.field === 'account' || args.field === 'password') && !fields.has(args.field)) {
        fields.add(args.field)
        return
      }
      if (op === 'document.click' && receipt.login_target === true && receipt.dispatched === true && fields.size === 2) clicked = true
      else valid = false
    },
    confirmed(result: unknown, current?: BrowserDocument) {
      const state = result as Record<string, unknown> | null
      return valid && clicked && landing && current && sameBrowserDocument(landing, current)
        && state?.loggedIn === true && state.ok !== false && !state.challenge && !state.loginRequired
        && !state.noProgress && !state.pageLoadTimedOut && !state.workflowPending && state.status !== 'pending'
    },
  }
}
