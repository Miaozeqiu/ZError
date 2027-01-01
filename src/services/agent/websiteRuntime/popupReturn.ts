import { websitePrimaryHost } from '../websiteIdentity'
import { cachedPageSnap } from '../../browser/engine/pageSnap'
import { freshObservation } from '../core/run'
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
  if (!session || session.browserId !== opener) return
  const snap = cachedPageSnap(opener)
  if (!snap || !freshObservation(snap.at) || snap.url !== peek(opener)) return
  const link = snap.refs.find(item => item.id === ref)
  const destination = link && popupDestinations.get(link)
  if (!destination) return
  try {
    const target = new URL(destination)
    if (!/^https?:$/.test(target.protocol) || target.username || target.password || new URL(snap.url).origin !== target.origin) return
  } catch { return }
  const previous = origins.get(session)
  return (child: string) => {
    const native = origins.get(session)
    return Boolean(freshObservation(snap.at) && native && native !== previous && native.opener === opener && native.child === child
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
  return '【站点标签】当前是详情页。查看列表中另一项时，先用 browser_select_tab(' +
    JSON.stringify({ browser_id:origin.opener }) + ') 返回来源标签。已有条目标识时由站点工具核对后打开，缺少内容再读页。不要重新导航或沿用旧计数。'
}
