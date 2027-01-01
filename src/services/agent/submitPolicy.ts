import { requestAgentApproval } from './agentApproval'
import { getAgentPolicy } from './agentPolicy'
import { submissionTitle } from './submissionTitle'
import { analyzeBrowserScript } from './core/scriptEffect'
import { browserDocuments, type BrowserDocument } from '../browser/documents'
import { callProtocol } from '../browser/protocol'
import { cssSelectorFromArgs, listCachedPageRefs, looksLikeCssSelector } from '../browser/engine/refs'
import { controlEffects, homeworkPage } from './submissionControls'
import { packageWaitFor } from './websiteRuntime/submissionWait'
import { websitePrimaryHost } from './websiteIdentity'
import { EXCLUDED_CLICK_HINT, excludedControls, type ClickExclusion } from './clickExclusion'

type Interaction = {
  excluded?: ClickExclusion
  name: string
  args: Record<string, unknown>
  browserId: string
  sessionId: string
  currentBrowser?: () => string
  signal?: AbortSignal
  url: string
}
type Target = {
  label: string
  hint?: string
  role?: string
  identity?: string
  checked?: boolean
}

const refused = (error: string) => JSON.stringify({ ok: false, denied: true, dispatched: false, error })
async function inspectTarget(input: Interaction): Promise<Target> {
  const { args, browserId, url, name } = input
  if (name === 'browser_press') return { label: String(args.key), role: 'button' }
  // 与实际点击工具的目标优先级相同。文字点击不接受其他定位字段覆盖。
  const refId = name === 'browser_click' || name === 'browser_set_checked' ? String(args.ref || '').trim() : ''
  const ref =
    refId && !looksLikeCssSelector(refId) ? listCachedPageRefs(browserId).find((row) => row.id === refId) : undefined
  if (ref) {
    return {
      label: ref.name, role: ref.role, hint: ref.locator.value, identity: JSON.stringify(ref.locator), checked: ref.checked,
    }
  }
  const selector = name === 'browser_click_text' ? '' : cssSelectorFromArgs(refId, String(args.selector || ''))
  if (!selector) {
    const label = String(args.text || '').trim()
    const matches = listCachedPageRefs(browserId).filter(
      (row) => !row.disabled && row.name.replace(/\s+/g, '') === label.replace(/\s+/g, ''),
    )
    const selected = matches.length === 1 ? matches[0] : undefined
    return {
      label,
      role: selected?.role,
      hint: selected?.locator.value,
      identity: JSON.stringify(matches.map((row) => row.locator)),
    }
  }
  const host = name === 'browser_package_act' ? String(args.host) : websitePrimaryHost(url)
  const document = name === 'browser_package_act' ? (args.document as BrowserDocument) : undefined
  const current = document || (!args.frame && (await browserDocuments(browserId, host).catch(() => null))?.documents[0])
  if (!current) return { label: '', hint: selector }
  const query = await callProtocol(browserId, 'website_document', {
    host,
    document: current,
    action: 'query',
    selector,
    attributes: ['aria-label', 'title', 'id', 'class', 'role', 'type', 'name', 'aria-checked'],
    limit: 1,
    offset: Math.max(0, Number(args.nth || 1) - 1),
  }).catch(() => null)
  const node = query?.ok && Array.isArray(query.nodes) && query.nodes[0]
  if (!node) return { label: '', hint: selector }
  const attrs = node.attributes || {}
  return {
    label: String(node.text || attrs['aria-label'] || attrs.title || '').trim(),
    role: String(attrs.role || attrs.type || node.tag || ''),
    hint: [selector, attrs.id, attrs.class, attrs.type, attrs.name, attrs['aria-label']].join(' '),
    identity: JSON.stringify([current, node.selector, node.index, node.visible, node.disabled, attrs['aria-checked']]),
  }
}

async function scopeIdentity(input: Interaction) {
  const { browserId, args, url } = input
  const host = input.name === 'browser_package_act' ? String(args.host) : websitePrimaryHost(url)
  const pages = await browserDocuments(browserId, host).catch(() => null)
  if (!pages?.documents.length) return ''
  const document = input.name === 'browser_package_act' ? (args.document as BrowserDocument) : undefined
  if (
    document &&
    !pages.documents.some(
      (row) => row.frameId === document.frameId && row.loaderId === document.loaderId && row.url === document.url,
    )
  )
    return ''
  if (!document && pages.documents[0].url !== url) return ''
  // 只在本次等候期间保留页面身份、账号版本和已观察到的选择状态，不记录凭据或表单值。
  const { siteAccountOf } = await import('./siteAccounts')
  const choices = listCachedPageRefs(browserId)
    .filter((row) => row.checked != null)
    .map((row) => [row.id, row.checked])
  return JSON.stringify([pages.documents, siteAccountOf(host)?.updatedAt, choices])
}

export async function checkSubmission(input: Interaction, draftOnly = false): Promise<string | undefined> {
  const { name, args, url, sessionId, signal, browserId, currentBrowser } = input
  const policy = getAgentPolicy()
  if (name === 'browser_eval') {
    const analysis = analyzeBrowserScript(String(args.script || ''))
    if (analysis.readOnly) return
    if (input.excluded && (input.excluded('') || excludedControls(input.excluded, listCachedPageRefs(browserId)).blocked)) {
      return refused(EXCLUDED_CLICK_HINT)
    }
    if (
      (policy.submit !== 'allow' || policy.permissionMode === 'strict') &&
      (homeworkPage(url) || analysis.issue === 'activation')
    ) {
      return refused('涉及网页提交的脚本无法核对目标。请使用可确认的点击工具。')
    }
    return
  }
  const click =
    name === 'browser_click' || name === 'browser_click_text' || (name === 'browser_package_act' && args.action === 'click')
  const check = name === 'browser_set_checked' && args.checked === true
  const press = name === 'browser_press' && ['Enter', 'Space'].includes(String(args.key))
  if (!click && !press && !check) return
  const wait = packageWaitFor(browserId)
  const target = await inspectTarget(input)
  wait?.signal.throwIfAborted()
  if ((click || check) && args.effect === 'accept_terms' &&
      /^(?:下次自动登录|自动登录|记住密码|记住我|保持登录(?:状态)?|remember me|stay signed in|keep me signed in)$/i.test(target.label.trim())) {
    return JSON.stringify({ ok: false, dispatched: false, reason: 'invalid',
      error: '这是可选登录偏好，不是协议。不要替用户开启。若页面只有协议文字和链接，请直接填写账号密码并登录。' })
  }
  const { agreement: acceptsTerms, submission, submissionEvidence } = controlEffects(target, url, args.effect)
  const agreement = (click || check) && acceptsTerms
  const excluded = input.excluded
  if (excluded && (excluded(target.label) || (submission && excluded('提交'))
    || ((press || !target.label) && excludedControls(excluded, listCachedPageRefs(browserId)).only))) {
    return refused(EXCLUDED_CLICK_HINT)
  }
  if (draftOnly) {
    if (!target.identity) return refused('批量填写目标已变化，请重新读取页面')
    if (agreement || submission) return refused('请单独核对并执行提交或协议确认')
    return
  }
  if (agreement) {
    if (!target.identity || !target.label || /^(?:a|link)$/i.test(target.role || '')) {
      return refused('请先读取页面并用协议控件的 ref 打开确认选项')
    }
  } else {
    if (check || (policy.submit === 'allow' && policy.permissionMode !== 'strict')) return
    if (!submission) return
    if (policy.permissionMode === 'strict') return refused('严格模式禁止本次提交操作')
  }
  if (!signal || !sessionId) return refused('此操作需要在对话中确认')
  const before = await scopeIdentity(input)
  if (agreement && !before) return refused('协议页面已变化，请刷新页面快照')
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
      signal: abort.signal,
      title: agreement ? '同意勾选登录协议？' : submissionTitle(target.label),
      detail: agreement ? [websitePrimaryHost(url), target.label.replace(/\s+/g, ' ').slice(0, 180)].join(' · ') : [
        websitePrimaryHost(url),
        target.label.slice(0, 80) || '未能判明的按钮',
        '仅允许本次操作，提交后可能无法修改。',
      ].join(' · '),
    })
    if (!approved) return agreement
      ? JSON.stringify({ ok: false, denied: true, dispatched: false, reason: 'agreement_declined', error: '用户已取消登录' })
      : refused('用户拒绝了本次提交')
    if (
      !before ||
      before !== (await scopeIdentity(input)) ||
      JSON.stringify(target) !== JSON.stringify(await inspectTarget(input)) ||
      (currentBrowser && currentBrowser() !== browserId)
    ) {
      return refused('页面、账号或待确认的控件已变化，请重新读取页面')
    }
    const latest = getAgentPolicy()
    if (agreement ? latest.permissionMode !== policy.permissionMode : latest.permissionMode === 'strict' || latest.submit !== policy.submit)
      return refused('确认期间操作权限已变更，请重新核对')
    abort.signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', cancel)
    wait?.signal.removeEventListener('abort', cancel)
    wait?.resume()
  }
}
