import { requestAgentApproval } from '../agentApproval'
import { getAgentPolicy } from '../agentPolicy'
import { submissionTitle } from '../submissionTitle'
import { websitePrimaryHost } from '../websiteIdentity'
import { controlEffects } from '../submissionControls'
import { browserDocuments, type BrowserDocument } from '../../browser/documents'
import { callProtocol } from '../../browser/protocol'
import { listCachedPageRefs } from '../../browser/engine/refs'
import { packageWaitFor } from './submissionWait'
import { waitForWebsitePage } from './pageEvents'
import { EXCLUDED_CLICK_HINT, type ClickExclusion } from '../clickExclusion'

type Interaction = {
  excluded?: ClickExclusion
  args: Record<string, unknown>
  browserId: string
  sessionId: string
  currentBrowser: () => string
  signal: AbortSignal
  epoch?: { expectedEpoch: number }
  url: string
  onNavigationTarget?: (kind: 'link' | 'tab') => void
  onLoginTarget?: () => void
}
type Target = {
  label: string
  hint?: string
  role?: string
  identity?: string
  navigation?: 'link' | 'tab'
  login?: boolean
  loading?: boolean
}

const refused = (error: string) => JSON.stringify({ ok: false, denied: true, dispatched: false, error })
// Only a control inspected by the host can nominate a navigation. A link
// additionally needs a document transition or popup after the click.
function navigationTarget(node: { tag: string; visible?: boolean; disabled?: boolean },
  attrs: Record<string, string>, role: string, label: string): Target['navigation'] {
  if (node.visible !== true || node.disabled || attrs['aria-disabled'] === 'true' || attrs['aria-checked']
    || /^(?:input|textarea|select|option|label|button)$/i.test(node.tag)
    || /^(?:submit|reset|checkbox|radio|option|switch|textbox|button)$/i.test(role)) return
  const tab = role === 'tab' || /(?:^|\s)tab-item(?:\s|$)/.test(attrs.class || '')
  if (!tab && !/^(?:a|link|menuitem)$/i.test(role)) return
  // Assignment links often contain an inline submission status.
  const action = /提交|暂存|保存|交卷|删除|退出|登录|同意|勾选|播放|发布|上传|下载|报名|加入|退课|退选|确认|^(?:[A-Z][.、．:：]|[A-Z]$|save|submit|delete|login|logout|agree|play|download|upload)/i
  if ([label, attrs['aria-label'], attrs.title].some(value => value && action.test(value.replace(/\s/g, '').replace(/[已未]提交/g, '')))) return
  if (/submit|save|delete|remove|logout|signout|login|agree|answer|checkbox|radio|upload|download|enroll|play(?:er)?\b/i
    .test([attrs.id, attrs.class, attrs.name].join(' '))) return
  return tab ? 'tab' : 'link'
}

async function inspectTarget({ args, browserId, epoch }: Interaction): Promise<Target> {
  const host = String(args.host)
  const current = args.document as BrowserDocument
  const selector = String(args.selector || '')
  if (!current || !selector) return { label: '', hint: selector }
  const query = await callProtocol(browserId, 'website_document', {
    host,
    document: current,
    action: 'query',
    selector,
    attributes: ['aria-label', 'title', 'id', 'class', 'role', 'type', 'name', 'aria-checked', 'aria-disabled'],
    limit: 1,
    offset: Math.max(0, Number(args.nth || 1) - 1),
  }, epoch).catch(() => null)
  const node = query?.ok && Array.isArray(query.nodes) && query.nodes[0]
  if (!node) return { label: '', hint: selector }
  const attrs = node.attributes || {}
  const label = String(node.text || attrs['aria-label'] || attrs.title || '').trim()
  const role = String(attrs.role || attrs.type || node.tag || '')
  const navigation = navigationTarget(node, attrs, role, label)
  return {
    label, role, navigation, loading: Boolean(navigation && query.loading),
    login: node.visible === true && !node.disabled && !node.textTruncated && attrs['aria-disabled'] !== 'true'
      && /^(?:a|button|input)$/i.test(node.tag) && /^(?:a|button|link|submit)$/i.test(role)
      && /^(?:登录|登陆|signin|login)$/i.test(label.replace(/\s+/g, '')),
    hint: [selector, attrs.id, attrs.class, attrs.type, attrs.name, attrs['aria-label']].join(' '),
    identity: JSON.stringify([current, node.selector, node.index, node.visible, node.disabled, attrs['aria-checked'], attrs.href]),
  }
}

async function scopeIdentity({ browserId, args }: Interaction) {
  const host = String(args.host)
  const document = args.document as BrowserDocument
  const snapshot = await browserDocuments(browserId, host).catch(() => null)
  if (!document || !snapshot?.documents.some(row =>
    row.frameId === document.frameId && row.loaderId === document.loaderId && row.url === document.url
  )) return ''
  const { siteAccountOf } = await import('../siteAccounts')
  const choices = listCachedPageRefs(browserId).filter(row => row.checked != null).map(row => [row.id, row.checked])
  return JSON.stringify([snapshot.documents, siteAccountOf(host)?.updatedAt, choices])
}

// Newly rendered links can precede the page's DOMContentLoaded handlers.
// Poll only the original scoped element, never replay a dispatched click.
async function waitForNavigationTarget(input: Interaction, original: Target, wait: ReturnType<typeof packageWaitFor>) {
  const signal = wait ? AbortSignal.any([input.signal, wait.signal]) : input.signal
  const current = () => input.currentBrowser() === input.browserId && packageWaitFor(input.browserId) === wait
  const stale = JSON.stringify({ ok: false, reason: 'stale', dispatched: false, error: '导航控件已变化，请重新读取当前文档' })
  for (const delay of [100, 200, 400, 800, 1200, 1600, 2000]) {
    await waitForWebsitePage(input.browserId, signal, delay)
    signal.throwIfAborted()
    if (!current()) return stale
    const next = await inspectTarget(input)
    signal.throwIfAborted()
    if (!current() || next.identity !== original.identity || next.label !== original.label || next.role !== original.role
      || next.hint !== original.hint || next.navigation !== original.navigation || next.login !== original.login) return stale
    if (getAgentPolicy().permissionMode === 'strict') return refused('权限已变化，未执行导航')
    if (!next.loading) return next
  }
  return JSON.stringify({ ok: false, reason: 'loading', dispatched: false, error: '网页仍在初始化，尚未点击，请等待页面加载' })
}

export async function checkSubmission(input: Interaction, draftOnly = false): Promise<string | undefined> {
  const { args, url, sessionId, signal, browserId, currentBrowser } = input
  const wait = packageWaitFor(browserId)
  let target = await inspectTarget(input)
  signal.throwIfAborted()
  wait?.signal.throwIfAborted()
  const interact = args.effect === undefined || args.effect === 'interact'
  if (!draftOnly && args.action === 'click' && target.loading && interact) {
    const ready = await waitForNavigationTarget(input, target, wait)
    if (typeof ready === 'string') return ready
    target = ready
  }
  const policy = getAgentPolicy()
  if (!draftOnly && args.action === 'click' && !target.identity) {
    return JSON.stringify({ ok: false, reason: 'not_found', dispatched: false, error: '点击前未确认目标控件，请重新读取当前文档' })
  }
  const { agreement, submission, submissionEvidence } = controlEffects(target, url, args.effect)
  if (args.action === 'click' && (input.excluded?.(target.label) || (submission && input.excluded?.('提交')))) {
    return refused(EXCLUDED_CLICK_HINT)
  }
  if (draftOnly) {
    if (!target.identity) return refused('批量填写目标已变化，请重新读取页面')
    if (agreement || submission) return refused('请单独核对并执行提交或协议确认')
    return
  }
  if (!agreement && !submission && interact) {
    if (target.login) input.onLoginTarget?.()
    else if (target.navigation) input.onNavigationTarget?.(target.navigation)
  }
  if (!agreement && (!submission || policy.submit === 'allow')) return
  const grant = wait?.submissions
  const label = target.label.replace(/\s+/g, '')
  if (!agreement && grant && args.effect === 'submit' && sessionId === grant.sessionId &&
    args.host === grant.host && url.startsWith(`https://${grant.host}/`) && target.identity &&
    label && Array.isArray(grant.labels) && grant.labels.includes(label)) {
    const { siteAccountOf, siteAccountsReady, siteAccountsState } = await import('../siteAccounts')
    await siteAccountsReady
    const documents = await browserDocuments(browserId, grant.host)
    const top = documents.documents[0]
    const current = args.document as BrowserDocument
    const latestTarget = await inspectTarget(input)
    signal.throwIfAborted()
    wait.signal.throwIfAborted()
    if (!siteAccountsState.ready || (siteAccountOf(grant.host)?.updatedAt ?? null) !== grant.accountUpdatedAt ||
      JSON.stringify(latestTarget) !== JSON.stringify(target) || currentBrowser() !== browserId ||
      !top || top.url !== current.url || top.frameId !== current.frameId ||
      top.loaderId !== current.loaderId || getAgentPolicy().permissionMode === 'strict' || packageWaitFor(browserId) !== wait) {
      return refused('当前账号、页面或流程已变化，请核对后再提交')
    }
    return
  }
  if (agreement && (!target.label || /^(?:a|link)$/i.test(target.role || ''))) {
    return refused('请先读取网页上的协议控件')
  }
  const before = await scopeIdentity(input)
  if (!before || !target.identity) return refused('页面或待确认的控件已变化，请重新读取页面')
  const abort = new AbortController()
  const cancel = () => abort.abort()
  signal.throwIfAborted()
  wait?.signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  wait?.signal.addEventListener('abort', cancel, { once: true })
  wait?.pause()
  try {
    const approved = await requestAgentApproval({
      sessionId,
      kind: agreement ? 'agreement' : 'submit',
      submissionEvidence,
      websiteSubmission: submission && !agreement,
      signal: abort.signal,
      title: agreement ? '同意勾选登录协议？' : submissionTitle(target.label),
      detail: [websitePrimaryHost(url), target.label.slice(0, 100)].filter(Boolean).join(' · '),
    })
    if (!approved) return agreement
      ? JSON.stringify({ ok: false, denied: true, dispatched: false, reason: 'agreement_declined', error: '用户已取消登录' })
      : refused('用户拒绝了本次提交')
    if (
      before !== (await scopeIdentity(input)) ||
      JSON.stringify(target) !== JSON.stringify(await inspectTarget(input)) ||
      currentBrowser() !== browserId
    ) return refused('页面、账号或待确认的控件已变化，请重新读取页面')
    const latest = getAgentPolicy()
    if (latest.permissionMode === 'strict' || latest.submit !== policy.submit) {
      return refused('确认期间操作权限已变更，请重新核对')
    }
    abort.signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', cancel)
    wait?.signal.removeEventListener('abort', cancel)
    wait?.resume()
  }
}
