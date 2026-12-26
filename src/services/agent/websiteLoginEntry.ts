import { websiteUrlInScope } from './websiteRuntime/protocol'

/** 仅给独立登录请求提供导航建议，不执行导航，不提前授予站点工具权限。 */
export function loginTarget<T extends { name: string; host: string }>(goal: string, sites: T[]) {
  if (goal.length > 160) return
  const match = goal.trim().match(/^(?:(?:请|帮我|帮忙|麻烦你|试着|尝试|先)\s*)*(?:登录|登陆|登一下)(?:一下|下)?\s*([^\s，,。；;！？?!]+?)\s*[。！!]?$/u)
  if (!match) return
  const hits = sites.filter(site => site.name === match[1] || site.host === match[1].toLowerCase())
  if (hits.length === 1) return hits[0]
}

/** 只识别直接点名网站的浏览指令。提问、否定、明确地址和歧义目标仍走普通导航。 */
export function browseTarget<T extends { name: string }>(goal: string, sites: readonly T[]) {
  if (goal.length > 240 || /:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\b|[\r\n]/i.test(goal)) return
  // “别提交”“不要换账号”限制后续操作。仅匹配入口时忽略明确列出的限制，
  // 不修改提供给模型的原始目标。指向导航、登录或站点的否定仍不推荐入口。
  const original = goal.trim().toLowerCase()
  const tail = /[，,。；;！？?!]\s*(?:不用|不要|不必|无需|别|禁止)\s*(.+?)[。！!]?$/u.exec(original)
  const text = tail && tail[1].split(/\s*[或和、，,]\s*/u).every(action =>
    /^(?:答题|作答|填写|保存|提交|发布|修改|写入|(?:切换|换)(?:账号|帐号|账户))$/u.test(action))
    ? original.slice(0, tail.index) : original
  // “分别交了没、答案分别是什么”是在问各项结果，不能把其中的
  // “别”解释成禁止打开网站。仍用原文确认站点名、动作和其他限制。
  const intent = text.replace(/分别(?:\s*是什么)?/gu, '逐项')
  if (/怎么|如何|为什么|是什么|做什么的|介绍|教程|攻略|能否|是否支持|不用|不要|不必|无需|别|禁止|登录|登陆|退出|登出/.test(intent)) return
  const hits = sites.filter(site => site.name.trim().length >= 2 && text.includes(site.name.trim().toLowerCase()))
  if (hits.length !== 1) return
  const site = hits[0]
  const name = site.name.trim().toLowerCase()
  const offset = text.indexOf(name)
  if (/[a-z0-9]$/i.test(name) && /^[a-z0-9]/i.test(text.slice(offset + name.length))) return
  if (['不打开', '不访问', '不进入', '不前往'].some(verb => text.includes(verb + name))) return
  const request = (part: string) => part.trim().replace(/^(?:(?:请你?|帮我|帮忙|麻烦你?|给我|先)\s*)+/, '')
  const before = request(text.slice(0, offset))
  const after = request(text.slice(offset + name.length).replace(/^(?:上|里|中)?[，,：:\s]*/, ''))
  if (/^(?:打开|进入|访问|前往)(?:一下)?$/.test(before)) return site
  const action = /^(?:查看|看看|看一下|看下|查询|查一下|查下|核对|检查|列出|浏览|找一下)(?:一下)?/
  if ((before && action.exec(before)?.[0] === before && after) || (/^(?:在|去|到)?$/.test(before) && action.test(after))) return site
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
