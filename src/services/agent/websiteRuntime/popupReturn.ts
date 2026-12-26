import { websitePrimaryHost } from '../websiteIdentity'

type Tabs = { browserId?: string; browserIds?: string[] }
// Only the popup actually selected after a site click has a known source.
// Do not persist URLs or infer an opener from the order of restored tabs.
const origins = new WeakMap<Tabs, { child: string; opener: string; url: string }>()

export function rememberSitePopup(session: Tabs, opener?: string, url?: string) {
  const child = session.browserId
  if (!child || !opener || !url || child === opener || !/^[a-zA-Z0-9_-]{1,128}$/.test(opener)) return
  origins.set(session, { child, opener, url })
}

export function sitePopupHint(session: Tabs | undefined, peek: (id: string) => string) {
  const origin = session && origins.get(session)
  if (!origin || session?.browserId !== origin.child || !session.browserIds?.includes(origin.opener)
    || !session.browserIds.includes(origin.child) || peek(origin.opener) !== origin.url) return ''
  const host = websitePrimaryHost(origin.url)
  if (!host || host !== websitePrimaryHost(peek(origin.child))) return ''
  return '【站点标签】当前页由另一个标签打开。只查原列表时，优先用 browser_select_tab(' +
    JSON.stringify({ browser_id:origin.opener }) + ') 返回来源标签，再调用站点工具重新核对。查当前详情时留在本页。'
}
