import { websiteUrlInScope } from './websiteRuntime/protocol'

// A mention picks a directory record, never an action. Questions, restrictions
// and commands see identical metadata. Explicit URLs retain their own target.
export function mentionedWebsite<T extends { name: string; host: string }>(text: string, sites: readonly T[]) {
  if (!text || text.length > 2048 || text.includes('://') || /(?:[a-z0-9-]+\.)+[a-z]{2,}\//i.test(text)) return
  const haystack = text.toLowerCase()
  function contains(alias: string) {
    const key = alias.trim().toLowerCase()
    if (key.length < 2) return false
    for (let i = haystack.indexOf(key); i !== -1; i = haystack.indexOf(key, i + key.length)) {
      // A Latin alias cannot be part of a longer product name, email or URL.
      if (/^[a-z0-9]/.test(key) && /[a-z0-9_@./-]/.test(haystack[i - 1] || '')) continue
      if (/[a-z0-9]$/.test(key) && /^[a-z0-9_@/-]|^\.[a-z0-9]/.test(haystack.slice(i + key.length))) continue
      return true
    }
    return false
  }
  const hits = sites.filter(site => contains(site.name) || contains(site.host))
  if (hits.length === 1) return hits[0]
}

function staticEntryUrl(entry: unknown, host: string) {
  if (typeof entry !== 'string' || entry.length > 512 || !websiteUrlInScope(entry, host)) return
  const url = new URL(entry)
  // Only static, same-site routes may be suggested. Never replay query tokens or redirects.
  if (url.search || url.hash || !/^\/[a-z0-9_./-]*$/i.test(url.pathname)) return
  return url.href
}

export function loginEntryUrl(graph: string, host: string) {
  const data = JSON.parse(graph)
  if (data.host !== host) return
  return staticEntryUrl(data.nodes?.find((node: { id: string }) => node.id === 'login')?.entryUrl, host)
}

/** 仅采纳图谱显式声明的唯一普通入口，不根据域名、URL 匹配规则或登录节点猜地址。 */
export function browseEntryUrl(graph: string, host: string) {
  const data = JSON.parse(graph)
  if (data.host !== host || !Array.isArray(data.nodes)) return
  const entries = data.nodes.filter((node: { id: string; entryUrl?: string }) => node.id !== 'login' && node.entryUrl)
  if (entries.length !== 1) return
  const [entry] = entries
  const url = staticEntryUrl(entry.entryUrl, host)
  if (!url || /登录|登陆|退出|注销|(?:^|[\s./_-])(?:log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out|sso|auth|passport)\b/i.test([entry.id, entry.title, url].join(' '))) return
  return url
}
