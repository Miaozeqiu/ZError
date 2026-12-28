import { websitePrimaryHost } from '../websiteIdentity'
import { cachedPageSnap, pageSnapAge } from '../../browser/engine/pageSnap'
import { popupDestinations } from '../../browser/engine/refs'

type Tabs = { browserId?: string; browserIds?: string[] }
// Only a selected native popup with a known opener has a return path.
// Do not persist URLs or infer an opener from the order of restored tabs.
const origins = new WeakMap<Tabs, { child: string; opener: string; url: string }>()

export function rememberSitePopup(session: Tabs, opener?: string, url?: string) {
  const child = session.browserId
  if (!child || !opener || !url || child === opener || !/^[a-zA-Z0-9_-]{1,128}$/.test(opener)) return
  origins.set(session, { child, opener, url })
}

// A changed tab is insufficient. Bind the exact link the user could see to
// the native popup event and to the selected child's actual destination.
export function capturePopupNavigation(session: Tabs | undefined, opener: string, ref: string, peek: (id: string) => string) {
  if (!session || session.browserId !== opener || pageSnapAge(opener) > 120_000) return
  const snap = cachedPageSnap(opener)
  const link = snap?.refs.find(item => item.id === ref)
  const destination = link && popupDestinations.get(link)
  if (!destination || !snap || snap.url !== peek(opener)) return
  try {
    const target = new URL(destination)
    if (!/^https?:$/.test(target.protocol) || target.username || target.password || new URL(snap.url).origin !== target.origin) return
  } catch { return }
  const previous = origins.get(session)
  return (child: string) => {
    const native = origins.get(session)
    return Boolean(native && native !== previous && native.opener === opener && native.child === child
      && native.url === snap.url && session.browserId === child && session.browserIds?.includes(opener)
      && session.browserIds.includes(child) && peek(opener) === snap.url && peek(child) === destination)
  }
}

export function sitePopupHint(session: Tabs | undefined, peek: (id: string) => string) {
  const origin = session && origins.get(session)
  if (!origin || session?.browserId !== origin.child || !session.browserIds?.includes(origin.opener)
    || !session.browserIds.includes(origin.child) || peek(origin.opener) !== origin.url) return ''
  const host = websitePrimaryHost(origin.url)
  if (!host || host !== websitePrimaryHost(peek(origin.child))) return ''
  return '【站点标签】当前是新标签，先在本页核对详情。如需原列表，用 browser_select_tab(' +
    JSON.stringify({ browser_id:origin.opener }) + ') 返回来源标签，先看 selectedPage，缺少内容再用站点工具或 browser_get_page。不要重开网址或沿用旧计数。'
}
