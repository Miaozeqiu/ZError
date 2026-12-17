import { browserAutomationEpoch } from '../control'
import { callProtocol } from '../protocol'
import { cachedPageSnap } from './pageSnap'

const screenshots = new Map<string, {
  id: string; sessionId: string; viewport: Record<string, unknown>; at: number;
  epoch: number | undefined; snapshot: ReturnType<typeof cachedPageSnap>;
}>()

export const rememberPointerScreenshot = (browserId: string, sessionId: string, viewport: Record<string, unknown>) => {
  if (typeof viewport.document !== 'string' || !viewport.document || viewport.scale !== 1 || viewport.offsetX !== 0 || viewport.offsetY !== 0) return
  screenshots.delete(browserId)
  if (screenshots.size >= 32) screenshots.delete(screenshots.keys().next().value!)
  const id = crypto.randomUUID()
  screenshots.set(browserId, { id, sessionId, viewport, at: Date.now(), epoch: browserAutomationEpoch(browserId), snapshot: cachedPageSnap(browserId) })
  return id
}

export const hoverScreenshotPoint = async (browserId: string, sessionId: string, point: Record<string, unknown>, signal?: AbortSignal) => {
  const { x, y, screenshot_id } = point
  if (typeof x !== 'number' || typeof y !== 'number' || ![x, y].every(n => Number.isFinite(n) && n >= 0 && n < 1000)) {
    return { ok: false, reason: 'invalid', error: '截图坐标必须在 [0, 1000) 范围内', dispatched: false }
  }
  const shot = screenshots.get(browserId)
  if (!shot || shot.id !== screenshot_id || shot.sessionId !== sessionId || shot.epoch !== browserAutomationEpoch(browserId)
    || Date.now() - shot.at > 60_000 || shot.snapshot !== cachedPageSnap(browserId)) {
    return { ok: false, reason: 'stale', error: '这张截图已失效，请重新调用 browser_screenshot', dispatched: false }
  }
  signal?.throwIfAborted()
  screenshots.delete(browserId)
  return callProtocol(browserId, 'hover_at', { x, y, viewport: shot.viewport })
    .catch(error => ({ ok: false, error: String(error) }))
}
