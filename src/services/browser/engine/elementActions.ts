import fixedNodeAction from '../../../../src-tauri/src/browser_element_action.js?raw'
import { browserCapabilities } from '../capabilities'
import { asObject, evalBrowserView } from '../eval'
import { callProtocol } from '../protocol'
import { findPinnedNode } from './act'
import { buildLocatedActionScript } from './locate'
import { locatorScriptArg, normalizeLocator, type BrowserLocator } from './types'

export async function runElementAction(
  id: string, action: 'select' | 'scroll' | 'drag', params: Record<string, unknown>, locator?: BrowserLocator, other?: BrowserLocator,
) {
  const call = `(${fixedNodeAction}).call`
  const input = `${JSON.stringify(action)},${JSON.stringify(params)}`
  if (!locator && action === 'scroll') {
    return asObject(await evalBrowserView(id, `(${call}(document.scrollingElement,${input}))`))
  }
  if (!locator) return { ok: false, reason: 'invalid', error: '缺少目标元素' }
  const caps = await browserCapabilities()
  if (caps.cdpInput) {
    return callProtocol(id, 'native_input', { op: 'element_action', action, params, locators: [normalizeLocator(locator)],
      ...(other ? { other: normalizeLocator(other) } : {}) })
  }
  if (caps.pageScriptActions) {
    const prepare = other ? `var targetLoc = ${JSON.stringify(locatorScriptArg(other))};
      var target = __zePick(__zeCollect(targetLoc), targetLoc).el;` : 'var target = null;'
    if (caps.nativeGtkInput && action === 'drag' && params.mode === 'pointer') {
      const points = asObject(await evalBrowserView(id, buildLocatedActionScript(locator, `${prepare}
        if (!target || el === target || el.ownerDocument !== target.ownerDocument) return __zeFail('invalid');
        var from = __zeReady(el, loc), to = __zeReady(target, targetLoc);
        if (!from.ok || !to.ok || from.space !== 'page' || to.space !== 'page') return __zeFail('covered');
        return {ok:true, x:from.x, y:from.y, to:{x:to.x,y:to.y}};
      `)))
      return points.ok ? callProtocol(id, 'linux_pointer', { ...points, op: 'drag' }) : points
    }
    return asObject(await evalBrowserView(id, buildLocatedActionScript(locator, `${prepare}
      return ${call}(el,${input},target);`)))
  }
  const pinned = await findPinnedNode(id, locator)
  if (pinned.error) return pinned.error
  const destination = other ? await findPinnedNode(id, other) : undefined
  if (destination?.error) return destination.error
  return callProtocol(id, 'element_action', { action, params, node: pinned.node, other: destination?.node })
}

export async function runFileUpload(id: string, locator: BrowserLocator, signal?: AbortSignal) {
  const caps = await browserCapabilities()
  const token = crypto.randomUUID()
  const target = normalizeLocator(locator)
  let run: (action: 'file_probe' | 'file_upload', params: Record<string, unknown>) => Promise<Record<string, unknown>>
  if (caps.cdpInput) {
    run = (action, params) => callProtocol(id, 'native_input', { op: 'element_action', action, params, locators: [target] })
  } else if (caps.nativeGtkInput) {
    run = (action, params) => callProtocol(id, 'linux_file', { action, params, locator: target })
  } else if (!caps.pageScriptActions) {
    const pinned = await callProtocol(id, 'file_target', { locator: target })
    if (pinned.ok !== true || !pinned.node) return pinned
    run = (action, params) => callProtocol(id, 'element_action', { action, params, node: pinned.node })
  } else {
    return { ok: false, reason: 'invalid', error: '当前浏览器引擎尚未接入网页文件上传' }
  }
  const probed = await run('file_probe', { token })
  if (probed.ok !== true) return probed
  let origin: URL | undefined
  try { origin = new URL(String(probed.origin || '')) } catch { /* 没有可验证的网页地址 */ }
  if (!origin || !['http:', 'https:'].includes(origin.protocol)) return { ok: false, reason: 'invalid', error: '无法确认网页上传的目标地址' }
  signal?.throwIfAborted()
  const { open } = await import('@tauri-apps/plugin-dialog')
  const path = await open({ title: `选择上传到 ${origin.host} 的文件`, multiple: false, directory: false })
  signal?.throwIfAborted()
  if (!path) return { ok: false, denied: true, reason: 'invalid', error: '用户取消了文件选择' }
  return run('file_upload', { token, path })
}
