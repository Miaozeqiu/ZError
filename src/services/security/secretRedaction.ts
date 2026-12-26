// Values discovered by the model live here only for synchronous UI redaction in
// this process. Durable storage and subsequent request redaction also run natively.
const known = new Map<string, string>()
let literalMatcher: RegExp | undefined
const tokenPattern = /\{\{secret:[^{}]+\}\}/g
export const UNBOUND_SITE_CREDENTIAL = '[已隐藏的网站凭据，请在目标网站的安全登录表单中重新填写]'
export const rememberRedaction = (value: string, reference: string) => {
  if (value && value !== reference && !/^\{\{secret:/.test(value)) {
    if (!known.has(value)) literalMatcher = undefined
    known.set(value, reference)
  }
}
export const redactText = (text: string, options?: { unboundSiteCredentials?: boolean }): string => {
  if (!known.size) return text
  if (!literalMatcher) {
    const entries = [...known].sort((a, b) => b[0].length - a[0].length)
    literalMatcher = new RegExp(entries.map(([value]) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  }
  const matcher = literalMatcher
  const replace = (part: string) => part.replace(matcher, (value, index: number) => {
    if (value.length <= 3 && (/[A-Za-z0-9_]/.test(part[index - 1] || '') || /[A-Za-z0-9_]/.test(part[index + value.length] || ''))) return value
    const reference = known.get(value)!
    // 新消息中的相同文本不代表用户授权使用原网站的凭据。
    return options?.unboundSiteCredentials && reference.startsWith('{{secret:site/') ? UNBOUND_SITE_CREDENTIAL : reference
  })
  let result = '', start = 0
  for (const match of text.matchAll(tokenPattern)) {
    result += replace(text.slice(start, match.index)) + match[0]; start = match.index! + match[0].length
  }
  return result + replace(text.slice(start))
}
export const redactObject = <T>(value: T): T => {
  if (typeof value === 'string') {
    // 只有 JSON 对象和数组需要递归解析，避免为每段普通消息和每个状态字段抛异常。
    if (/^\s*[\[{]/.test(value)) {
      try {
        const parsed = JSON.parse(value)
        return JSON.stringify(redactObject(parsed)) as T
      } catch { /* 不是有效 JSON，仍按普通文本脱敏 */ }
    }
    return redactText(value) as T
  }
  if (Array.isArray(value)) return value.map(redactObject) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, ['id', 'name', 'role', 'tool_call_id', 'source_message_id'].includes(key) ? item : redactObject(item)])) as T
  return value
}

// 仅供紧接着同步复制的存储快照使用。没有本地待替换值时无需逐个
// 解析历史工具的 JSON 字符串，原生存储始终执行自己的脱敏。
export const redactBeforeSnapshot = <T>(value: T): T => known.size ? redactObject(value) : value
