import { flattenGraph, type StudyGraphNode } from './studyGraph'
import { retentionScore } from './studyForgetting'

export interface ForceNode {
  id: string
  name: string
  x: number
  y: number
  vx: number
  vy: number
  r: number
  ring: number
  tx: number
  ty: number
  ox: number
  oy: number
  parentId: string
  depth: number
  degree: number
  mastery?: number
  importance?: number
  forgetting_stage?: number
  last_reviewed_at?: string | null
  progress: number
  pinned: boolean
  bornAt: number
}

export interface ForceLink {
  from: string
  to: string
  extra?: boolean
}

export interface ForceGraph {
  nodes: ForceNode[]
  links: ForceLink[]
}

export const UNASSESSED_COLOR = '#b3b3b3'

/** @deprecated 图谱节点不再用重要程度着色，保留常量以免旧引用报错 */
export const IMPORTANCE_COLORS = ['#D7DCE6', '#B7C0E0', '#7B87C7', '#3D4A9F'] as const

export const inferImportance = (depth: number, stored?: number) => {
  const value = Number(stored)
  if (value === 1 || value === 2 || value === 3) return value
  if (depth <= 1) return 3
  if (depth === 2) return 2
  return 1
}

// Higher retention always has more contrast against the current canvas.
const greyRamp = (start: number, end: number) => Array.from({ length: 101 }, (_, percent) => {
  const grey = Math.round(start + (end - start) * percent / 100)
  return '#' + grey.toString(16).repeat(3)
})
const lightRamp = greyRamp(162, 17)
const darkRamp = greyRamp(150, 250)

// Blend from light orange through the header orange to a deeper shade.
// The dark theme keeps the strongest shade bright enough to see.
const orangeRamp = (end: number[]) => Array.from({ length: 101 }, (_, percent) => {
  const pale = [255, 210, 138]
  const brand = [255, 189, 66]
  const from = percent < 25 ? pale : brand
  const to = percent < 25 ? brand : end
  const t = percent < 25 ? percent / 25 : (percent - 25) / 75
  return '#' + from.map((channel, i) =>
    Math.round(channel + (to[i] - channel) * t).toString(16).padStart(2, '0')).join('')
})
const lightOrange = orangeRamp([176, 66, 0])
const darkOrange = orangeRamp([243, 108, 0])
const scoreIndex = (score: number) => Math.round(Math.max(0, Math.min(1, score)) * 100)

export const branchColor = (retention: number | null, dark: boolean) =>
  (dark ? darkOrange : lightOrange)[scoreIndex(retention ?? 0)]

export const retentionColor = (retention: number | null | undefined, dark = false) => {
  if (retention == null || !Number.isFinite(retention)) return UNASSESSED_COLOR
  return (dark ? darkRamp : lightRamp)[scoreIndex(retention)]
}

export const childrenByParent = (nodes: ForceNode[]) => {
  const map = new Map<string, ForceNode[]>()
  for (const node of nodes) {
    if (!node.parentId) continue
    const list = map.get(node.parentId)
    if (list) list.push(node)
    else map.set(node.parentId, [node])
  }
  return map
}

// Follow only parent-child relationships, never cross-links to other topics.
export const subtreeIds = (id: string, children: Map<string, ForceNode[]>) => {
  const ids = new Set([id])
  for (const current of ids) {
    for (const child of children.get(current) ?? []) ids.add(child.id)
  }
  return ids
}

export const forceRetention = (
  node: ForceNode,
  now = Date.now(),
  kids: Map<string, ForceNode[]> = new Map(),
): number | null => {
  const children = kids.get(node.id) || []
  if (children.length) {
    const scores = children.map((child) => forceRetention(child, now, kids))
    if (scores.every((score) => score == null)) return null
    return scores.reduce((sum, score) => sum + (score ?? 0), 0) / scores.length
  }
  return retentionScore(node, now)
}

const TWO_PI = Math.PI * 2
export const SIZE_RATIO = 0.5
const ROOT_RADIUS = 20
const MIN_RADIUS = 6

export const radiusForDepth = (depth: number) =>
  Math.max(MIN_RADIUS, ROOT_RADIUS * SIZE_RATIO ** Math.max(0, depth))

// Labels stay legible at the outer rings and grow more slowly than the circles.
export const fontForDepth = (depth: number, cameraScale = 1) => {
  const base = depth === 0 ? 16 : depth === 1 ? 14 : 13
  return base / Math.sqrt(Math.max(0.35, cameraScale))
}

export const LABEL_MAX_CHARS = 16

export const labelLimitForDepth = (_depth?: number) => LABEL_MAX_CHARS

export const hitSlop = (radius: number) => Math.max(9, radius * 1.7)

export const POP_MS = 560

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3

// Wait out a passing pointer, then light up each generation together.
const HOVER_DELAY_MS = 80
const LEVEL_DELAY_MS = [0, 50, 90]
const LIGHT_UP_MS = 120
const FADE_OUT_MS = 100

export class BranchHighlight {
  readonly strength = new Map<string, number>()
  private from = new Map<string, number>()
  private start = 0
  private id = ''
  private reduced = false
  animating = false

  target(id: string, now: number, reduced: boolean) {
    // Retarget from the last painted colors, including a partially faded branch.
    this.from = new Map(this.strength)
    this.id = id
    this.reduced = reduced
    this.start = now + (id && !this.from.size ? HOVER_DELAY_MS : 0)
    this.animating = !!id || this.from.size > 0
  }

  update(now: number, nodes: Map<string, ForceNode>, kids: Map<string, ForceNode[]>) {
    const root = nodes.get(this.id)
    const elapsed = now - this.start
    if (root && elapsed < 0) return null
    const branch = root ? subtreeIds(root.id, kids) : null
    this.animating = false
    this.strength.clear()
    for (const [id, initial] of this.from) {
      if (branch?.has(id) || !nodes.has(id) || elapsed >= FADE_OUT_MS) continue
      this.strength.set(id, initial * (1 - easeOutCubic(elapsed / FADE_OUT_MS)))
      this.animating = true
    }
    if (root && branch) {
      for (const id of branch) {
        const initial = this.from.get(id) ?? 0
        const level = nodes.get(id)!.depth - root.depth
        const delay = this.reduced || initial > 0 ? 0 : LEVEL_DELAY_MS[Math.min(level, LEVEL_DELAY_MS.length - 1)]
        const t = Math.max(0, Math.min(1, (elapsed - delay) / LIGHT_UP_MS))
        const value = initial + (1 - initial) * easeOutCubic(t)
        if (value > 0) this.strength.set(id, value)
        if (value < 1) this.animating = true
      }
    }
    if (!this.animating) this.from.clear()
    return branch
  }
}

const advanceAppear = (node: ForceNode, byId: Map<string, ForceNode>, now: number) => {
  if (!node.bornAt || now >= node.bornAt + POP_MS) return false
  const parent = node.parentId ? byId.get(node.parentId) : null
  const fromX = parent ? parent.x : node.ox
  const fromY = parent ? parent.y : node.oy
  if (now < node.bornAt) {
    node.x = fromX
    node.y = fromY
  } else {
    const ease = easeOutCubic((now - node.bornAt) / POP_MS)
    node.x = fromX + (node.tx - fromX) * ease
    node.y = fromY + (node.ty - fromY) * ease
  }
  node.vx = 0
  node.vy = 0
  return true
}

const leafWeight = (node: StudyGraphNode, cache: Map<string, number>): number => {
  const hit = cache.get(node.id)
  if (hit != null) return hit
  const value = node.children.length
    ? node.children.reduce((sum, child) => sum + leafWeight(child, cache), 0)
    : 1
  cache.set(node.id, value)
  return value
}

const collectSectors = (root: StudyGraphNode, weights: Map<string, number>) => {
  const sectors: { node: StudyGraphNode; depth: number; start: number; end: number }[] = []
  const walk = (node: StudyGraphNode, depth: number, start: number, end: number) => {
    sectors.push({ node, depth, start, end })
    const kids = node.children
    if (!kids.length) return
    const total = kids.reduce((sum, child) => sum + leafWeight(child, weights), 0) || kids.length
    const span = end - start
    const gap = kids.length > 1
      ? Math.min(span * 0.18 / kids.length, 0.12 * SIZE_RATIO ** depth)
      : 0
    const inner = Math.max(span * 0.72, span - gap * kids.length)
    let cursor = start + gap / 2
    for (const child of kids) {
      const slice = (inner * leafWeight(child, weights)) / total
      walk(child, depth + 1, cursor, cursor + slice)
      cursor += slice + gap
    }
  }
  walk(root, 0, -Math.PI / 2, -Math.PI / 2 + TWO_PI)
  return sectors
}

const ringsForSectors = (
  sectors: { node: StudyGraphNode; depth: number; start: number; end: number }[],
) => {
  const maxDepth = sectors.reduce((max, item) => Math.max(max, item.depth), 0)
  const rings = [0]
  for (let depth = 1; depth <= maxDepth; depth++) {
    // Keep ordinary trees compact even on large monitors. Only grow a ring
    // when its branches need more tangential space for their labels.
    let need = rings[depth - 1] + (depth === 1 ? 128 : 88)
    for (const parent of sectors) {
      if (parent.depth !== depth - 1 || !parent.node.children.length) continue
      const theta = Math.max(0.014, parent.end - parent.start)
      const pitch = 44
      need = Math.max(need, (parent.node.children.length * pitch) / theta)
    }
    rings.push(need)
  }
  return rings
}

const placeRadialTree = (root: StudyGraphNode, width: number, height: number) => {
  const cx = width / 2
  const cy = height / 2
  const weights = new Map<string, number>()
  leafWeight(root, weights)
  const sectors = collectSectors(root, weights)
  const rings = ringsForSectors(sectors)
  const pos = new Map<string, { x: number; y: number; depth: number; ring: number }>()
  for (const item of sectors) {
    const angle = (item.start + item.end) / 2
    const ring = rings[item.depth] || 0
    pos.set(item.node.id, {
      x: cx + Math.cos(angle) * ring,
      y: cy + Math.sin(angle) * ring,
      depth: item.depth,
      ring,
    })
  }
  return pos
}

export const syncForceGraph = (
  root: StudyGraphNode,
  prev: Map<string, ForceNode>,
  width: number,
  height: number,
  streaming = false,
  prevSize?: { width: number; height: number },
): ForceGraph => {
  const { nodes, links } = flattenGraph(root)
  const degree = new Map<string, number>()
  for (const link of links) {
    degree.set(link.from, (degree.get(link.from) || 0) + 1)
    degree.set(link.to, (degree.get(link.to) || 0) + 1)
  }
  const extra = new Set((root.extraLinks || []).map((edge) => `${edge.from}->${edge.to}`))
  const parentOf = new Map<string, string>()
  const walk = (node: StudyGraphNode) => {
    for (const child of node.children) {
      parentOf.set(child.id, node.id)
      walk(child)
    }
  }
  walk(root)

  const next = new Map<string, ForceNode>()
  const cx = width / 2
  const cy = height / 2
  const shiftX = prevSize && prevSize.width > 40 ? cx - prevSize.width / 2 : 0
  const shiftY = prevSize && prevSize.height > 40 ? cy - prevSize.height / 2 : 0
  const radial = placeRadialTree(root, width, height)
  const now = performance.now()
  let stagger = 0
  const prevByName = new Map<string, ForceNode>()
  if (streaming) {
    for (const item of prev.values()) {
      if (item.name && !prevByName.has(item.name)) prevByName.set(item.name, item)
    }
  }
  const incremental = streaming || nodes.some((node) => prev.has(node.id))
  nodes.forEach((node) => {
    const old = prev.get(node.id) || (streaming ? prevByName.get(node.name) : undefined)
    const placed = radial.get(node.id)
    const parent = parentOf.get(node.id)
    const parentBody = parent ? next.get(parent) || prev.get(parent) : null
    const depth = placed?.depth ?? (node.id === root.id ? 0 : (parentBody?.depth ?? 0) + 1)
    const r = radiusForDepth(depth)
    const isNew = !old
    const fromX = parentBody?.x ?? cx
    const fromY = parentBody?.y ?? cy
    const popIn = isNew && incremental
    const x = old
      ? old.x + shiftX
      : (popIn ? fromX : (placed?.x ?? cx))
    const y = old
      ? old.y + shiftY
      : (popIn ? fromY : (placed?.y ?? cy))
    next.set(node.id, {
      id: node.id,
      name: node.name,
      x,
      y,
      vx: old?.vx ?? 0,
      vy: old?.vy ?? 0,
      r,
      ring: placed?.ring ?? (depth === 0 ? 0 : 90 + (depth - 1) * 110),
      tx: placed?.x ?? cx,
      ty: placed?.y ?? cy,
      ox: old?.ox ?? fromX,
      oy: old?.oy ?? fromY,
      parentId: parent || '',
      depth,
      degree: degree.get(node.id) || 1,
      mastery: node.mastery,
      importance: inferImportance(depth, node.importance),
      forgetting_stage: node.forgetting_stage,
      last_reviewed_at: node.last_reviewed_at,
      progress: node.stats.progress,
      pinned: old?.pinned ?? false,
      bornAt: old?.bornAt ?? (popIn ? now + stagger : 0),
    })
    if (popIn) stagger += 40
  })

  return {
    nodes: [...next.values()],
    links: links.map((link) => ({
      from: link.from,
      to: link.to,
      extra: extra.has(`${link.from}->${link.to}`),
    })),
  }
}

export const stepForceGraph = (
  graph: ForceGraph,
  width: number,
  height: number,
  alpha: number,
  streaming = false,
) => {
  const { nodes, links } = graph
  if (nodes.length < 2) return
  const now = performance.now()
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const hub = (node: ForceNode) => node.depth === 0 && !node.pinned
  for (const node of nodes) {
    if (!hub(node)) continue
    node.x = node.tx
    node.y = node.ty
    node.vx = 0
    node.vy = 0
  }
  const appearing = new Set<string>()
  for (const node of nodes) {
    if (node.pinned) continue
    if (advanceAppear(node, byId, now)) appearing.add(node.id)
  }
  const locked = (node: ForceNode) => node.pinned || appearing.has(node.id) || hub(node)
  if (streaming) {
    const pull = 0.16 * Math.max(alpha, 0.45)
    for (const node of nodes) {
      if (locked(node)) {
        node.vx = 0
        node.vy = 0
        continue
      }
      node.vx += (node.tx - node.x) * pull
      node.vy += (node.ty - node.y) * pull
      node.vx *= 0.76
      node.vy *= 0.76
      node.x += node.vx
      node.y += node.vy
    }
    return
  }
  const cx = width / 2
  const cy = height / 2
  const k = 72 + 520 / Math.sqrt(nodes.length)
  const charge = 1400 + nodes.length * 28
  const maxForce = 12
  const maxSpeed = 18
  const dragging = nodes.some((node) => node.pinned)
  const loose = nodes.filter((node) => !locked(node))
  let comX = 0
  let comY = 0
  if (dragging && loose.length) {
    for (const node of loose) {
      comX += node.x
      comY += node.y
    }
    comX /= loose.length
    comY /= loose.length
  }

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]
      const b = nodes[j]
      let dx = b.x - a.x
      let dy = b.y - a.y
      let dist = Math.hypot(dx, dy)
      if (appearing.has(a.id) || appearing.has(b.id)) continue
      if (dist < 0.01) {
        dx = (Math.random() - 0.5) * 0.4
        dy = (Math.random() - 0.5) * 0.4
        dist = Math.hypot(dx, dy)
      }
      const force = Math.min(maxForce, (charge * alpha) / (dist * dist))
      const ux = dx / dist
      const uy = dy / dist
      if (!locked(a)) {
        a.vx -= ux * force
        a.vy -= uy * force
      }
      if (!locked(b)) {
        b.vx += ux * force
        b.vy += uy * force
      }
      const min = a.r + b.r + Math.min(a.r, b.r) * 1.3 + 3
      if (dist < min) {
        const push = (min - dist) * 0.35
        if (!locked(a)) {
          a.x -= ux * push * 0.5
          a.y -= uy * push * 0.5
        }
        if (!locked(b)) {
          b.x += ux * push * 0.5
          b.y += uy * push * 0.5
        }
      }
    }
  }

  for (const link of links) {
    const a = byId.get(link.from)
    const b = byId.get(link.to)
    if (!a || !b) continue
    if (appearing.has(a.id) || appearing.has(b.id)) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dist = Math.hypot(dx, dy) || 0.01
    const rest = link.extra ? k : Math.max(28, Math.abs(a.ring - b.ring))
    const pull = ((dist - rest) / dist) * 0.045 * alpha
    if (!locked(a)) {
      a.vx += dx * pull
      a.vy += dy * pull
    }
    if (!locked(b)) {
      b.vx -= dx * pull
      b.vy -= dy * pull
    }
  }

  if (!dragging) {
    for (const node of nodes) {
      if (locked(node)) continue
      node.vx += (node.tx - node.x) * 0.085 * alpha
      node.vy += (node.ty - node.y) * 0.085 * alpha
    }
  }

  for (const node of nodes) {
    if (locked(node)) {
      node.vx = 0
      node.vy = 0
      continue
    }
    if (!dragging) {
      node.vx += (cx - node.x) * 0.004 * alpha
      node.vy += (cy - node.y) * 0.004 * alpha
    }
    node.vx = Math.max(-maxSpeed, Math.min(maxSpeed, node.vx * 0.82))
    node.vy = Math.max(-maxSpeed, Math.min(maxSpeed, node.vy * 0.82))
    node.x += node.vx
    node.y += node.vy
  }

  if (dragging && loose.length) {
    let mx = 0
    let my = 0
    let svx = 0
    let svy = 0
    for (const node of loose) {
      mx += node.x
      my += node.y
      svx += node.vx
      svy += node.vy
    }
    mx = mx / loose.length - comX
    my = my / loose.length - comY
    svx /= loose.length
    svy /= loose.length
    for (const node of loose) {
      node.x -= mx
      node.y -= my
      node.vx -= svx
      node.vy -= svy
    }
  }
}
