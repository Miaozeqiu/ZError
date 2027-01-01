import { invoke } from '@tauri-apps/api/core'
import type { ChatToolHandler } from './toolContext'
import { liveSession, sessions, persistSoon } from './chatStore'
import { containsCredentialLiteral, hasHiddenCredential, redactObject, rememberRedaction } from '../security/secretRedaction'
import { isNativeSecureStore, redactNative, readSecureDocument } from '../security/secureStore'
import { isSecretReference, secureLoginOrigin } from '../security/secretReference'
import { usesSharedDeepSeekKey } from '../model/configKeyPolicy'
import { SEARCH_PROVIDERS } from '../searchProviders'
import { registeredFields, registrationFailure } from '../security/credentialCall'
import { refreshSiteAccounts } from './siteAccounts'
import { loadWebsiteIdentities, websiteAccountId } from './websiteIdentity'
import { restoreChatTitle } from './chatTitle'

// Resolve the requested slot here. A question about API keys should never
// put an inventory of the user's configured providers into the model prompt.
async function apiKeyTarget(requested: unknown) {
  if (typeof requested !== 'string' || !requested.trim()) return
  const id = requested.trim()
  if (id.startsWith('search/')) {
    const search = SEARCH_PROVIDERS.find(item => 'search/' + item.id === id)
    if (search) return { provider: id, reference: `{{secret:search/${search.key}}}` }
    return
  }
  const { modelConfigManager } = await import('../model/config')
  await modelConfigManager.ready
  const matches = modelConfigManager.getSettings().platforms.filter(platform =>
    platform.id === id || [platform.name, platform.displayName].some(name => name?.trim().toLowerCase() === id.toLowerCase()))
  if (matches.length !== 1) return
  const platform = matches[0]
  if (!platform.id || platform.id.startsWith('search/')) return
  const reference = usesSharedDeepSeekKey(platform)
    ? '{{secret:search/deepseekApiKey}}' : `{{secret:model/${platform.id}/apiKey}}`
  if (isSecretReference(reference)) return { provider: platform.id, reference }
}

export const protectCredentials: ChatToolHandler = async ({ args, ctx }) => {
  if (!isNativeSecureStore()) return JSON.stringify({ ok: false, error: '凭据登记需要桌面应用的系统安全存储；尚未保存。' })
  ctx.abort.throwIfAborted()
  const messages = liveSession(ctx.sessionId)?.messages
  const current = messages?.at(-1)
  const source = messages?.at(-2)
  if (ctx.parentSessionId || ctx.jobId || (ctx.role && ctx.role !== 'parent')
    || current?.role !== 'assistant' || current.id !== ctx.assistantId || current.kind
    || source?.role !== 'user' || source.kind || (args.source_message_id !== undefined && args.source_message_id !== source.id)) {
    return JSON.stringify({ ok: false, error: '仅可登记本轮用户在正文中直接给出的凭据。请使用网站安全登录表单。' })
  }
  const fields: Record<string,string> = {}
  for (const field of ['account', 'password', 'api_key']) {
    if (args[field] === undefined) continue
    if (typeof args[field] === 'string' && hasHiddenCredential(args[field])) {
      return JSON.stringify({ ok: false, error: '凭据已隐藏，不能把占位提示当作账号或密码。请在目标登录页调用 browser_request_credentials(replace_rejected=true) 重新填写。' })
    }
    if (typeof args[field] !== 'string' || !containsCredentialLiteral(source.content, args[field])) {
      return JSON.stringify({ ok: false, error: '凭据必须精确出现在指定用户消息中，且不能是已有变量。请核对原文。' })
    }
    fields[field] = args[field]
  }
  if (!Object.keys(fields).length) return JSON.stringify({ ok: false, error: '没有可登记的凭据。' })
  let references: Record<string,string> = {}
  let pending = false
  let siteMismatch = false
  let registeredSite: string | undefined
  if (fields.api_key && (fields.account || fields.password)) return JSON.stringify({ ok: false, error: '网站账号与 API Key 请分别登记。' })
  if (fields.api_key) {
    const target = await apiKeyTarget(args.provider_id)
    if (!target) return JSON.stringify({ ok: false, error: registrationFailure })
    ctx.abort.throwIfAborted()
    const result = await invoke<{ references: Record<string,string> }>('secure_register_api', { provider: target.provider, value: fields.api_key })
    if (result.references?.api_key !== target.reference) return JSON.stringify({ ok: false, error: registrationFailure })
    references = result.references
  } else {
    let site = `pending-${ctx.sessionId}`
    const browserId = ctx.browserId?.()
    if (args.site) {
      await loadWebsiteIdentities()
      site = websiteAccountId(String(args.site))
      const { getBrowserState } = await import('../browser/appBrowser')
      const page = browserId ? await getBrowserState(browserId).catch(() => null) : null
      const origin = secureLoginOrigin(page?.url)
      // A missing, insecure or changed page cannot authorize a guessed target.
      siteMismatch = !origin || websiteAccountId(origin) !== site || ctx.browserId?.() !== browserId
      if (siteMismatch) site = `pending-${ctx.sessionId}`
    }
    ctx.abort.throwIfAborted()
    const result = await invoke<{ references: Record<string,string>; pending?: boolean; site?: string }>('secure_register', { site, fields })
    references = result.references
    pending = result.pending === true || !args.site || siteMismatch
    registeredSite = pending ? result.site ?? site : site
    if (pending && !registeredSite.startsWith('pending-')) return JSON.stringify({ ok: false, error: registrationFailure })
  }
  if (!registeredFields(fields, references, registeredSite)) return JSON.stringify({ ok: false, error: registrationFailure })
  for (const [field, value] of Object.entries(fields)) rememberRedaction(value, references[field], ctx.abort)
  // Includes historical messages, in-flight tool steps, titles, summaries and children.
  // Preserve object identity so an active stream cannot write into detached sessions.
  for (const current of sessions.value) {
    const safe = await redactNative(redactObject(JSON.parse(JSON.stringify(current))))
    Object.assign(current, safe)
    // Local titles are clipped; a prefix of a long secret is not a literal
    // match. Derive the title again from the masked message.
    if (current.id === ctx.sessionId && current.titleSource === 'local') restoreChatTitle(current)
  }
  await refreshSiteAccounts()
  if (fields.api_key) {
    const [{ modelConfigManager }, { settingsManager }] = await Promise.all([import('../model/config'), import('../app/settings')])
    const config = await readSecureDocument<any>('model_settings')
    if (typeof config?.deepseekApiKey === 'string') modelConfigManager.setDeepSeekApiKey(config.deepseekApiKey)
    for (const row of config?.platforms || []) {
      const platform = modelConfigManager.getSettings().platforms.find(item => item.id === row.id)
      if (platform && !usesSharedDeepSeekKey(platform) && platform.apiKey !== row.apiKey) {
        modelConfigManager.updatePlatform(platform.id, { apiKey: row.apiKey })
      }
    }
    const settings = await readSecureDocument<any>('app_settings')
    if (settings?.search) Object.assign(settingsManager.getSettings().search, settings.search)
  }
  // A new registration may identify secrets in older experience files as well.
  let cleanupPending = false
  try { await invoke('secure_cleanup_legacy') } catch { cleanupPending = true }
  persistSoon(true)
  return JSON.stringify({ ok: true, references, pending, history_replaced: true, cleanup_pending: cleanupPending,
    hint: siteMismatch ? '所选网站与当前登录页不一致，已加密暂存，未修改所选网站的凭据。请核对目标网站，再调用 browser_request_credentials 显示该站安全表单。'
      : !pending ? '之后只使用这些变量；browser_type 使用 secret_ref。' : '已加密暂存。需要用户在网站设置中关联所属网站后才能填写。' })
}
