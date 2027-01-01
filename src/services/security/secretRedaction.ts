import { isSecretReference, SECRET_PREFIX, secretReferenceEnd, siteSecretSlot } from './secretReference'

export const UNBOUND_SITE_CREDENTIAL = '[已隐藏的网站凭据，请在目标网站的安全登录表单中重新填写]'
export const UNSAVED_CREDENTIAL = '[凭据未保存，原文已隐藏]'
export const hasHiddenCredential = (text: string) => text.includes(UNBOUND_SITE_CREDENTIAL) || text.includes(UNSAVED_CREDENTIAL)

function noticeEnd(text: string, offset: number) {
  if (text[offset] !== '[') return -1
  if (text.startsWith(UNBOUND_SITE_CREDENTIAL, offset)) return offset + UNBOUND_SITE_CREDENTIAL.length
  if (text.startsWith(UNSAVED_CREDENTIAL, offset)) return offset + UNSAVED_CREDENTIAL.length
  return -1
}

// A substring of a vault handle or a privacy notice is never user-supplied
// credential text. Match inside a single literal span, not across a marker.
export function containsCredentialLiteral(text: string, value: string) {
  if (!value || value.includes(SECRET_PREFIX) || hasHiddenCredential(value)) return false
  let start = 0
  for (let i = 0; i < text.length;) {
    let end: number
    if (text.startsWith(SECRET_PREFIX, i)) {
      end = secretReferenceEnd(text, i)
      if (end < 0) return text.slice(start, i).includes(value)
    } else end = noticeEnd(text, i)
    if (end < 0) { i++; continue }
    if (text.slice(start, i).includes(value)) return true
    start = i = end
  }
  return text.slice(start).includes(value)
}

type RedactionOptions = { unboundSiteCredentials?: boolean }
type Literal = { value: string; reference: string; site: boolean; shortId: boolean }
const identifier = (ch?: string) => !!ch && (ch === '_' || (ch >= '0' && ch <= '9')
  || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'))

// Synchronous masking is needed only while a model turn can still stream
// unredacted material. The vault handles later messages and stored snapshots.
type ActiveLiteral = Literal & { owners: Set<AbortSignal> }
const known = new Map<string, ActiveLiteral[]>()
const released = new WeakSet<AbortSignal>()

export const releaseTurnRedactions = (owner: AbortSignal) => {
  released.add(owner)
  for (const [key, bucket] of known) {
    for (let i = bucket.length - 1; i >= 0; i--) {
      const owners = bucket[i].owners
      if (owners.delete(owner) && !owners.size) bucket.splice(i, 1)
    }
    if (!bucket.length) known.delete(key)
  }
}

export const rememberRedaction = (value: string, reference: string, owner: AbortSignal) => {
  if (owner.aborted || released.has(owner)) return
  if (!value || !isSecretReference(reference) || secretReferenceEnd(value, 0) === value.length || value === UNBOUND_SITE_CREDENTIAL) return
  const bucket = known.get(value[0]) || []
  const previous = bucket.find(item => item.value === value)
  const site = !!siteSecretSlot(reference)
  if (previous) {
    previous.owners.add(owner)
    if (previous.reference !== reference && (previous.site || site)) {
      previous.site = true
      previous.reference = UNBOUND_SITE_CREDENTIAL
    } else previous.reference = reference
    return
  }
  bucket.push({ value, reference, site, owners: new Set([owner]), shortId: value.length <= 3 && [...value].every(identifier) })
  bucket.sort((a, b) => b.value.length - a.value.length)
  known.set(value[0], bucket)
}

export const redactText = (text: string, options?: RedactionOptions) => maskLiterals(text, known, options)

// A failed write must not insert a fake handle into the vault or change
// unrelated chats. The caller discards this filter after the affected turn.
export function unsavedCredentialMask(values: Iterable<string>, source: string) {
  const buckets = new Map<string, Literal[]>()
  for (const value of values) {
    if (!containsCredentialLiteral(source, value)) continue
    const bucket = buckets.get(value[0]) || []
    bucket.push({ value, site: false, shortId: false, reference: UNSAVED_CREDENTIAL })
    buckets.set(value[0], bucket)
  }
  if (!buckets.size) return
  for (const bucket of buckets.values()) bucket.sort((a, b) => b.value.length - a.value.length)
  return (text: string) => maskLiterals(text, buckets)
}

function maskLiterals(text: string, buckets: Map<string, Literal[]>, options?: RedactionOptions) {
  if (!buckets.size) return text
  let result = '', start = 0
  for (let i = 0; i < text.length;) {
    const match = buckets.get(text[i])?.find(item => text.startsWith(item.value, i))
    if (text[i] === '{') {
      const end = secretReferenceEnd(text, i)
      if (end > i && (!match || end >= i + match.value.length)) { i = end; continue }
    }
    const notice = noticeEnd(text, i)
    if (notice > i && (!match || notice >= i + match.value.length)) {
      i = notice
      continue
    }
    if (!match) { i++; continue }
    const end = i + match.value.length
    if (!match.shortId || (!identifier(text[i - 1]) && !identifier(text[end]))) {
      result += text.slice(start, i) + (options?.unboundSiteCredentials && match.site
        ? UNBOUND_SITE_CREDENTIAL : match.reference)
      start = end
    }
    i = end
  }
  return start ? result + text.slice(start) : text
}

export const redactObject = <T>(value: T, options?: RedactionOptions): T => {
  if (!known.size) return value
  if (typeof value === 'string') {
    const first = value.trimStart()[0]
    if (first === '[' || first === '{') {
      // A password may itself be a valid JSON object or array.
      if (known.get(value[0])?.some(item => item.value === value)) return redactText(value, options) as T
      try {
        const parsed = JSON.parse(value)
        return JSON.stringify(redactObject(parsed, options)) as T
      } catch { /* 不是有效 JSON，仍按普通文本脱敏 */ }
    }
    return redactText(value, options) as T
  }
  if (Array.isArray(value)) return value.map(item => redactObject(item, options)) as T
  if (value && typeof value === 'object') {
    const tool = 'arguments' in value || 'tool_call_id' in value || ('kind' in value && value.kind === 'tool')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      ['id', 'role', 'tool_call_id', 'source_message_id'].includes(key) || (key === 'name' && tool)
        ? item : redactObject(item, options)])) as T
  }
  return value
}

// 仅供紧接着同步复制的存储快照使用。没有本地待替换值时无需逐个
// 解析历史工具的 JSON 字符串，原生存储始终执行自己的脱敏。
export const redactBeforeSnapshot = <T>(value: T): T => known.size ? redactObject(value) : value
