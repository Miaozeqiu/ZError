import { executeWebsiteService } from './services'
import type { ChatToolContext } from '../toolContext'
import type { ToolDefinition } from '../core/tools'
import { getAgentPolicy } from '../agentPolicy'
import { callProtocol } from '../../browser/protocol'
import { documentEdits } from './execute'
import { isWebsiteHostCommand, validateWebsiteValue } from './protocol'
import { packageWaitFor } from './submissionWait'
import type { ClickExclusion } from '../clickExclusion'

// These schemas are used by the host runner and excluded from model discovery.
export const WEBSITE_HOST_TOOLS: ToolDefinition[] = ['browser_package_read', 'browser_package_act'].map(name => ({
  type: 'function', function: { name, parameters: { type: 'object', properties: {
    service_scope: { type: 'string' }, service_op: { type: 'string' }, request: { type: 'object' }, host: { type: 'string' }, action: { type: 'string' }, effect: {type: 'string', enum:['interact','draft','submit','accept_terms']}, document: { type: 'object' },
    amount: { type: 'integer' }, pdfPage: { type:'integer', minimum:1, maximum:9999 }, index: { type: 'integer' }, url: { type: 'string' }, offset: { type: 'integer' }, selector: { type: 'string' }, nth: { type: 'integer' }, limit: { type: 'integer' },
    attributes: { type: 'array', items: { type: 'string' }, maxItems: 12 }, characters: { type: 'string' }, raster: { type: 'object' }, text: { type: 'string' }, muted: { type: 'boolean' }, secret_ref: { type: 'string' },
    textLimit: { type: 'integer' }, sources: { type: 'array', items: { type: 'string' }, maxItems: 13 },
    until: { type: 'string' }, timeoutMs: { type: 'integer' }, wait_id: { type: 'string' }, edits: documentEdits,
  }, required: ['host', 'action'], additionalProperties: false } },
}))
// Only these two internal schemas are fixed. Resolve public tools against the
// current page on every use, including calls made from inside a package.
export const hostCommandCatalog = (live: () => unknown[] | Promise<unknown[]>) =>
  (name: string) => isWebsiteHostCommand(name) ? WEBSITE_HOST_TOOLS : live()

const reads = new Set(['service', 'list', 'frames', 'query', 'glyphs', 'value', 'image', 'compare', 'media_read', 'media_wait', 'media_cancel', 'media_sources'])
const writes = new Set(['service', 'reveal', 'scroll', 'select', 'navigate', 'click', 'fill', 'edit', 'fill_secret', 'media_play', 'media_pause', 'media_mute'])
export async function executeWebsiteHostTool(name: string, args: Record<string, unknown>, ctx: ChatToolContext, browserId: string, excluded?: ClickExclusion) {
  const read = name === 'browser_package_read'
  if (!(read ? reads : writes).has(String(args.action))) return JSON.stringify({ ok: false, reason: 'invalid', error: '宿主文档操作类型不匹配' })
  if (!read && (ctx.role === 'explore' || getAgentPolicy().permissionMode === 'strict')) return JSON.stringify({ ok: false, denied: true, error: '当前权限不允许修改网页' })
  ctx.abort.throwIfAborted()
  if (args.action === 'service') return JSON.stringify(await executeWebsiteService(name, args, ctx, browserId))
  const epoch = ctx.browserEpoch === undefined ? undefined : { expectedEpoch: ctx.browserEpoch }
  if (args.action === 'edit') {
    const edits = args.edits as Record<string, unknown>[]
    try { validateWebsiteValue(edits, documentEdits, '批量填写参数') }
    catch (error) { return JSON.stringify({ ok: false, reason: 'invalid', dispatched: false, error: String(error) }) }
    const { checkSubmission } = await import('./scopedSubmission')
    const { host, document } = args
    const url = String((document as { url?: string })?.url || '')
    const signal = packageWaitFor(browserId)?.signal
    let applied = 0
    // Each edit keeps the native document and tab gates. The run journals the
    // batch once, and a failure after any edit requires a fresh observation.
    for (const item of edits) {
      ctx.abort.throwIfAborted()
      signal?.throwIfAborted()
      if (ctx.browserId() !== browserId || getAgentPolicy().permissionMode === 'strict') {
        return JSON.stringify({ ok: false, reason: applied ? 'partial_edit' : 'stale', dispatched: applied > 0, applied, error: '批量填写时标签或权限已变化' })
      }
      const edit = { action: item.action, selector: item.selector, nth: item.nth, text: item.text, host, document }
      if (edit.action === 'click') {
        const denied = await checkSubmission({ args: edit, browserId, epoch, sessionId: ctx.parentSessionId || ctx.sessionId,
          currentBrowser: ctx.browserId, signal: ctx.abort, url }, true)
        if (denied) return applied
          ? JSON.stringify({ ok: false, reason: 'partial_edit', dispatched: true, applied, error: JSON.parse(denied).error })
          : denied
      }
      ctx.abort.throwIfAborted()
      signal?.throwIfAborted()
      const result = await callProtocol(browserId, 'website_document', edit, epoch)
      if (!result?.ok || result.filled === false) {
        if (!applied && result?.dispatched === false) return JSON.stringify(result)
        return JSON.stringify({ ok: false, reason: 'partial_edit', dispatched: true, applied, error: result?.error || '批量填写未通过网页核对' })
      }
      applied++
    }
    return JSON.stringify({ ok: true, dispatched: true, applied })
  }
  if (args.action === 'click') {
    const { checkSubmission } = await import('./scopedSubmission')
    const url = String((args.document as {url?: string})?.url || '')
    let navigationTarget: 'link' | 'tab' | undefined
    let loginTarget: true | undefined
    const rejected = await checkSubmission({ args, browserId, epoch, excluded, sessionId: ctx.parentSessionId || ctx.sessionId,
      currentBrowser: ctx.browserId, signal:ctx.abort, url, onNavigationTarget: kind => { navigationTarget = kind },
      onLoginTarget: () => { loginTarget = true } })
    if (rejected) return rejected
    ctx.abort.throwIfAborted()
    const wait = packageWaitFor(browserId)
    wait?.signal.throwIfAborted()
    if (wait) wait.clickPending = true
    try {
      const result = await callProtocol(browserId, 'website_document', args, epoch)
      return JSON.stringify({ ...result, navigation_target: navigationTarget, login_target: loginTarget })
    } finally { if (wait) wait.clickPending = false }
  }
  const result = await callProtocol(browserId, 'website_document', args, epoch)
  return JSON.stringify(result)
}
