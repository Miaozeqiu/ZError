import { resolveResource } from '@tauri-apps/api/path'
import { browserHomeUrl, closeBrowserView, navigateBrowserView, openBrowserView } from '../../browser/appBrowser'
import { browserAutomationEpoch, registerBrowserControl, withBrowserAutomation } from '../../browser/control'
import { evalBrowserViewMain } from '../../browser/eval'
import { invalidatePageSnap } from '../../browser/engine/pageSnap'
import { rememberPageRefs } from '../../browser/engine/refs'
import { videoWatchFor } from '../../platform/panelAccess'

type Context = {
  browserId: string
  sessionId: string
  loop?: { url: string }
  role?: string
  args: Record<string, unknown>
  wait: (ms: number) => Promise<void>
  onNavigation?: () => void
}
type Reply = { ok: boolean; reason?: string; error?: string }
let pending = Promise.resolve()
// Commands are serialized. Reuse the registration for each source tab
// without keeping a WebView alive between calls.
const readerPrefix = 'home-list-' + crypto.randomUUID() + '-'

async function homeUrls() {
  if (import.meta.env.DEV) return [browserHomeUrl(), 'http://localhost:1420/browser-home.html']
  const urls = [browserHomeUrl(), 'tauri://localhost/browser-home.html',
    'https://tauri.localhost/browser-home.html', 'http://tauri.localhost/browser-home.html']
  const resource = await resolveResource('browser-home.html').catch(() => '')
  if (resource.startsWith('/')) {
    urls.push(new URL('file://' + resource.split('/').map(encodeURIComponent).join('/')).href)
  }
  return urls
}

export function handleBrowserHomeShortcuts(context: Context) {
  const result = pending.then(() => manageShortcuts(context))
  pending = result.then(() => undefined, () => undefined)
  return result
}

const unavailable = (error: unknown) => {
  if (String(error).includes('BROWSER_USER_CONTROL') || (error instanceof Error && error.name === 'AbortError')) throw error
  return null
}

// Never send a list request through the user's current document if it is
// not the trusted launcher. The hidden view shares storage and control, but
// never enters the tab list or changes the selected tab.
async function readInBackground({ browserId, sessionId, wait }: Context, read: (id: string) => Promise<string>) {
  const id = readerPrefix + browserId
  const epoch = browserAutomationEpoch(browserId)
  await wait(0)
  try {
    await registerBrowserControl(id, sessionId)
    await wait(0)
    await openBrowserView(id, browserHomeUrl(), { x: 0, y: 0, width: 960, height: 540 }, true)
    return await (epoch == null ? read(id) : withBrowserAutomation(id, epoch, () => read(id)))
  } finally {
    await closeBrowserView(id)
  }
}

async function manageShortcuts(context: Context): Promise<string> {
  const { browserId, role, args, wait, onNavigation, loop } = context
  const fail = (reason: string, error: string, clickDispatched = false) => JSON.stringify({ ok: false, reason, error, clickDispatched })
  if (role === 'explore' || typeof args.action !== 'string' || !['list', 'add', 'update', 'remove'].includes(args.action)) {
    return fail('invalid', '无效的导航快捷入口操作。')
  }
  const urls = await homeUrls()
  const script = (command?: Record<string, unknown>) => `(function(){
    const href = location.href.split(/[?#]/, 1)[0];
    if (!${JSON.stringify(urls)}.includes(href)) return { ok: false, reason: 'wrong_page' };
    if (typeof window.__zerrorHomeShortcuts !== 'function') return { ok: false, reason: 'loading' };
    return ${command ? `window.__zerrorHomeShortcuts(${JSON.stringify(command)})` : '{ ok: true }'};
  })()`
  const inspect = async (id: string): Promise<Reply | null> => {
    await wait(0)
    return evalBrowserViewMain(id, script()).catch(unavailable)
  }
  const list = args.action === 'list'
  const execute = async (id: string, reply: Reply | null = null) => {
    for (let attempt = 0; !reply?.ok && attempt < 15; attempt++) {
      if (attempt) await wait(150)
      reply = await inspect(id)
    }
    if (!reply?.ok) return fail('not_found', '导航首页暂未加载，请先打开 ZError 的导航页。')
    await wait(0)
    const result: Reply | null = await evalBrowserViewMain(id, script(list ? { action: 'list' } : args)).catch(unavailable)
    if (result?.reason === 'wrong_page' || result?.reason === 'loading') return fail('stale', '当前页面已变化，请重新打开导航首页。')
    if (list && result?.ok) return JSON.stringify({ ...result, pagePreserved: true })
    if (result?.ok) {
      invalidatePageSnap(id)
      rememberPageRefs(id, [])
    }
    if (result) return JSON.stringify(result)
    return fail('verification_required', '导航页未返回操作结果，请先查看当前入口列表。', !list)
  }
  const reply = loop?.url && !urls.includes(loop.url.split(/[?#]/, 1)[0]) ? null : await inspect(browserId)
  if (reply?.reason === 'wrong_page' || !reply) {
    if (list) {
      return await readInBackground(context, execute).catch(unavailable)
        ?? fail('stale', '未能在后台读取快捷入口，已保留当前页面。')
    }
    const watch = videoWatchFor(browserId)
    if (watch && !['done', 'lost'].includes(watch.status)) return fail('invalid', '当前标签有视频监控。请在其他标签打开导航页后再编辑。')
    await wait(0)
    try { await navigateBrowserView(browserId, 'zerror://home') } catch (error) {
      if (String(error).includes('BROWSER_USER_CONTROL')) throw error
      return fail('stale', '未能打开 ZError 的导航首页。')
    }
    onNavigation?.()
  }
  return execute(browserId, reply)
}
