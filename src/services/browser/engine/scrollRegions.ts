import visibleDom from './visibleDom.inject.js?raw'
import regionScan from './scrollRegions.inject.js?raw'

export type ScrollRegion = {
  id: string
  key: string
  framePath: string
  label: string
  top: number
  max: number
  x: number
  y: number
}

export function snapshotRegions(raw: unknown): ScrollRegion[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 6).filter(item => item && /^s[a-z0-9]{1,7}$/.test(item.id) &&
    typeof item.key === 'string' && item.key.length <= 6000 && typeof item.label === 'string' &&
    typeof item.framePath === 'string' && /^(?:\d+(?:\/\d+)*)?$/.test(item.framePath) &&
    [item.top, item.max, item.x, item.y].every(Number.isFinite) &&
    raw.filter(r => r?.id === item.id).length === 1)
}

export function scrollRegionScript(region: ScrollRegion | null, url: string, x: number, y: number, edge?: 'start' | 'end') {
  return `(function(){
    ${visibleDom}
    ${regionScan}
    const req = ${JSON.stringify({ region, url, x, y, edge })};
    const stale = { ok: false, reason: 'stale', requiresRefresh: true, error: '滚动区域已变化，先读取当前页。' };
    if (location.href !== req.url) return stale;
    let doc = document;
    if (req.region?.framePath) {
      for (const index of req.region.framePath.split('/')) {
        const frame = doc.querySelectorAll('iframe,frame')[Number(index)];
        if (!__zePainted(frame) || !frame.contentDocument) return stale;
        doc = frame.contentDocument;
      }
    }
    let match;
    if (req.region === null && req.edge) {
      match = document.scrollingElement;
    } else if (req.region) {
      __zeScrollRegions(doc, req.region.framePath, { left: 6, nodes: 2400 }, (el, current) => {
        if (current.key === req.region.key && current.id === req.region.id) match = el;
      });
    }
    if (!match || !match.isConnected) return stale;
    const top = match.scrollTop, left = match.scrollLeft;
    const dy = req.edge === 'start' ? -top : req.edge === 'end' ? match.scrollHeight - match.clientHeight - top : req.y;
    match.scrollBy({ left: req.x, top: dy, behavior: 'instant' });
    return { ok: true, region: req.region?.id, deltaX: match.scrollLeft - left, deltaY: match.scrollTop - top };
  })()`
}
