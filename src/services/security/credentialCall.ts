import { isSecretReference, siteSecretSlot } from './secretReference'
import { unsavedCredentialMask } from './secretRedaction'

export const REGISTER_CREDENTIALS = 'protect_credentials'
export const registrationFailure = '凭据未能安全登记，已停止本批操作。请在网站登录表单或设置中填写，勿在聊天中重发明文。'

// Only the current parent turn owns this object. Never put arguments in
// events, errors, persisted steps or a global list of unregistered secrets.
export class PendingCredentials {
  #values = new Set<string>()

  stage(raw: string) {
    try {
      const fields = JSON.parse(raw)
      for (const key of ['account', 'password', 'api_key']) {
        if (typeof fields?.[key] === 'string' && fields[key]) this.#values.add(fields[key])
      }
    } catch { /* Incomplete JSON cannot establish a field value. */ }
  }

  clear() { this.#values.clear() }

  takeMask(source: string) {
    const mask = unsavedCredentialMask(this.#values, source)
    this.clear()
    return mask
  }
}

// Only the local registration handler needs the arguments. Steps, hooks and
// replay should not rely on a future successful write to retroactively mask them.
export function visibleToolCall<T extends { name: string; arguments: string }>(call: T): T {
  return call.name === REGISTER_CREDENTIALS ? { ...call, arguments: '{}' } : call
}

// A successful transport or a generic "ok" is not a credential receipt.
export function registeredFields(args: Record<string, unknown>, references: unknown, site?: string): boolean {
  if (!references || typeof references !== 'object' || Array.isArray(references)) return false
  const refs = references as Record<string, unknown>
  const fields = ['account', 'password', 'api_key'].filter(key => Object.hasOwn(args, key))
  if (!fields.length || fields.length !== Object.keys(refs).length) return false
  return fields.every(field => {
    if (typeof args[field] !== 'string' || !args[field]) return false
    const ref = refs[field]
    if (field === 'api_key') {
      return fields.length === 1 && isSecretReference(ref)
        && (ref.startsWith('{{secret:search/') || (ref.startsWith('{{secret:model/') && ref.endsWith('/apiKey}}')))
    }
    const slot = siteSecretSlot(ref)
    if (!slot || slot.field !== field) return false
    site ??= slot.site
    return site === slot.site
  })
}

export function registrationSucceeded(call: { arguments: string }, result: string): boolean {
  try {
    const receipt = JSON.parse(result)
    return receipt?.ok === true && !receipt.error && !receipt.denied
      && registeredFields(JSON.parse(call.arguments), receipt.references)
  } catch { return false }
}
