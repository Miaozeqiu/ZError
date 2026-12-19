import { websiteUrlInScope } from './websiteRuntime/protocol'

/** 仅给独立登录请求提供导航建议，不执行导航，不提前授予站点工具权限。 */
export function loginTarget<T extends { name: string; host: string }>(goal: string, sites: T[]) {
  if (goal.length > 160) return
  const match = goal.trim().match(/^(?:(?:请|帮我|帮忙|麻烦你|试着|尝试|先)\s*)*(?:登录|登陆|登一下)(?:一下|下)?\s*([^\s，,。；;！？?!]+?)\s*[。！!]?$/u)
  if (!match) return
  const hits = sites.filter(site => site.name === match[1] || site.host === match[1].toLowerCase())
  if (hits.length === 1) return hits[0]
}

export function loginEntryUrl(graph: string, host: string) {
  const data = JSON.parse(graph)
  const entry = data.nodes?.find((node: { id: string }) => node.id === 'login')?.entryUrl
  if (data.host !== host || typeof entry !== 'string' || entry.length > 512 || !websiteUrlInScope(entry, host)) return
  const url = new URL(entry)
  // Only static, same-site routes may be suggested. Never replay query tokens or redirects.
  if (url.search || url.hash || !/^\/[a-z0-9_./-]*$/i.test(url.pathname)) return
  return url.href
}
