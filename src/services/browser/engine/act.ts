import { asObject, waitMs } from '../eval'
import { callProtocol } from '../protocol'
import { browserCapabilities } from '../capabilities'
import { pageScriptAction } from './scriptActions'
import { buildLocateBoxScript, isRetryableReason, locatorsToTry } from './locate'
import {
  ACT_MISS_TIMEOUT_MS,
  ACT_POLL_MS,
  ACT_TIMEOUT_MS,
  locatorScriptArg,
  normalizeLocator,
  type ActOp,
  type ActReason,
  type ActResult,
  type BrowserLocator,
} from './types'

const REASON_TEXT: Record<ActReason, string> = {
  not_found: '没有找到元素',
  hidden: '元素不可见',
  covered: '元素被挡住',
  disabled: '元素已禁用',
  readonly: '输入框不可编辑',
  unstable: '元素还在动',
  ambiguous: '匹配到多个元素',
  timeout: '等待超时',
  invalid: '缺少定位条件',
}

const asResult = (raw: unknown): ActResult => {
  const row = asObject(raw)
  const stale = /Node with given id does not belong to the document|No node with given id|Could not find node with given|Cannot find context with specified id|目标 frame .*已(更换|移除)|快照节点已移除|页面文档已变化/i.test(String(row.error || ''))
  if (!row.ok && row.dispatched === true) return {
    ok: false, dispatched: true, retry: false, reason: 'unstable',
    error: String(row.error || '操作已发出，尚未核实网页结果。请先读取原页面，不要重复操作。'),
  }
  if (!row.ok && stale) return {
    ok: false, reason: 'invalid', retry: false, requiresRefresh: true,
    error: '快照节点与当前文档不匹配（文档已更换或节点已失效），旧 ref 不再可用。请根据新快照重新定位后继续。',
  }
  const reason = String(row.reason || '') as ActReason
  const candidates = Array.isArray(row.candidates)
    ? row.candidates.map((item) => {
      const it = asObject(item)
      return { text: String(it.text || ''), reason: it.reason as ActReason | undefined }
    }).filter((item) => item.text)
    : undefined
  const retry = row.retry == null ? isRetryableReason(reason || 'not_found') : row.retry !== false
  return {
    ok: Boolean(row.ok),
    ...(typeof row.dispatched === 'boolean' ? { dispatched: row.dispatched } : {}),
    error: row.error ? String(row.error) : undefined,
    reason: reason || undefined,
    text: row.text ? String(row.text) : undefined,
    cover: row.cover ? String(row.cover) : undefined,
    candidates,
    retry,
    box: row.box ? String(row.box) : undefined,
    frameId: row.frameId ? String(row.frameId) : undefined,
    loaderId: row.loaderId ? String(row.loaderId) : undefined,
    password: row.password === true,
    filled: row.filled == null ? undefined : Boolean(row.filled),
    length: row.length == null ? undefined : Number(row.length) || 0,
    ...(row.hint ? { hint: String(row.hint) } : {}),
    ...(row.input === 'native' || row.input === 'dom_events' ? { input: row.input } : {}),
    requiresRefresh: row.requiresRefresh === true,
  }
}

const finish = (result: ActResult, locator: BrowserLocator): ActResult => {
  if (result.ok) {
    return {
      ok: true,
      text: result.text,
      ...(result.dispatched != null ? { dispatched: result.dispatched } : {}),
      frameId: result.frameId,
      loaderId: result.loaderId,
      password: result.password,
      filled: result.filled,
      length: result.length,
      ...(result.hint ? { hint: result.hint } : {}),
      ...(result.input ? { input: result.input } : {}),
    }
  }
  const reason = result.reason || 'not_found'
  if (locator.by === 'shadow' && reason === 'invalid' && result.dispatched === false && !result.error) {
    return { ...result, ok: false, retry: false, requiresRefresh: true, error: '原组件控件已变化或无法定位，请重新读取页面。' }
  }
  if (result.requiresRefresh) return { ...result, ok: false, reason: 'invalid', retry: false }
  const hint = result.cover ? `，挡住的是「${result.cover}」` : ''
  const names = (result.candidates || []).map((item) => item.text).filter(Boolean)
  const also = names.length ? `。候选：${names.join('、')}` : ''
  const where = locator.by === 'shadow' ? `组件控件「${locator.name || locator.role || '未命名'}」`
    : locator.by === 'role' && locator.name
    ? `${locator.value}「${locator.name}」`
    : locator.name
      ? `输入框「${locator.name}」`
      : locator.by === 'text'
        ? `「${locator.value}」`
        : locator.value
  return {
    ok: false,
    reason,
    ...(result.dispatched != null ? { dispatched: result.dispatched } : {}),
    error: `${(result.error || REASON_TEXT[reason] || '操作失败').replace(/。$/, '')}：${where}${hint}${also}`,
    cover: result.cover,
    candidates: result.candidates,
    text: result.text,
    retry: result.retry,
  }
}

const locateOnce = async (id: string, locators: BrowserLocator[]) => {
  const list = locators.map(locatorScriptArg).filter((item) => item.value)
  const locator = list.length === 1 ? list[0] : list
  try {
    const found = asObject(await callProtocol(id, 'find', { locator }))
    const result = asResult(found)
    const ready = Boolean(found.ok && found.x != null && found.y != null)
    return { found, result, ready }
  } catch (err) {
    const message = String(err || '')
    if (!/不是 Chromium|not found/i.test(message)) throw err
    const script = buildLocateBoxScript(list[0] || { by: 'css', value: '' })
    const found = asObject(await callProtocol(id, 'locate', { script }))
    const result = asResult(found)
    const ready = Boolean(found.ok && found.x != null && found.y != null)
    return { found, result, ready }
  }
}

export const findPinnedNode = async (id: string, locator: BrowserLocator) => {
  const { ready, found, result } = await locateOnce(id, [locator])
  if (ready && Number(found.backend) > 0 && found.frameId && found.loaderId) {
    return { node: { backend: found.backend, frameId: found.frameId, loaderId: found.loaderId, session: found.session } }
  }
  return { error: result.ok ? { ok: false, reason: 'invalid', error: '元素缺少文档身份，请重新读取页面' } : finish(result, locator) }
}

const FIND_WAIT_MISSING = /browser_cdp_find_wait|不是 Chromium/i

const packHit = (found: Record<string, unknown>) => {
  const result = asResult(found)
  const ready = Boolean(found.ok && found.x != null && found.y != null)
  return { found, result, ready }
}

const locateWait = async (id: string, locators: BrowserLocator[], timeoutMs: number) => {
  const list = locators.map(locatorScriptArg).filter((item) => item.value)
  const locator = list.length === 1 ? list[0] : list
  const found = asObject(await callProtocol(id, 'find_wait', { locator, timeoutMs }))
  return packHit(found)
}

const fireBox = async (id: string, op: ActOp, found: Record<string, unknown>, text?: string) => {
  const x = Number(found.x)
  const y = Number(found.y)
  const session = found.session ? String(found.session) : undefined
  const backend = Number(found.backend)
  if (op === 'hover') {
    if (!(backend > 0) || !found.frameId || !found.loaderId) {
      return { ok: false, reason: 'invalid', retry: false, requiresRefresh: true, error: '悬停目标缺少节点或文档身份，请重新读取页面' }
    }
    // 保留 frame 与文档身份，悬停投递失败后不使用旧坐标补发。
    return asObject(await callProtocol(id, 'hover_node', {
      backend, session, frameId: found.frameId, loaderId: found.loaderId,
    }).catch(error => ({ ok: false, retry: false, error: String(error) })))
  }
  if (op === 'fill') {
    if (Number.isFinite(backend) && backend > 0) {
      return asObject(await callProtocol(id, 'fill_node', { backend, session, text: text ?? '',
        ...(found.frameId && found.loaderId ? { frameId: found.frameId, loaderId: found.loaderId } : {}) }))
    }
    // 没有节点身份时不能用全局焦点猜测输入目标。
    return { ok: false, reason: 'invalid', error: '输入目标缺少节点身份，请重新读取页面' }
  }
  const click = op === 'dblclick'
    ? { button: 'left', clickCount: 2 }
    : op === 'rightclick'
      ? { button: 'right', clickCount: 1 }
      : { button: 'left', clickCount: 1 }
  if (Number.isFinite(backend) && backend > 0) {
    const hit = asObject(await callProtocol(id, 'click_node', { backend, session,
      ...(found.frameId ? { frameId: found.frameId, loaderId: found.loaderId } : {}),
      ...click }).catch(error => ({ ok: false, error: String(error) })))
    if (hit.ok) return hit
    // 定位时的 x/y 可能是别的候选滚过之后留下的，不能拿来再点一次。
    return asResult({
      ...hit,
      reason: hit.reason || 'unstable',
      retry: false,
      text: hit.text || found.text,
    })
  }
  return asObject(await Promise.race([
    callProtocol(id, 'click_at', { x, y, session, ...click }),
    waitMs(900).then(() => ({ ok: false, error: '点击超时' })),
  ]))
}

const fireReady = async (
  id: string,
  op: ActOp,
  found: Record<string, unknown>,
  text: string | undefined,
  fallback: string,
) => {
  const cdp = await fireBox(id, op, found, text)
  if (cdp.ok) {
    return finish({
      ok: true,
      text: op === 'fill' ? (cdp.password ? undefined : String(cdp.text ?? '')) : String(cdp.text || found.text || fallback),
      frameId: found.frameId ? String(found.frameId) : undefined,
      loaderId: found.loaderId ? String(found.loaderId) : undefined,
      password: cdp.password === true,
      filled: op === 'fill' ? true : undefined,
      length: cdp.length == null ? undefined : Number(cdp.length) || 0,
      ...(op === 'hover' ? { input: 'native' } : {}),
    }, { by: 'css', value: fallback })
  }
  return asResult({
    ...cdp,
    reason: cdp.reason || 'unstable',
    retry: cdp.retry !== false,
    text: cdp.text || found.text,
  })
}

const actByPolling = async (
  id: string,
  op: ActOp,
  tried: BrowserLocator[],
  locator: BrowserLocator,
  text: string | undefined,
  timeout: number,
): Promise<ActResult> => {
  const started = Date.now()
  let last: ActResult = { ok: false, reason: 'not_found', retry: true }
  while (Date.now() - started < timeout) {
    try {
      const hit = await locateOnce(id, tried)
      last = hit.result
      if (hit.ready) {
        const next = await fireReady(id, op, hit.found, text, locator.value)
        if (next.ok) return next
        if (next.retry === false) return finish(next, locator)
        last = next
      } else if (!last.retry) {
        return finish(last, locator)
      }
    } catch (err) {
      last = { ok: false, reason: 'not_found', retry: true, error: String(err) }
    }
    if (!isRetryableReason(last.reason || 'not_found')) return finish(last, locator)
    await waitMs(ACT_POLL_MS)
  }
  if (last.reason && last.reason !== 'unstable' && last.reason !== 'timeout') {
    return finish(last, locator)
  }
  return finish({ ok: false, reason: 'timeout', error: REASON_TEXT.timeout, cover: last.cover, candidates: last.candidates }, locator)
}

export const actOnBrowser = async (
  id: string,
  input: { op: ActOp; locator?: BrowserLocator; locators?: BrowserLocator[]; text?: string; timeout?: number },
): Promise<ActResult> => {
  const tried = (input.locators?.length
    ? input.locators.map(normalizeLocator).filter((item) => item.value)
    : locatorsToTry(normalizeLocator(input.locator || { by: 'css', value: '' })))
  const locator = tried[0] || normalizeLocator({ by: 'css', value: '' })
  if (!tried.length) return { ok: false, reason: 'invalid', error: '缺少定位条件' }
  const timeout = Math.min(20000, Math.max(400, input.timeout ?? ACT_TIMEOUT_MS))
  const caps = await browserCapabilities()
  if (!caps.cdpInput && tried.some(item => item.by === 'shadow')) {
    return { ok: false, reason: 'invalid', dispatched: false, retry: false, requiresRefresh: true, error: '浏览器已变化，请重新读取组件控件。' }
  }
  if (caps.cdpInput) {
    return finish(asResult(await callProtocol(id, 'native_input', { op: input.op, locators: tried, text: input.text, timeout }).catch(error => ({ ok: false, reason: 'unstable', retry: false, error: String(error) }))), locator)
  }
  try {
    if (caps.nativeAppKitHover && input.op === 'hover') {
      const viewport = await callProtocol(id, 'pointer_viewport')
      const pos = await pageScriptAction(id, 'ready', tried, undefined, timeout)
      if (!pos.ok || pos.space !== 'page') return finish(asResult({ ...pos, ok: false }), locator)
      const result = await callProtocol(id, 'hover_at', {
        x: Number(pos.x) * 1000 / Number(viewport.width), y: Number(pos.y) * 1000 / Number(viewport.height), viewport,
      })
      return finish(asResult({ ...result, text: pos.text }), locator)
    }
    if (caps.nativeGtkInput && ['hover', 'dblclick', 'rightclick'].includes(input.op)) {
      const pos = await pageScriptAction(id, 'ready', tried, undefined, timeout)
      if (!pos.ok || pos.space !== 'page') return finish(asResult({ ...pos, ok: false }), locator)
      const inputResult = await callProtocol(id, 'linux_pointer', { op: input.op, x: pos.x, y: pos.y })
      return finish(asResult({ ...inputResult, text: pos.text, input: inputResult.ok ? 'native' : undefined }), locator)
    }
    if (caps.pageScriptActions) {
      return finish(asResult(await pageScriptAction(id, input.op, tried, input.text, timeout)), locator)
    }
    // 先扫一遍：完全没有就短等；别为一开始就不存在的文案空等满 8 秒
    const probe = await locateOnce(id, tried)
    if (probe.ready) {
      const first = await fireReady(id, input.op, probe.found, input.text, locator.value)
      if (first.ok) return first
      if (first.retry === false) return finish(first, locator)
      const again = await locateWait(id, tried, Math.min(4000, timeout))
      if (again.ready) {
        const second = await fireReady(id, input.op, again.found, input.text, locator.value)
        if (second.ok) return second
        return finish(second, locator)
      }
      return finish(again.result.reason ? again.result : first, locator)
    }
    const reason = probe.result.reason || 'not_found'
    if (reason === 'ambiguous' || reason === 'disabled' || reason === 'invalid' || reason === 'readonly') {
      return finish(probe.result, locator)
    }
    const waitMs = reason === 'not_found'
      ? Math.min(ACT_MISS_TIMEOUT_MS, timeout)
      : timeout
    const hit = await locateWait(id, tried, waitMs)
    if (hit.ready) {
      const first = await fireReady(id, input.op, hit.found, input.text, locator.value)
      if (first.ok) return first
      return finish(first, locator)
    }
    if (!hit.result.retry) return finish(hit.result, locator)
    return finish(hit.result.reason ? hit.result : probe.result, locator)
  } catch (err) {
    if (!FIND_WAIT_MISSING.test(String(err))) {
      return finish(asResult({ ok: false, reason: 'not_found', retry: true, error: String(err) }), locator)
    }
    return actByPolling(id, input.op, tried, locator, input.text, Math.min(ACT_MISS_TIMEOUT_MS, timeout))
  }
}

/** Wait for a pinned node, then issue at most one action. The caller verifies
 * the domain state before deciding whether another write is safe. */
export const actOnceOnBrowser = async (
  id: string, locator: BrowserLocator, op: 'click' | 'fill', text?: string,
): Promise<ActResult & { dispatched: boolean }> => {
  const target = normalizeLocator(locator)
  if ((await browserCapabilities()).cdpInput) {
    if (!target.frameId || !target.loaderId) return { ok: false, reason: 'invalid', dispatched: false }
    return asObject(await callProtocol(id, 'native_input', { op, locators: [target], text })) as ActResult & { dispatched: boolean }
  }
  let hit: Awaited<ReturnType<typeof locateOnce>>
  try {
    hit = await locateOnce(id, [target])
    if (!hit.ready && hit.result.retry && isRetryableReason(hit.result.reason || 'not_found')) {
      hit = await locateWait(id, [target], 1500)
    }
  } catch {
    return { ok: false, reason: 'invalid', dispatched: false }
  }
  if (!hit.ready) return { ...finish(hit.result, target), dispatched: false }
  if (!target.frameId || !target.loaderId || hit.found.frameId !== target.frameId || hit.found.loaderId !== target.loaderId
    || !(Number(hit.found.backend) > 0)) return { ok: false, reason: 'invalid', dispatched: false }
  try {
    return { ...await fireReady(id, op, hit.found, text, target.value), dispatched: true }
  } catch {
    return { ok: false, reason: 'unstable', dispatched: true }
  }
}

export const probeOnBrowser = async (id: string, locator: BrowserLocator): Promise<ActResult> => {
  const value = String(locator.value || '').trim()
  if (!value) return { ok: false, reason: 'invalid', error: '缺少定位条件' }
  try {
    if ((await browserCapabilities()).cdpInput) return asResult(await callProtocol(id, 'native_input', { op: 'ready', locators: [normalizeLocator(locator)] }))
    if ((await browserCapabilities()).pageScriptActions) {
      return asResult(await pageScriptAction(id, 'ready', [normalizeLocator(locator)], undefined, 0))
    }
    const hit = await locateOnce(id, [{ ...locator, value }])
    return hit.result
  } catch (err) {
    return { ok: false, reason: 'not_found', retry: true, error: String(err) }
  }
}

export const clickByLocator = (id: string, locator: BrowserLocator, timeout?: number) => (
  actOnBrowser(id, { op: 'click', locator, timeout })
)

/** 幂等选项操作。发送一次点击后只读状态，不能在不确定时再次切换。 */
export const setCheckedByLocator = async (id: string, locator: BrowserLocator, checked: boolean) => {
  if ((await browserCapabilities()).cdpInput) return callProtocol(id, 'native_input', { op: checked ? 'check' : 'uncheck', locators: [normalizeLocator(locator)] })
  if ((await browserCapabilities()).pageScriptActions) {
    const { evalBrowserView } = await import('../eval')
    const { buildControlScript } = await import('./control')
    return asObject(await evalBrowserView(id, buildControlScript(normalizeLocator(locator), checked ? 'check' : 'uncheck')))
  }
  const locators = [normalizeLocator(locator)]
  let hit = await locateOnce(id, locators)
  // 仅在投递点击之前等滚动/遮挡稳定；点击一旦投递，就只读状态而不补点。
  if (!hit.ready && hit.result.retry && ['unstable', 'covered', 'hidden'].includes(hit.result.reason || '')) {
    hit = await locateWait(id, locators, 2000)
  }
  if (!hit.ready) return finish(hit.result, locator)
  const backend = Number(hit.found.backend)
  if (!Number.isFinite(backend) || backend <= 0) return { ok: false, error: '选项缺少节点身份，请重新读取页面' }
  return asObject(await callProtocol(id, 'set_checked', { backend, session: hit.found.session, checked }))
}

export const fillByLocator = (id: string, locator: BrowserLocator, text: string, timeout?: number) => (
  actOnBrowser(id, { op: 'fill', locator, text, timeout })
)

export const clickByLocators = (id: string, locators: BrowserLocator[], timeout?: number) => (
  actOnBrowser(id, { op: 'click', locators, timeout })
)

export const fillByLocators = (id: string, locators: BrowserLocator[], text: string, timeout?: number) => (
  actOnBrowser(id, { op: 'fill', locators, text, timeout })
)
