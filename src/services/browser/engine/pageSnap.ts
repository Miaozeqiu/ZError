import type { PageRef } from './refs'
import { observeBrowserVerification } from './verificationHandoff'

export const PAGE_SNAP_FRESH_MS = 4000
export const SNAP_LINE_LIMIT = 80
export const ACTION_SNAPSHOT_HINT = '先看点击后的 snapshot。只读目标已有答案就回复，仍需操作用最新 ref。'
export const ACCESS_DENIED_HINT = '当前页面返回 HTTP 403，访问被拒绝。若用户要查看受限内容，说明缺少的权限和下一步，使用 browser_finish(status=blocked)，不要重试或声称已取得内容。'
const ACTION_SNAP_MS = 1500

export type CachedPageSnap = {
  at: number
  url: string
  title: string
  snapshot: string
  refs: PageRef[]
  busy?: boolean
  sensitive?: boolean
  captcha?: boolean
  protectedSnapshot?: boolean
  hasGraphics?: boolean
  httpStatus?: 403
  /** Top-level document only. Not exported to model-facing tool receipts. */
  navigationStamp?: number
}

const snaps = new Map<string, CachedPageSnap>()
let genSeq = 0
const activeGen = new Map<string, number>()
/** 快照编号变化不是页面内容变化。保留勾选、禁用、文字等实际状态的差异。 */
export const snapshotContentChanged = (before: string, after: string) => {
  const content = (text: string) => text.replace(/\s*\[ref=e\d+\]/g, '')
  return Boolean(before && after && content(before) !== content(after))
}

export const beginPageSnap = (id: string) => {
  const gen = ++genSeq
  activeGen.set(id, gen)
  return gen
}

export const abandonPageSnap = (id: string, gen: number) => {
  if (activeGen.get(id) === gen) activeGen.delete(id)
}

export const rememberPageSnap = (
  id: string,
  snap: Omit<CachedPageSnap, 'at'>,
  gen?: number,
) => {
  if (gen != null && activeGen.get(id) !== gen) return false
  snaps.set(id, { ...snap, at: Date.now() })
  observeBrowserVerification(id, snap)
  return true
}

export const cachedPageSnap = (id: string) => snaps.get(id) || null
export const invalidatePageSnap = (id: string) => {
  activeGen.delete(id)
  snaps.delete(id)
}

export const pageSnapAge = (id: string) => {
  const snap = snaps.get(id)
  if (!snap) return Number.POSITIVE_INFINITY
  return Date.now() - snap.at
}

const lineRank = (line: string) => {
  if (/^\s*- (video|audio) /.test(line)) return -1
  if (/^\s*#|^\s*- (iframe|status)\b/.test(line)) return 0
  if (/^\s*- (row|item|text)\b/.test(line) && !line.includes('[ref=')) return 6
  if (/\btreeitem\b|\blistitem\b|\boption\b|\brow\b/.test(line)) return 1
  if (/\btextbox\b|\bsearchbox\b|\bcombobox\b/.test(line)) return 2
  if (/ICP|版权|联系我们|备案/.test(line)) return 9
  return 5
}

export const clipSnapshot = (text: string, limit = SNAP_LINE_LIMIT) => {
  const lines = String(text || '').split('\n').filter((line, index, all) => line || index < all.length - 1)
  const ranked = lines
    .map((line, index) => ({ line, index, rank: lineRank(line) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
  const truncated = ranked.length > limit
  const selected = ranked.slice(0, truncated ? Math.max(1, limit - 1) : ranked.length)
  // Preserve the association between a frame heading and its own content.
  if (lines.some(line => /^\s*(?:- (?:iframe|item|row|text|graphic)\b|# frame\b)/.test(line))) selected.sort((a, b) => a.index - b.index)
  const kept = selected.map(item => item.line)
  if (!truncated) return { text: kept.join('\n'), truncated: false }
  const omittedTree = ranked.slice(kept.length).filter(item => /^\s*- treeitem\b/.test(item.line)).length
  const note = omittedTree > 0
    ? `省略了 ${omittedTree} 个 treeitem，用 browser_find 查`
    : `省略了 ${ranked.length - kept.length} 行，用 browser_find 查`
  return { text: [...kept, note].join('\n'), truncated: true }
}

export type SnapHit = {
  line: number
  text: string
  context: string
  ref?: string
}

export const findInSnapshot = (snapshot: string, query: string, regex = false) => {
  const needle = String(query || '').trim()
  if (!needle) return { error: '缺少 query' as const, hits: [] as SnapHit[] }
  const lines = String(snapshot || '').split('\n')
  let test: (line: string) => boolean
  const selected = new Set<number>()
  if (regex) {
    try {
      const wrapped = needle.match(/^\/(.+)\/([a-z]*)$/)
      const source = wrapped ? wrapped[1] : needle
      const flags = (wrapped ? wrapped[2] : 'i').replace(/[^gimsuy]/g, '') || 'i'
      const re = new RegExp(source, flags)
      // A frequent first keyword shouldn't exhaust all eight slots before
      // a second field appears. Only split plain alternatives, never regex syntax.
      const terms = source.split('|', 9)
      if (!flags.includes('y') && terms.length > 1 && terms.length <= 8 && terms.every(t => /^[\p{L}\p{N} _-]{1,64}$/u.test(t))) {
        for (const term of terms) {
          const word = new RegExp(term, flags.replace('g', ''))
          const index = lines.findIndex(line => word.test(line))
          if (index !== -1) selected.add(index)
        }
      }
      test = (line) => {
        re.lastIndex = 0
        return re.test(line)
      }
    } catch {
      return { error: '正则写坏了' as const, hits: [] as SnapHit[] }
    }
  } else {
    const want = needle.toLowerCase()
    test = (line) => line.toLowerCase().includes(want)
  }
  const hits: SnapHit[] = []
  for (let i = 0; i < lines.length && selected.size < 8; i++) {
    if (test(lines[i])) selected.add(i)
  }
  for (const i of [...selected].sort((a, b) => a - b)) {
    const start = Math.max(0, i - 2)
    const end = Math.min(lines.length, i + 3)
    const ref = lines[i].match(/\[ref=(e\d+)\]/i)?.[1]
    hits.push({
      line: i + 1,
      text: lines[i],
      context: lines.slice(start, end).join('\n'),
      ...(ref ? { ref } : {}),
    })
  }
  return { hits }
}

export const actionSnapBudgetMs = () => ACTION_SNAP_MS
